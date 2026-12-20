import Kuroshiro from "kuroshiro";
import KuromojiAnalyzer from "kuroshiro-analyzer-kuromoji";
import unidecode from "unidecode";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";

const kuroshiro = new Kuroshiro();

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

interface LrclibPayload {
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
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

function buildFetchOptions(): RequestInit {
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
let kuroshiroInit = false;

function findYtMusicScript(): string {
  const candidates = [
    path.join(__dirname, "ytmusic.py"),
    path.resolve(process.cwd(), "backend", "src", "api", "ytmusic.py"),
    path.join(__dirname, "..", "..", "backend", "src", "api", "ytmusic.py"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(process.cwd(), "backend", "src", "api", "ytmusic.py");
}

export function getMusicData(track: string): Promise<MusicData> {
  return new Promise((resolve, reject) => {
    const pythonScript = findYtMusicScript();
    const pythonChild = spawn("python3", [pythonScript, track]);

    let stdoutData = "";
    let stderrData = "";

    pythonChild.stdout.on("data", (data: Buffer) => {
      stdoutData += data.toString();
    });

    pythonChild.stderr.on("data", (data: Buffer) => {
      stderrData += data.toString();
    });

    pythonChild.on("close", (code: number | null) => {
      if (code !== 0) {
        return reject(
          new Error(`Python process exited with code ${code}: ${stderrData}`)
        );
      }
      try {
        const parsed: unknown = JSON.parse(stdoutData);
        resolve(parseMusicData(parsed));
      } catch (error) {
        reject(error);
      }
    });

    pythonChild.on("error", (err: Error) => {
      reject(err);
    });
  });
}

// returns synced and unsynced lyrics + youtube link
export async function getLyrics(track: string): Promise<SongData> {
  /** INDEXES OF MUSIC DATA
   * 0: title
   * 1: artist
   * 2: album
   * 3: duration (seconds)
   * 4: youtubeId
   * 5: thumbnailUrl
   */

  const musicData = await getMusicData(track);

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

  console.log(url);

  const response = await fetch(url, buildFetchOptions());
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
  const payload = parseLrclibPayload(rawJson);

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

  return {
    youtubeUrl:
      "https://www.youtube.com/embed/" +
      musicData[4] +
      "?enablejsapi=1&controls=0&disablekb=1&rel=0",
    thumbnailUrl: musicData[5],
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
}

async function transliterateLines(texts: string[]): Promise<string[]> {
  if (texts.length === 0) {
    return [];
  }

  const joinedText = texts.join("\n");
  if (Kuroshiro.Util.hasHiragana(joinedText)) {
    if (!kuroshiroInit) {
      await kuroshiro.init(new KuromojiAnalyzer());
      kuroshiroInit = true;
    }
    return transliterateJapanese(texts);
  }

  return texts.map((text) => unidecode(text).replace(/\s+/g, " ").trim());
}

export async function transliterateJapanese(
  array: string[]
): Promise<string[]> {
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
