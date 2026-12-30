import {
  DEFAULT_PORTRAIT_TIMEOUT_MS,
  defaultPortraitCache,
  resolveArtistPortrait,
  type ArtistPortrait,
} from "./artist-portrait";
import { upstreamFetch } from "./http-client";
import {
  isRecord,
  isValidAppleId,
  readOptionalString,
  readRequiredString,
  upgradeThumbnailUrl,
} from "./search";
import { createTtlCache, getDefaultCacheFile } from "./ttl-cache";
import {
  APPLE_IMAGE_HOST_SUFFIXES,
  sanitizeAppleArtistDirectUrl,
  sanitizeHttpsImageUrl,
} from "./url-safety";

export type ArtistImage =
  | ArtistPortrait
  | { kind: "albumCover"; url: string; fallbackUrl: string };

export interface ArtistAlbum {
  browseId: string;
  title: string;
  year: string | null;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
}

export interface ArtistDetail {
  browseId: string;
  name: string;
  image: ArtistImage;
  albums: ArtistAlbum[];
}

export interface ArtistDeps {
  fetchImpl?: typeof fetch;
  lookupTimeoutMs?: number;
  portraitTimeoutMs?: number;
}

const DEFAULT_LOOKUP_TIMEOUT_MS = 15_000;
const ARTIST_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEDUPE_WINDOW_MS = 18 * 30 * 24 * 60 * 60 * 1000;

type ArtistDiscography = Omit<ArtistDetail, "image"> & {
  artistUrl?: string;
};

function isArtistDiscography(value: unknown): value is ArtistDiscography {
  return (
    isRecord(value) &&
    typeof value.browseId === "string" &&
    typeof value.name === "string" &&
    Array.isArray(value.albums)
  );
}

const defaultDiscographyCache = createTtlCache<ArtistDiscography>({
  defaultTtlMs: ARTIST_CACHE_TTL_MS,
  maxEntries: 200,
  filePath: getDefaultCacheFile("artists.json"),
  validate: isArtistDiscography,
  flushDebounceMs: 500,
});

export function flushArtistCache(): void {
  defaultDiscographyCache.flushSync();
}
const YEAR_RE = /\b(\d{4})\b/;
// iTunes lookup returns collectionType "Album" on singles, EPs, and instrumental editions too, so filter by title suffix.
export const SINGLE_OR_EP_TITLE_RE = /(\s-\s(Single|EP)|\sEP(?:\s*\([^)]*\))?)$/i;
export const INSTRUMENTAL_EDITION_TITLE_RE =
  /(?:\s*[\[(]\s*instrumentals?(?:\s+(?:edition|version))?\s*[\])]|\s-\s*instrumentals?(?:\s+(?:edition|version))?)$/i;
const COLLECTORS_EDITION_SUFFIX_RE = /\s+collector(?:'s|s)?\s+edition\.?$/i;
const TRAILING_PAREN_OR_BRACKET_RE = /\s*(?:\(([^()]*)\)|\[([^\[\]]*)\])$/;
const DISTINCT_EDITION_MARKER_RE =
  /\b(?:vol\.?|volume|pt\.?|part|act|live|acoustic|remix(?:es)?|unplugged|commentary|demos?|taylor's\s+version)\b/i;
export const VIDEO_VERSION_SUFFIX_RE = /\s*[\[(]\s*video\s+version\s*[\])]$/i;

export function isValidArtistBrowseId(value: string): boolean {
  return isValidAppleId(value);
}

export function hasCachedArtist(browseId: string): boolean {
  return (
    defaultDiscographyCache.get(browseId) !== undefined &&
    defaultPortraitCache.get(browseId) !== undefined
  );
}

export function normalizeYear(raw: string): string | null {
  const match = YEAR_RE.exec(raw.trim());
  return match?.[1] ?? null;
}

export function readNumericId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return isValidAppleId(trimmed) ? trimmed : null;
  }
  return null;
}

