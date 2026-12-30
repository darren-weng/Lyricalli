import { upstreamFetch } from "./http-client";
import {
  isRecord,
  isValidAppleId,
  readOptionalString,
  readRequiredString,
  upgradeThumbnailUrl,
} from "./search";
import { createTtlCache, getDefaultCacheFile } from "./ttl-cache";
import { APPLE_IMAGE_HOST_SUFFIXES, sanitizeHttpsImageUrl } from "./url-safety";

export interface AlbumTrack {
  trackNumber: number;
  title: string;
  artist: string;
  isExplicit: boolean;
  duration: string | null;
  playQuery: { kind: "playable"; songName: string } | { kind: "unavailable" };
}

export interface AlbumDetail {
  browseId: string;
  title: string;
  type: string;
  artist: string;
  artistId: string | null;
  year: string | null;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
  tracks: AlbumTrack[];
}

const YEAR_RE = /\b(\d{4})\b/;
const ALBUM_TIMEOUT_MS = 15_000;
const ALBUM_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function isAlbumDetail(value: unknown): value is AlbumDetail {
  return (
    isRecord(value) &&
    typeof value.browseId === "string" &&
    typeof value.title === "string" &&
    Array.isArray(value.tracks)
  );
}

const defaultAlbumCache = createTtlCache<AlbumDetail>({
  defaultTtlMs: ALBUM_CACHE_TTL_MS,
  maxEntries: 200,
  filePath: getDefaultCacheFile("albums.json"),
  validate: isAlbumDetail,
  flushDebounceMs: 500,
});

export function flushAlbumCache(): void {
  defaultAlbumCache.flushSync();
}

export function isValidAlbumBrowseId(value: string): boolean {
  return isValidAppleId(value);
}

export function hasCachedAlbum(browseId: string): boolean {
  return defaultAlbumCache.get(browseId) !== undefined;
}

function normalizeYear(raw: string): string | null {
  const match = YEAR_RE.exec(raw.trim());
  return match?.[1] ?? null;
}

function readNumericId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return isValidAppleId(trimmed) ? trimmed : null;
  }
  return null;
}

function readPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function formatDurationMs(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const totalSeconds = Math.round(value / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function parseAlbumDetail(raw: unknown): AlbumDetail {
  if (!isRecord(raw) || !Array.isArray(raw.results)) {
    throw new Error("Apple Music returned an unexpected album payload");
  }

  let collection: Omit<AlbumDetail, "type" | "tracks"> | null = null;
  const trackCandidates: {
    record: Record<string, unknown>;
    discNumber: number;
    trackSort: number;
    rawTrackNumber: number | null;
    title: string;
  }[] = [];

  for (let i = 0; i < raw.results.length; i += 1) {
    const item = raw.results[i];
    if (!isRecord(item)) continue;

    if (collection === null && item.wrapperType === "collection") {
      const browseId = readNumericId(item.collectionId);
      const title = readRequiredString(item, "collectionName");
      if (browseId && title) {
        const artist = readOptionalString(item, "artistName");
        const releaseDate = readOptionalString(item, "releaseDate");
        const artwork = readOptionalString(item, "artworkUrl100");
        const rawThumb = sanitizeHttpsImageUrl(
          artwork.ok ? artwork.value : "",
          APPLE_IMAGE_HOST_SUFFIXES
        );
        collection = {
          browseId,
          title,
          artist: artist.ok ? artist.value : "",
          artistId: readNumericId(item.artistId),
          year: releaseDate.ok ? normalizeYear(releaseDate.value) : null,
          thumbnailUrl: upgradeThumbnailUrl(rawThumb),
          fallbackThumbnailUrl: rawThumb,
        };
      }
      continue;
    }

    if (item.wrapperType === "track") {
      const title = readRequiredString(item, "trackName");
      if (!title) continue;
      const rawTrackNumber = readPositiveInt(item.trackNumber);
      trackCandidates.push({
        record: item,
        discNumber: readPositiveInt(item.discNumber) ?? 1,
        trackSort: rawTrackNumber ?? i,
        rawTrackNumber,
        title,
      });
    }
  }

  if (collection === null) {
    throw new Error("Apple Music returned an unexpected album payload");
  }

  trackCandidates.sort(
    (a, b) => a.discNumber - b.discNumber || a.trackSort - b.trackSort
  );

  const albumArtist = collection.artist;
  const tracks: AlbumTrack[] = trackCandidates.map((candidate, index) => {
    const rawArtist = readOptionalString(candidate.record, "artistName");
    const artist =
      rawArtist.ok && rawArtist.value ? rawArtist.value : albumArtist;
    const playQuery: AlbumTrack["playQuery"] =
      candidate.record.isStreamable !== false
        ? { kind: "playable", songName: `${candidate.title} ${artist}`.trim() }
        : { kind: "unavailable" };

    return {
      trackNumber: candidate.rawTrackNumber ?? index + 1,
      title: candidate.title,
      artist,
      isExplicit: candidate.record.trackExplicitness === "explicit",
      duration: formatDurationMs(candidate.record.trackTimeMillis),
      playQuery,
    };
  });

  return {
    ...collection,
    type: "Album",
    tracks,
  };
}

export async function getAlbum(browseId: string): Promise<AlbumDetail> {
  if (!isValidAlbumBrowseId(browseId)) {
    throw new Error(`Invalid album browseId: ${browseId}`);
  }
  return defaultAlbumCache.getOrLoad(browseId, async () => {
    const url = `https://itunes.apple.com/lookup?id=${encodeURIComponent(browseId)}&entity=song&country=us`;
    const response = await upstreamFetch(url, {
      signal: AbortSignal.timeout(ALBUM_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(
        `Apple Music album request failed with HTTP ${response.status}`
      );
    }
    const parsed: unknown = await response.json();
    return parseAlbumDetail(parsed);
  });
}
