import { upstreamFetch } from "./http-client";
import { ConcurrencyLimitError, createConcurrencyGate } from "./limits";
import { runYtMusicScript } from "./ytmusic-runner";
import { createTtlCache, getDefaultCacheFile, type TtlCache } from "./ttl-cache";
import {
  YOUTUBE_IMAGE_HOST_SUFFIXES,
  isValidYouTubeVideoId,
  sanitizeHttpsImageUrl,
} from "./url-safety";

const DEFAULT_MEDIA_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CONCURRENT_YTMUSIC_SPAWNS = 3;
const ytMusicConcurrencyGate = createConcurrencyGate(
  MAX_CONCURRENT_YTMUSIC_SPAWNS
);

function normalizeTrackKey(track: string): string {
  return track.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizePairKey(title: string, artist: string): string {
  return `${normalizeTrackKey(artist)}::${normalizeTrackKey(title)}`;
}

function canonicalSongKey(
  title: string,
  artist: string,
  durationSeconds: number
): string {
  return `canonical:${normalizePairKey(title, artist)}::${Math.round(durationSeconds)}`;
}

function isLrclibPayload(value: unknown): value is LrclibPayload {
  return (
    isRecord(value) &&
    (value.syncedLyrics === undefined || typeof value.syncedLyrics === "string") &&
    (value.albumName === undefined || typeof value.albumName === "string") &&
    (value.duration === undefined ||
      (typeof value.duration === "number" && Number.isFinite(value.duration)))
  );
}

function isMusicData(value: unknown): value is MusicData {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    typeof value[0] === "string" &&
    typeof value[1] === "string" &&
    typeof value[2] === "string" &&
    typeof value[3] === "number" &&
    Number.isFinite(value[3]) &&
    typeof value[4] === "string" &&
    typeof value[5] === "string"
  );
}

function isSongData(value: unknown): value is SongData {
  return (
    isRecord(value) &&
    typeof value.youtubeUrl === "string" &&
    typeof value.thumbnailUrl === "string" &&
    isRecord(value.lyrics) &&
    (value.lyrics.kind === "synced" || value.lyrics.kind === "unsynced") &&
    Array.isArray(value.lyrics.lines)
  );
}

const defaultMusicDataCache = createTtlCache<MusicData>({
  defaultTtlMs: DEFAULT_MEDIA_CACHE_TTL_MS,
  maxEntries: 500,
  filePath: getDefaultCacheFile("ytmusic.json"),
  validate: isMusicData,
  flushDebounceMs: 500,
});

const defaultLyricsCache = createTtlCache<SongData>({
  defaultTtlMs: DEFAULT_MEDIA_CACHE_TTL_MS,
  maxEntries: 400,
  filePath: getDefaultCacheFile("lyrics.json"),
  validate: isSongData,
  flushDebounceMs: 500,
});

const defaultLrclibPayloadCache = createTtlCache<LrclibPayload>({
  defaultTtlMs: DEFAULT_MEDIA_CACHE_TTL_MS,
  maxEntries: 100,
  filePath: getDefaultCacheFile("lrclib-probes.json"),
  validate: isLrclibPayload,
  flushDebounceMs: 500,
});

export function flushMediaCaches(): void {
  defaultMusicDataCache.flushSync();
  defaultLyricsCache.flushSync();
  defaultLrclibPayloadCache.flushSync();
}

const HIRAGANA_RE = /[\u3040-\u309F]/;

type UnidecodeFn = (input: string) => string;
type KuroshiroInstance = {
  init(analyzer: unknown): Promise<void>;
  convert(str: string, options?: { mode?: "spaced"; to?: "romaji" }): Promise<string>;
};

let kuroshiroPromise: Promise<KuroshiroInstance> | null = null;
let unidecodeFn: UnidecodeFn | null = null;

async function getUnidecode(): Promise<UnidecodeFn> {
  if (unidecodeFn !== null) return unidecodeFn;
  const mod = await import("unidecode");
  const fn: unknown = typeof mod === "function" ? mod : mod.default;
  if (typeof fn !== "function") {
    throw new Error("Failed to load unidecode");
  }
  unidecodeFn = fn as UnidecodeFn;
  return unidecodeFn;
}

async function getKuroshiro(): Promise<KuroshiroInstance> {
  if (kuroshiroPromise !== null) return kuroshiroPromise;
  kuroshiroPromise = (async () => {
    const [{ default: Kuroshiro }, { default: KuromojiAnalyzer }] =
      await Promise.all([
        import("kuroshiro"),
        import("kuroshiro-analyzer-kuromoji"),
      ]);
    const instance = new Kuroshiro();
    await instance.init(new KuromojiAnalyzer());
    return instance;
  })().catch((error: unknown) => {
    kuroshiroPromise = null;
    throw error;
  });
  return kuroshiroPromise;
}

