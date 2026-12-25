import {
  defaultPortraitCache,
  fetchArtistPortraits,
  type ArtistPortrait,
} from "./artist-portrait";
import { preconnectOrigin, upstreamFetch } from "./http-client";
import { probeSongVocalViaGet } from "./lrclib";
import { getDefaultCacheFile } from "./ttl-cache";
import {
  createVocalFilter,
  type AlbumCandidate,
  type SongCandidate,
} from "./vocal-filter";

export interface SongCard {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumId: string;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
}

export interface AlbumCard {
  browseId: string;
  title: string;
  type: string;
  artist: string;
  year: string;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
}

export interface ArtistCard {
  browseId: string;
  name: string;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
}

export interface SearchResults {
  songs: SongCard[];
  albums: AlbumCard[];
  artists: ArtistCard[];
}

const DEFAULT_LIMIT = 25;
const MIN_LIMIT = 1;
const MAX_LIMIT = 50;
const MAX_FETCH_LIMIT = 100;
const MIN_FETCH_LIMIT = 50;
const BROWSE_TIMEOUT_MS = 15_000;
const defaultVocalFilter = createVocalFilter({
  concurrency: 25,
  spacingMs: 0,
  probeSongFast: probeSongVocalViaGet,
  persistPath: getDefaultCacheFile("vocal-verdicts.json"),
});

const APPLE_ID_RE = /^\d+$/;
const APPLE_ARTWORK_HOST_RE = /^is\d+-ssl\.mzstatic\.com$/i;
const APPLE_SIZE_SUFFIX_RE = /\/\d+x\d+bb\.(jpg|png)$/i;
const ALBUM_URL_ID_RE = /\/album\/[^/]+\/(\d+)/;
const YEAR_RE = /\b(\d{4})\b/;

export function isValidAppleId(value: string): boolean {
  return APPLE_ID_RE.test(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readRequiredString(
  record: Record<string, unknown>,
  key: string
): string | null {
  const value = record[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function readOptionalString(
  record: Record<string, unknown>,
  key: string
): { ok: true; value: string } | { ok: false } {
  if (!(key in record) || record[key] === undefined || record[key] === null) {
    return { ok: true, value: "" };
  }
  const value = record[key];
  if (typeof value !== "string") {
    return { ok: false };
  }
  return { ok: true, value: value.trim() };
}

function clampLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_LIMIT;
  }
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.trunc(limit)));
}

export function upgradeThumbnailUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") return "";

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  if (!APPLE_ARTWORK_HOST_RE.test(parsed.hostname)) {
    return trimmed;
  }

  const updatedPathname = parsed.pathname.replace(
    APPLE_SIZE_SUFFIX_RE,
    "/544x544bb.$1"
  );
  if (updatedPathname === parsed.pathname) {
    return trimmed;
  }
  parsed.pathname = updatedPathname;
  return parsed.toString();
}

function readFeedResults(raw: unknown): unknown[] {
  if (
    !isRecord(raw) ||
    !isRecord(raw.feed) ||
    !Array.isArray(raw.feed.results)
  ) {
    throw new Error("Apple Music returned an unexpected browse payload");
  }
  return raw.feed.results;
}

function parseAppleSong(raw: unknown): SongCandidate | null {
  if (!isRecord(raw)) return null;
  const id = readRequiredString(raw, "id");
  const title = readRequiredString(raw, "name");
  const artist = readOptionalString(raw, "artistName");
  const artistId = readOptionalString(raw, "artistId");
  const url = readOptionalString(raw, "url");
  const thumbnail = readOptionalString(raw, "artworkUrl100");
  if (!id || !isValidAppleId(id) || !title || !artist.ok || !url.ok || !thumbnail.ok) {
    return null;
  }
  const albumId = ALBUM_URL_ID_RE.exec(url.value)?.[1] ?? "";
  return {
    card: {
      id,
      title,
      artist: artist.value,
      album: "",
      albumId,
      thumbnailUrl: upgradeThumbnailUrl(thumbnail.value),
      fallbackThumbnailUrl: thumbnail.value,
    },
    artistId: artistId.ok && isValidAppleId(artistId.value) ? artistId.value : "",
  };
}