export function readTrackCount(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

export function parseReleaseTimestamp(raw: string): number {
  if (raw === "") return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function normalizeAlbumTitleKey(title: string): string {
  return title
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase();
}

export function normalizeBaseTitleKey(title: string): string {
  let key = normalizeAlbumTitleKey(title);
  while (true) {
    const withoutCollectors = key
      .replace(COLLECTORS_EDITION_SUFFIX_RE, "")
      .trim();
    if (withoutCollectors !== key && withoutCollectors !== "") {
      key = withoutCollectors;
      continue;
    }

    const match = TRAILING_PAREN_OR_BRACKET_RE.exec(key);
    if (!match) break;
    const inner = (match[1] ?? match[2] ?? "").trim();
    const prefix = key.slice(0, match.index).trim();
    if (DISTINCT_EDITION_MARKER_RE.test(inner) || prefix === "") break;
    key = prefix;
  }
  return key;
}

export interface AlbumCandidate {
  album: ArtistAlbum;
  isVideoVersion: boolean;
  isExplicit: boolean;
  trackCount: number;
  releaseTimestamp: number;
}

interface AlbumCluster {
  latestTimestamp: number;
  winner: AlbumCandidate;
}

export function shouldReplaceAlbum(
  existing: AlbumCandidate,
  next: AlbumCandidate
): boolean {
  // Apple Music's (Video Version) includes kind: "music-video" entries in trackCount.
  if (next.isVideoVersion !== existing.isVideoVersion) {
    return !next.isVideoVersion;
  }
  if (next.isExplicit !== existing.isExplicit) {
    return next.isExplicit;
  }
  if (next.trackCount !== existing.trackCount) {
    return next.trackCount > existing.trackCount;
  }
  if (next.album.title.length !== existing.album.title.length) {
    return next.album.title.length < existing.album.title.length;
  }
  return next.releaseTimestamp > existing.releaseTimestamp;
}

export function parseArtistDiscography(
  raw: unknown,
  requestedArtistId: string
): Omit<ArtistDetail, "image"> {
  if (!isRecord(raw) || !Array.isArray(raw.results)) {
    throw new Error("Apple Music returned an unexpected artist payload");
  }

  let artistName: string | null = null;
  const grouped = new Map<string, AlbumCandidate[]>();

  for (const item of raw.results) {
    if (!isRecord(item)) continue;

    if (item.wrapperType === "artist") {
      if (
        artistName === null &&
        readNumericId(item.artistId) === requestedArtistId
      ) {
        artistName = readRequiredString(item, "artistName");
      }
      continue;
    }

    if (item.wrapperType !== "collection") continue;
    if (item.collectionType !== "Album") continue;
    if (readNumericId(item.artistId) !== requestedArtistId) continue;

    const browseId = readNumericId(item.collectionId);
    const title = readRequiredString(item, "collectionName");
    if (
      !browseId ||
      !title ||
      SINGLE_OR_EP_TITLE_RE.test(title) ||
      INSTRUMENTAL_EDITION_TITLE_RE.test(title)
    ) {
      continue;
    }

    const releaseDate = readOptionalString(item, "releaseDate");
    const rawReleaseDate = releaseDate.ok ? releaseDate.value : "";
    const year = normalizeYear(rawReleaseDate);
    const artwork = readOptionalString(item, "artworkUrl100");
    const rawThumb = sanitizeHttpsImageUrl(
      artwork.ok ? artwork.value : "",
      APPLE_IMAGE_HOST_SUFFIXES
    );

    const candidate: AlbumCandidate = {
      album: {
        browseId,
        title,
        year,
        thumbnailUrl: upgradeThumbnailUrl(rawThumb),
        fallbackThumbnailUrl: rawThumb,
      },
      isVideoVersion: VIDEO_VERSION_SUFFIX_RE.test(title.trim()),
      isExplicit: item.collectionExplicitness === "explicit",
      trackCount: readTrackCount(item.trackCount),
      releaseTimestamp: parseReleaseTimestamp(rawReleaseDate),
    };

    const baseKey = normalizeBaseTitleKey(title);
    const group = grouped.get(baseKey);
    if (group) {
      group.push(candidate);
    } else {
      grouped.set(baseKey, [candidate]);
    }
  }

  if (artistName === null) {
    throw new Error("Apple Music returned an unexpected artist payload");
  }

  const winners: AlbumCandidate[] = [];
  for (const candidates of grouped.values()) {
    candidates.sort((a, b) => {
      if (a.releaseTimestamp === b.releaseTimestamp) return 0;
      return a.releaseTimestamp < b.releaseTimestamp ? -1 : 1;
    });

    const clusters: AlbumCluster[] = [];
    for (const candidate of candidates) {
      const previous: AlbumCluster | undefined = clusters[clusters.length - 1];
      const sameUndated =
        previous !== undefined &&
        previous.latestTimestamp === Number.NEGATIVE_INFINITY &&
        candidate.releaseTimestamp === Number.NEGATIVE_INFINITY;
      const withinWindow =
        previous !== undefined &&
        Number.isFinite(previous.latestTimestamp) &&
        Number.isFinite(candidate.releaseTimestamp) &&
        Math.abs(candidate.releaseTimestamp - previous.latestTimestamp) <=
          DEDUPE_WINDOW_MS;

      if (previous !== undefined && (sameUndated || withinWindow)) {
        previous.latestTimestamp = candidate.releaseTimestamp;
        if (shouldReplaceAlbum(previous.winner, candidate)) {
          previous.winner = candidate;
        }
      } else {
        clusters.push({
          latestTimestamp: candidate.releaseTimestamp,
          winner: candidate,
        });
      }
    }

    for (const cluster of clusters) {
      winners.push(cluster.winner);
    }
  }

  const albums = winners
    .sort((a, b) => {
      if (a.releaseTimestamp !== b.releaseTimestamp) {
        return b.releaseTimestamp - a.releaseTimestamp;
      }
      return a.album.title.localeCompare(b.album.title);
    })
    .map((entry) => entry.album);

  return {
    browseId: requestedArtistId,
    name: artistName,
    albums,
  };
}

function extractArtistLinkUrl(
  raw: unknown,
  requestedArtistId: string
): string {
  if (!isRecord(raw) || !Array.isArray(raw.results)) {
    return "";
  }
  for (const item of raw.results) {
    if (
      isRecord(item) &&
      item.wrapperType === "artist" &&
      readNumericId(item.artistId) === requestedArtistId &&
      typeof item.artistLinkUrl === "string"
    ) {
      return sanitizeAppleArtistDirectUrl(item.artistLinkUrl);
    }
  }
  return "";
}

async function fetchArtistDiscography(
  browseId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<ArtistDiscography> {
  const url = `https://itunes.apple.com/lookup?id=${encodeURIComponent(browseId)}&entity=album&limit=200&country=us`;
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(
      `Apple Music artist request failed with HTTP ${response.status}`
    );
  }
  const parsed: unknown = await response.json();
  const discography = parseArtistDiscography(parsed, browseId);
  const artistUrl = extractArtistLinkUrl(parsed, browseId);
  return artistUrl !== "" ? { ...discography, artistUrl } : discography;
}

export async function getArtist(
  browseId: string,
  deps?: ArtistDeps
): Promise<ArtistDetail> {
  if (!isValidArtistBrowseId(browseId)) {
    throw new Error(`Invalid artist browseId: ${browseId}`);
  }

  const useCache = deps?.fetchImpl === undefined;
  const fetchImpl = deps?.fetchImpl ?? upstreamFetch;
  const lookupTimeoutMs = deps?.lookupTimeoutMs ?? DEFAULT_LOOKUP_TIMEOUT_MS;
  const portraitTimeoutMs =
    deps?.portraitTimeoutMs ?? DEFAULT_PORTRAIT_TIMEOUT_MS;

  const loadDiscography = () =>
    fetchArtistDiscography(browseId, fetchImpl, lookupTimeoutMs);

  const cachedPortrait = useCache
    ? defaultPortraitCache.get(browseId)
    : undefined;
  let discography: ArtistDiscography;
  let portrait: ArtistPortrait;

  if (cachedPortrait !== undefined) {
    discography = useCache
      ? await defaultDiscographyCache.getOrLoad(browseId, loadDiscography)
      : await loadDiscography();
    portrait = cachedPortrait;
  } else {
    // Wait for iTunes lookup first so artistLinkUrl skips the bare /us/artist/<id> 301 redirect.
    discography = useCache
      ? await defaultDiscographyCache.getOrLoad(browseId, loadDiscography)
      : await loadDiscography();
    portrait = await resolveArtistPortrait(browseId, {
      fetchImpl,
      timeoutMs: portraitTimeoutMs,
      cache: useCache ? defaultPortraitCache : undefined,
      directUrl: discography.artistUrl,
    });
  }

  let image: ArtistImage = portrait;
  if (image.kind === "none") {
    const newestWithArt = discography.albums.find(
      (album) => album.thumbnailUrl !== ""
    );
    if (newestWithArt) {
      image = {
        kind: "albumCover",
        url: newestWithArt.thumbnailUrl,
        fallbackUrl: newestWithArt.fallbackThumbnailUrl,
      };
    }
  }

  return {
    browseId: discography.browseId,
    name: discography.name,
    albums: discography.albums,
    image,
  };
}
