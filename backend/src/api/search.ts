import { runYtMusicScript } from "./ytmusic-runner";

export interface SongCard {
  videoId: string;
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
const BROWSE_TIMEOUT_MS = 30_000;

const UPGRADEABLE_HOSTS = new Set([
  "yt3.googleusercontent.com",
  "lh3.googleusercontent.com",
]);
const GOOGLE_SIZE_SUFFIX_RE = /=w\d+-h\d+[^/?#]*$/;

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

export function upgradeThumbnailUrl(
  url: string,
  options?: { portrait?: boolean }
): string {
  const trimmed = url.trim();
  if (trimmed === "") return "";

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  if (!UPGRADEABLE_HOSTS.has(parsed.hostname)) {
    return trimmed;
  }

  const suffix = options?.portrait
    ? "=w544-h544-p-l90-rj"
    : "=w544-h544-l90-rj";
  const updatedPathname = parsed.pathname.replace(GOOGLE_SIZE_SUFFIX_RE, suffix);
  if (updatedPathname === parsed.pathname) {
    return trimmed;
  }
  parsed.pathname = updatedPathname;
  return parsed.toString();
}

function parseSongCard(raw: unknown): SongCard | null {
  if (!isRecord(raw)) return null;
  const videoId = readRequiredString(raw, "videoId");
  const title = readRequiredString(raw, "title");
  const artist = readOptionalString(raw, "artist");
  const album = readOptionalString(raw, "album");
  const albumId = readOptionalString(raw, "albumId");
  const thumbnail = readOptionalString(raw, "thumbnailUrl");
  if (!videoId || !title || !artist.ok || !album.ok || !albumId.ok || !thumbnail.ok) {
    return null;
  }
  return {
    videoId,
    title,
    artist: artist.value,
    album: album.value,
    albumId: albumId.value,
    thumbnailUrl: upgradeThumbnailUrl(thumbnail.value),
    fallbackThumbnailUrl: thumbnail.value,
  };
}

function parseAlbumCard(raw: unknown): AlbumCard | null {
  if (!isRecord(raw)) return null;
  const browseId = readRequiredString(raw, "browseId");
  const title = readRequiredString(raw, "title");
  const type = readOptionalString(raw, "type");
  const artist = readOptionalString(raw, "artist");
  const year = readOptionalString(raw, "year");
  const thumbnail = readOptionalString(raw, "thumbnailUrl");
  if (!browseId || !title || !type.ok || !artist.ok || !year.ok || !thumbnail.ok) {
    return null;
  }
  return {
    browseId,
    title,
    type: type.value || "Album",
    artist: artist.value,
    year: year.value,
    thumbnailUrl: upgradeThumbnailUrl(thumbnail.value),
    fallbackThumbnailUrl: thumbnail.value,
  };
}

function parseArtistCard(raw: unknown): ArtistCard | null {
  if (!isRecord(raw)) return null;
  const browseId = readRequiredString(raw, "browseId");
  const name = readRequiredString(raw, "name");
  const thumbnail = readOptionalString(raw, "thumbnailUrl");
  if (!browseId || !browseId.startsWith("UC") || !name || !thumbnail.ok) {
    return null;
  }
  return {
    browseId,
    name,
    thumbnailUrl: upgradeThumbnailUrl(thumbnail.value, { portrait: true }),
    fallbackThumbnailUrl: thumbnail.value,
  };
}

export function parseSearchResults(raw: unknown): SearchResults {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.songs) ||
    !Array.isArray(raw.albums) ||
    !Array.isArray(raw.artists)
  ) {
    throw new Error("ytmusic.py returned an unexpected search payload");
  }

  const songs: SongCard[] = [];
  for (const item of raw.songs) {
    const card = parseSongCard(item);
    if (card !== null) songs.push(card);
  }

  const albums: AlbumCard[] = [];
  for (const item of raw.albums) {
    const card = parseAlbumCard(item);
    if (card !== null) albums.push(card);
  }

  const artists: ArtistCard[] = [];
  for (const item of raw.artists) {
    const card = parseArtistCard(item);
    if (card !== null) artists.push(card);
  }

  return { songs, albums, artists };
}

export async function browseCatalog(limit?: number): Promise<SearchResults> {
  const safeLimit = clampLimit(limit);
  const stdout = await runYtMusicScript(["browse", String(safeLimit)], {
    timeoutMs: BROWSE_TIMEOUT_MS,
  });
  const parsed: unknown = JSON.parse(stdout);
  return parseSearchResults(parsed);
}