function sanitizeAppleArtistUrl(rawUrl: string): string {
  if (rawUrl === "") return "";
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === "music.apple.com" &&
      parsed.pathname.startsWith("/us/artist/")
    ) {
      parsed.search = "";
      parsed.hash = "";
      return parsed.toString();
    }
  } catch {
    return "";
  }
  return "";
}

function parseAppleAlbum(raw: unknown): AlbumCandidate | null {
  if (!isRecord(raw)) return null;
  const browseId = readRequiredString(raw, "id");
  const title = readRequiredString(raw, "name");
  const artist = readOptionalString(raw, "artistName");
  const releaseDate = readOptionalString(raw, "releaseDate");
  const artistId = readOptionalString(raw, "artistId");
  const artistUrl = readOptionalString(raw, "artistUrl");
  const thumbnail = readOptionalString(raw, "artworkUrl100");
  if (
    !browseId ||
    !isValidAppleId(browseId) ||
    !title ||
    !artist.ok ||
    !releaseDate.ok ||
    !thumbnail.ok
  ) {
    return null;
  }
  const year = YEAR_RE.exec(releaseDate.value)?.[1] ?? "";
  return {
    card: {
      browseId,
      title,
      type: "Album",
      artist: artist.value,
      year,
      thumbnailUrl: upgradeThumbnailUrl(thumbnail.value),
      fallbackThumbnailUrl: thumbnail.value,
    },
    artistId: artistId.ok && isValidAppleId(artistId.value) ? artistId.value : "",
    artistUrl: artistUrl.ok ? sanitizeAppleArtistUrl(artistUrl.value) : "",
    primaryGenreName: "",
  };
}

export function parseAppleBrowseCandidates(
  songsRaw: unknown,
  albumsRaw: unknown
): { songs: SongCandidate[]; albums: AlbumCandidate[] } {
  const songItems = readFeedResults(songsRaw);
  const albumItems = readFeedResults(albumsRaw);

  const songs: SongCandidate[] = [];
  for (const item of songItems) {
    const entry = parseAppleSong(item);
    if (entry !== null) {
      songs.push(entry);
    }
  }

  const albums: AlbumCandidate[] = [];
  for (const item of albumItems) {
    const entry = parseAppleAlbum(item);
    if (entry !== null) {
      albums.push(entry);
    }
  }

  return { songs, albums };
}

export function parseAppleBrowsePayloads(
  songsRaw: unknown,
  albumsRaw: unknown,
  limit: number
): SearchResults {
  const { songs: parsedSongs, albums: parsedAlbums } =
    parseAppleBrowseCandidates(songsRaw, albumsRaw);
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : DEFAULT_LIMIT;

  const songs = parsedSongs.slice(0, safeLimit).map((entry) => entry.card);
  const albums = parsedAlbums.slice(0, safeLimit).map((entry) => entry.card);

  // Derive artists from the full albums list so skipping Various Artists and repeats fills the shelf.
  const artists: ArtistCard[] = [];
  const seenArtistIds = new Set<string>();
  for (const entry of parsedAlbums) {
    if (!entry.artistId || !entry.card.artist || seenArtistIds.has(entry.artistId)) {
      continue;
    }
    seenArtistIds.add(entry.artistId);
    artists.push({
      browseId: entry.artistId,
      name: entry.card.artist,
      thumbnailUrl: entry.card.thumbnailUrl,
      fallbackThumbnailUrl: entry.card.fallbackThumbnailUrl,
    });
    if (artists.length >= safeLimit) break;
  }

  return { songs, albums, artists };
}

function readCollectionId(record: Record<string, unknown>): string | null {
  const value = record.collectionId;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return isValidAppleId(trimmed) ? trimmed : null;
  }
  return null;
}

export async function fetchAlbumPrimaryGenres(
  albumIds: readonly string[],
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<Map<string, string>> {
  const genres = new Map<string, string>();
  const validUniqueIds = Array.from(
    new Set(albumIds.map((id) => id.trim()).filter(isValidAppleId))
  );
  if (validUniqueIds.length === 0) {
    return genres;
  }

  const fetchImpl = options?.fetchImpl ?? upstreamFetch;
  const timeoutMs = options?.timeoutMs ?? BROWSE_TIMEOUT_MS;
  const url = `https://itunes.apple.com/lookup?id=${validUniqueIds.join(",")}&country=us`;

  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      console.warn(
        `iTunes genre lookup failed with HTTP ${response.status}; failing open`
      );
      return genres;
    }
    const raw: unknown = await response.json();
    if (!isRecord(raw) || !Array.isArray(raw.results)) {
      console.warn(
        "iTunes genre lookup returned an unexpected payload; failing open"
      );
      return genres;
    }
    for (const entry of raw.results) {
      if (!isRecord(entry)) continue;
      const collectionId = readCollectionId(entry);
      const primaryGenreName = readRequiredString(entry, "primaryGenreName");
      if (collectionId !== null && primaryGenreName !== null) {
        genres.set(collectionId, primaryGenreName);
      }
    }
  } catch (error: unknown) {
    console.warn("iTunes genre lookup failed; failing open:", error);
  }

  return genres;
}