export type MusicData = [
  title: string,
  artist: string,
  album: string,
  durationSeconds: number,
  videoId: string,
  thumbnailUrl: string,
];

export interface SyncedLyricLine {
  time: number;
  text: string;
}

export interface UnsyncedLyricLine {
  time: null;
  text: string;
}

export type LyricsContent =
  | { kind: "synced"; lines: SyncedLyricLine[] }
  | { kind: "unsynced"; lines: UnsyncedLyricLine[] };

export interface SongData {
  youtubeUrl: string;
  thumbnailUrl: string;
  lyrics: LyricsContent;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
}

export interface LrclibSearchResult {
  trackName: string;
  artistName: string;
  instrumental: boolean;
  hasLyrics: boolean;
}

export class LrclibRateLimitError extends Error {
  constructor(message = "LRCLIB rate limit exceeded (HTTP 429)") {
    super(message);
    this.name = "LrclibRateLimitError";
  }
}

export interface LrclibPayload {
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
}

export function canReuseLrclibPayload(
  payload: LrclibPayload,
  expectedDurationSeconds: number
): boolean {
  const synced = payload.syncedLyrics?.trim() ?? "";
  if (synced === "") {
    return false;
  }
  const album = payload.albumName?.trim() ?? "";
  if (album === "" || album === "-") {
    return false;
  }
  if (
    typeof payload.duration !== "number" ||
    !Number.isFinite(payload.duration) ||
    !Number.isFinite(expectedDurationSeconds)
  ) {
    return false;
  }
  return Math.abs(payload.duration - expectedDurationSeconds) <= 2;
}

const SYNCED_LINE_RE = /^\[(\d{2,}):(\d{2}(?:\.\d{1,3})?)\]\s?(.*)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMusicData(raw: unknown): MusicData {
  if (
    !Array.isArray(raw) ||
    raw.length !== 6 ||
    typeof raw[0] !== "string" ||
    typeof raw[1] !== "string" ||
    typeof raw[2] !== "string" ||
    typeof raw[3] !== "number" ||
    !Number.isFinite(raw[3]) ||
    typeof raw[4] !== "string" ||
    typeof raw[5] !== "string"
  ) {
    throw new Error("ytmusic.py returned an unexpected MusicData payload");
  }
  return [raw[0], raw[1], raw[2], raw[3], raw[4], raw[5]];
}

function parseLrclibPayload(raw: unknown): LrclibPayload {
  if (!isRecord(raw)) {
    throw new Error("LRCLIB returned an unexpected non-object response");
  }

  const payload: LrclibPayload = {};
  if ("trackName" in raw && typeof raw.trackName === "string") {
    payload.trackName = raw.trackName;
  }
  if ("artistName" in raw && typeof raw.artistName === "string") {
    payload.artistName = raw.artistName;
  }
  if ("albumName" in raw && typeof raw.albumName === "string") {
    payload.albumName = raw.albumName;
  }
  if (
    "duration" in raw &&
    typeof raw.duration === "number" &&
    Number.isFinite(raw.duration)
  ) {
    payload.duration = raw.duration;
  }
  if ("instrumental" in raw && typeof raw.instrumental === "boolean") {
    payload.instrumental = raw.instrumental;
  }
  if ("plainLyrics" in raw && typeof raw.plainLyrics === "string") {
    payload.plainLyrics = raw.plainLyrics;
  }
  if ("syncedLyrics" in raw && typeof raw.syncedLyrics === "string") {
    payload.syncedLyrics = raw.syncedLyrics;
  }
  return payload;
}

function parseSyncedLyrics(syncedLyrics: string): SyncedLyricLine[] {
  const lines: SyncedLyricLine[] = [];
  for (const rawLine of syncedLyrics.split(/\r?\n/)) {
    const match = SYNCED_LINE_RE.exec(rawLine);
    if (!match) continue;

    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const text = match[3].trim();
    if (text === "" || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
      continue;
    }

    lines.push({ time: minutes * 60 + seconds, text });
  }
  // Keep times non-decreasing for client binary search.
  return lines.sort((a, b) => a.time - b.time);
}

function parsePlainLyrics(plainLyrics: string): UnsyncedLyricLine[] {
  return plainLyrics
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((text) => text !== "")
    .map((text) => ({ time: null, text }));
}

export function buildFetchOptions(): RequestInit {
  const headers: Record<string, string> = {
    "User-Agent": "Lyrically 0.0.0 (https://github.com/darren-weng/Lyrically)",
  };
  const appId = process.env.LRCLIB_APP_ID?.trim();
  const apiKey = process.env.LRCLIB_API_KEY?.trim();
  if (appId) {
    headers["Lrclib-App-Id"] = appId;
  }
  if (apiKey) {
    headers["Lrclib-Api-Key"] = apiKey;
  }
  return { method: "GET", headers };
}

