import {
  isRecord,
  readOptionalString,
  readRequiredString,
  upgradeThumbnailUrl,
} from "./search";
import { runYtMusicScript } from "./ytmusic-runner";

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
  year: string | null;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
  tracks: AlbumTrack[];
}

const ALBUM_BROWSE_ID_RE = /^MPRE[A-Za-z0-9_-]+$/;
const YEAR_RE = /\b(\d{4})\b/;
const ALBUM_TIMEOUT_MS = 30_000;

export function isValidAlbumBrowseId(value: string): boolean {
  return ALBUM_BROWSE_ID_RE.test(value);
}

function normalizeYear(raw: string): string | null {
  const match = YEAR_RE.exec(raw.trim());
  return match?.[1] ?? null;
}

function parseAlbumTrack(
  raw: unknown,
  position: number,
  albumArtist: string
): AlbumTrack | null {
  if (!isRecord(raw)) return null;
  const title = readRequiredString(raw, "title");
  if (!title) return null;

  const rawTrackNumber = raw.trackNumber;
  const trackNumber =
    typeof rawTrackNumber === "number" &&
    Number.isInteger(rawTrackNumber) &&
    rawTrackNumber > 0
      ? rawTrackNumber
      : position;

  const rawArtist = readOptionalString(raw, "artist");
  const artist = rawArtist.ok && rawArtist.value ? rawArtist.value : albumArtist;

  const isExplicit = raw.isExplicit === true;

  const rawDuration = raw.duration;
  const duration =
    typeof rawDuration === "string" && rawDuration.trim() !== ""
      ? rawDuration.trim()
      : null;

  const rawVideoId = raw.videoId;
  const videoId = typeof rawVideoId === "string" ? rawVideoId.trim() : "";
  const isAvailable = raw.isAvailable !== false;

  const playQuery: AlbumTrack["playQuery"] =
    isAvailable && videoId !== ""
      ? { kind: "playable", songName: `${title} ${artist}`.trim() }
      : { kind: "unavailable" };

  return {
    trackNumber,
    title,
    artist,
    isExplicit,
    duration,
    playQuery,
  };
}

export function parseAlbumDetail(raw: unknown): AlbumDetail {
  if (!isRecord(raw) || !Array.isArray(raw.tracks)) {
    throw new Error("ytmusic.py returned an unexpected album payload");
  }

  const browseId = readRequiredString(raw, "browseId");
  const title = readRequiredString(raw, "title");
  const type = readOptionalString(raw, "type");
  const artist = readOptionalString(raw, "artist");
  const year = readOptionalString(raw, "year");
  const thumbnail = readOptionalString(raw, "thumbnailUrl");

  if (
    !browseId ||
    !isValidAlbumBrowseId(browseId) ||
    !title ||
    !type.ok ||
    !artist.ok ||
    !year.ok ||
    !thumbnail.ok
  ) {
    throw new Error("ytmusic.py returned an unexpected album payload");
  }

  const albumArtist = artist.value;
  const tracks: AlbumTrack[] = [];
  for (const item of raw.tracks) {
    const track = parseAlbumTrack(item, tracks.length + 1, albumArtist);
    if (track !== null) tracks.push(track);
  }

  return {
    browseId,
    title,
    type: type.value || "Album",
    artist: albumArtist,
    year: normalizeYear(year.value),
    thumbnailUrl: upgradeThumbnailUrl(thumbnail.value),
    fallbackThumbnailUrl: thumbnail.value,
    tracks,
  };
}

export async function getAlbum(browseId: string): Promise<AlbumDetail> {
  if (!isValidAlbumBrowseId(browseId)) {
    throw new Error(`Invalid album browseId: ${browseId}`);
  }
  const stdout = await runYtMusicScript(["album", browseId], {
    timeoutMs: ALBUM_TIMEOUT_MS,
  });
  const parsed: unknown = JSON.parse(stdout);
  return parseAlbumDetail(parsed);
}