async function fetchAppleJson(url: string): Promise<unknown> {
  const response = await upstreamFetch(url, {
    signal: AbortSignal.timeout(BROWSE_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Apple Music request failed with HTTP ${response.status}`);
  }
  return response.json();
}

export function applyArtistPortraits(
  artists: readonly ArtistCard[],
  portraits: ReadonlyMap<string, Extract<ArtistPortrait, { kind: "photo" }>>
): ArtistCard[] {
  return artists.map((artist) => {
    const portrait = portraits.get(artist.browseId);
    if (!portrait) {
      return artist;
    }
    return {
      ...artist,
      thumbnailUrl: portrait.url,
      fallbackThumbnailUrl: portrait.fallbackUrl,
    };
  });
}

export async function browseCatalog(limit?: number): Promise<SearchResults> {
  const safeLimit = clampLimit(limit);
  const fetchLimit = Math.min(
    MAX_FETCH_LIMIT,
    Math.max(safeLimit * 2, MIN_FETCH_LIMIT)
  );
  preconnectOrigin("https://itunes.apple.com");
  preconnectOrigin("https://music.apple.com");
  preconnectOrigin("https://lrclib.net");

  const [songsRaw, albumsRaw] = await Promise.all([
    fetchAppleJson(
      `https://rss.marketingtools.apple.com/api/v2/us/music/most-played/${fetchLimit}/songs.json`
    ),
    fetchAppleJson(
      `https://rss.marketingtools.apple.com/api/v2/us/music/most-played/${fetchLimit}/albums.json`
    ),
  ]);
  const { songs, albums } = parseAppleBrowseCandidates(songsRaw, albumsRaw);
  const artistUrls = new Map<string, string>();
  for (const entry of albums) {
    if (entry.artistId && entry.artistUrl && !artistUrls.has(entry.artistId)) {
      artistUrls.set(entry.artistId, entry.artistUrl);
    }
  }
  const earlyPortraitIds = new Set<string>();
  const earlyPortraitPromises: Array<
    Promise<Map<string, Extract<ArtistPortrait, { kind: "photo" }>>>
  > = [];

  const catalog = await defaultVocalFilter.filterBrowseCatalog({
    songs,
    albums,
    limit: safeLimit,
    resolveAlbumGenres: () =>
      fetchAlbumPrimaryGenres(albums.map((entry) => entry.card.browseId)),
    onGuaranteedArtists: (artistIds) => {
      const freshIds = artistIds.filter((id) => !earlyPortraitIds.has(id));
      if (freshIds.length === 0) return;
      for (const id of freshIds) {
        earlyPortraitIds.add(id);
      }
      earlyPortraitPromises.push(
        fetchArtistPortraits(freshIds, {
          cache: defaultPortraitCache,
          artistUrls,
        })
      );
    },
  });

  const remainingArtistIds = catalog.artists
    .map((artist) => artist.browseId)
    .filter((id) => !earlyPortraitIds.has(id));
  const portraitMaps = await Promise.all([
    ...earlyPortraitPromises,
    remainingArtistIds.length > 0
      ? fetchArtistPortraits(remainingArtistIds, {
          cache: defaultPortraitCache,
          artistUrls,
        })
      : Promise.resolve(new Map<string, Extract<ArtistPortrait, { kind: "photo" }>>()),
  ]);
  const portraits = new Map<
    string,
    Extract<ArtistPortrait, { kind: "photo" }>
  >();
  for (const map of portraitMaps) {
    for (const [id, portrait] of map) {
      portraits.set(id, portrait);
    }
  }

  return {
    ...catalog,
    artists: applyArtistPortraits(catalog.artists, portraits),
  };
}