const rootUrl = "https://lrclib.net/api/";
const DEFAULT_SEARCH_TIMEOUT_MS = 8_000;

function parseLrclibSearchResult(raw: unknown): LrclibSearchResult | null {
  if (!isRecord(raw)) {
    return null;
  }
  const trackName = typeof raw.trackName === "string" ? raw.trackName.trim() : "";
  const artistName = typeof raw.artistName === "string" ? raw.artistName.trim() : "";
  const instrumental = raw.instrumental === true;
  const syncedLyrics =
    typeof raw.syncedLyrics === "string" ? raw.syncedLyrics.trim() : "";
  const plainLyrics =
    typeof raw.plainLyrics === "string" ? raw.plainLyrics.trim() : "";
  return {
    trackName,
    artistName,
    instrumental,
    hasLyrics: syncedLyrics !== "" || plainLyrics !== "",
  };
}

export async function probeSongVocalViaGet(
  params: { trackName: string; artistName: string },
  options?: {
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    payloadCache?: TtlCache<LrclibPayload>;
  }
): Promise<"vocal" | "unknown"> {
  const query = `track_name=${encodeURIComponent(params.trackName)}&artist_name=${encodeURIComponent(params.artistName)}`;
  const url = `${rootUrl}get?${query}`;
  const fetchImpl = options?.fetchImpl ?? upstreamFetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;

  const response = await fetchImpl(url, {
    ...buildFetchOptions(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 429) {
    throw new LrclibRateLimitError();
  }
  if (!response.ok) {
    return "unknown";
  }

  const rawJson: unknown = await response.json();
  const parsed = parseLrclibSearchResult(rawJson);
  if (parsed !== null && !parsed.instrumental && parsed.hasLyrics) {
    const targetCache =
      options?.payloadCache ??
      (options?.fetchImpl === undefined ? defaultLrclibPayloadCache : undefined);
    if (targetCache) {
      try {
        const payload = parseLrclibPayload(rawJson);
        if (
          payload.duration !== undefined &&
          canReuseLrclibPayload(payload, payload.duration)
        ) {
          targetCache.set(
            normalizePairKey(params.trackName, params.artistName),
            payload
          );
        }
      } catch {
        // Ignore payload parse errors during vocal probing so the verdict still succeeds.
      }
    }
    return "vocal";
  }
  return "unknown";
}

export async function searchLrclib(
  params: { trackName: string; artistName: string } | { q: string },
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<LrclibSearchResult[]> {
  const query =
    "q" in params
      ? `q=${encodeURIComponent(params.q)}`
      : `track_name=${encodeURIComponent(params.trackName)}&artist_name=${encodeURIComponent(params.artistName)}`;
  const url = `${rootUrl}search?${query}`;
  const fetchImpl = options?.fetchImpl ?? upstreamFetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;

  const response = await fetchImpl(url, {
    ...buildFetchOptions(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    if (response.status === 429) {
      throw new LrclibRateLimitError();
    }
    throw new Error(
      `LRCLIB search failed with HTTP ${response.status} ${response.statusText}`
    );
  }

  const rawJson: unknown = await response.json();
  if (!Array.isArray(rawJson)) {
    throw new Error("LRCLIB search returned an unexpected non-array response");
  }

  const results: LrclibSearchResult[] = [];
  for (const entry of rawJson) {
    const parsed = parseLrclibSearchResult(entry);
    if (parsed !== null) {
      results.push(parsed);
    }
  }
  return results;
}

export function hasCachedLyrics(track: string): boolean {
  return defaultLyricsCache.get(normalizeTrackKey(track)) !== undefined;
}

export async function getMusicData(track: string): Promise<MusicData> {
  const key = normalizeTrackKey(track);
  return defaultMusicDataCache.getOrLoad(key, async () => {
    const release = ytMusicConcurrencyGate.tryAcquire();
    if (release === null) {
      throw new ConcurrencyLimitError("Too many song lookups in progress");
    }
    try {
      const stdout = await runYtMusicScript(["song", track], {
        timeoutMs: 10_000,
      });
      const parsed: unknown = JSON.parse(stdout);
      return parseMusicData(parsed);
    } finally {
      release();
    }
  });
}

export function buildYoutubeEmbedUrl(videoId: string): string {
  if (!isValidYouTubeVideoId(videoId)) {
    return "";
  }
  return (
    "https://www.youtube.com/embed/" +
    videoId +
    "?enablejsapi=1&controls=0&disablekb=1&rel=0"
  );
}

// returns synced and unsynced lyrics + youtube link
export async function getLyrics(track: string): Promise<SongData> {
  const key = normalizeTrackKey(track);
  return defaultLyricsCache.getOrLoad(key, async () => {
    /** INDEXES OF MUSIC DATA
     * 0: title
     * 1: artist
     * 2: album
     * 3: duration (seconds)
     * 4: youtubeId
     * 5: thumbnailUrl
     */

    const musicData = await getMusicData(track);
    const canonicalKey = canonicalSongKey(
      musicData[0],
      musicData[1],
      musicData[3]
    );
    const aliased = defaultLyricsCache.get(canonicalKey);
    if (aliased !== undefined) {
      return aliased;
    }

    const pairKey = normalizePairKey(musicData[0], musicData[1]);
    const probedPayload = defaultLrclibPayloadCache.get(pairKey);
    let payload: LrclibPayload;

    if (
      probedPayload !== undefined &&
      canReuseLrclibPayload(probedPayload, musicData[3])
    ) {
      payload = probedPayload;
    } else {
      const url =
        rootUrl +
        "get?track_name=" +
        encodeURIComponent(musicData[0]) +
        "&artist_name=" +
        encodeURIComponent(musicData[1]) +
        "&album_name=" +
        encodeURIComponent(musicData[2]) +
        "&duration=" +
        musicData[3];

      const response = await upstreamFetch(url, {
        ...buildFetchOptions(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        if (response.status === 429) {
          throw new Error(
            `LRCLIB rate limit exceeded (HTTP 429) for "${musicData[0]}" by "${musicData[1]}"`
          );
        }
        throw new Error(
          `LRCLIB request failed with HTTP ${response.status} ${response.statusText}`
        );
      }

      const rawJson: unknown = await response.json();
      payload = parseLrclibPayload(rawJson);
    }

    const syncedLines = payload.syncedLyrics
      ? parseSyncedLyrics(payload.syncedLyrics)
      : [];

    let lyrics: LyricsContent | null = null;
    if (syncedLines.length > 0) {
      const transliterated = await transliterateLines(
        syncedLines.map((line) => line.text)
      );
      const lines: SyncedLyricLine[] = [];
      for (let i = 0; i < syncedLines.length; i++) {
        const text = transliterated[i];
        if (text !== "") {
          lines.push({ time: syncedLines[i].time, text });
        }
      }
      if (lines.length > 0) {
        lyrics = { kind: "synced", lines };
      }
    }

    if (lyrics === null) {
      const plainLines = payload.plainLyrics
        ? parsePlainLyrics(payload.plainLyrics)
        : [];
      const transliterated = await transliterateLines(
        plainLines.map((line) => line.text)
      );
      const lines: UnsyncedLyricLine[] = transliterated
        .filter((text) => text !== "")
        .map((text) => ({ time: null, text }));
      lyrics = { kind: "unsynced", lines };
    }

    const songData: SongData = {
      youtubeUrl: buildYoutubeEmbedUrl(musicData[4]),
      thumbnailUrl: sanitizeHttpsImageUrl(
        musicData[5],
        YOUTUBE_IMAGE_HOST_SUFFIXES
      ),
      lyrics,
      ...(payload.trackName !== undefined ? { trackName: payload.trackName } : {}),
      ...(payload.artistName !== undefined
        ? { artistName: payload.artistName }
        : {}),
      ...(payload.albumName !== undefined ? { albumName: payload.albumName } : {}),
      ...(payload.duration !== undefined ? { duration: payload.duration } : {}),
      ...(payload.instrumental !== undefined
        ? { instrumental: payload.instrumental }
        : {}),
    };
    defaultLyricsCache.set(canonicalKey, songData);
    return songData;
  });
}

async function transliterateLines(texts: string[]): Promise<string[]> {
  if (texts.length === 0) {
    return [];
  }

  const joinedText = texts.join("\n");
  if (HIRAGANA_RE.test(joinedText)) {
    return transliterateJapanese(texts);
  }

  const unidecode = await getUnidecode();
  return texts.map((text) => unidecode(text).replace(/\s+/g, " ").trim());
}

export async function transliterateJapanese(
  array: string[]
): Promise<string[]> {
  const [kuroshiro, unidecode] = await Promise.all([
    getKuroshiro(),
    getUnidecode(),
  ]);
  const transliteratedArr: string[] = [];

  for (const item of array) {
    const converted = await kuroshiro.convert(item, {
      mode: "spaced",
      to: "romaji",
    });
    const normalized = unidecode(
      converted.replace(/\s*'\s*/g, "'").replace(/["()]/g, "")
    )
      .replace(/\s+/g, " ")
      .trim();

    transliteratedArr.push(normalized);
  }

  return transliteratedArr;
}

export default { getLyrics };
