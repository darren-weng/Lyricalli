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

export interface LrclibResponse {
  id?: number;
  name?: string;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
  [key: string]: any;
}

export interface SongData extends Omit<LrclibResponse, "plainLyrics"> {
  plainLyrics: string[];
  youtubeUrl: string;
  timestamps: number[];
  thumbnailUrl: string;
}

const fetchOptions: RequestInit = {
  method: "GET",
  headers: {
    "User-Agent": "Lyrically 0.0.0 (https://github.com/darren-weng/Lyrically)",
  },
};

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
        const musicData = JSON.parse(stdoutData) as MusicData;
        resolve(musicData);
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

  const response = await fetch(url, fetchOptions);
  const rawSongData = (await response.json()) as LrclibResponse;
  console.log(rawSongData);

  const songData: SongData = {
    ...rawSongData,
    plainLyrics: [],
    youtubeUrl:
      "https://www.youtube.com/embed/" + musicData[4] + "?enablejsapi=1",
    timestamps: [],
    thumbnailUrl: musicData[5],
  };

  // pulls timestamps from synced lyrics string
  const syncedLyricsArr = songData.syncedLyrics
    ? songData.syncedLyrics.split("\n")
    : [];
  const timestampArr: number[] = [];

  for (let i = 0; i < syncedLyricsArr.length; ++i) {
    // removes all timestamps with no lyrics
    const line = syncedLyricsArr[i].substring(10);
    if (line === " ") continue;

    // gets timestamp in seconds
    const min = parseFloat(syncedLyricsArr[i].substring(1, 3));
    const sec = parseFloat(syncedLyricsArr[i].substring(4, 9));
    const timestamp = min * 60 + sec;

    if (!isNaN(timestamp)) {
      timestampArr.push(timestamp);
    }
  }

  // * ------------------- romanization starts here ---------------------- * //
  // gets rid of empty lines and creates an array
  const rawLyrics = rawSongData.plainLyrics ?? "";
  const lyricsArr = rawLyrics.split("\n").filter((item) => item !== "");

  if (rawLyrics && Kuroshiro.Util.hasHiragana(rawLyrics)) {
    if (!kuroshiroInit) {
      await kuroshiro.init(new KuromojiAnalyzer());
      kuroshiroInit = true;
    }
    const decodedArr = await transliterateJapanese(lyricsArr);
    songData.plainLyrics = decodedArr;
  } else {
    const decodedArr: string[] = [];
    for (let i = 0; i < lyricsArr.length; i++) {
      decodedArr.push(unidecode(lyricsArr[i].replace(/\s+/g, " ")));
    }
    songData.plainLyrics = decodedArr;
  }

  songData.timestamps = timestampArr;

  return songData;
}

export async function transliterateJapanese(
  array: string[]
): Promise<string[]> {
  const transliteratedArr: string[] = [];

  for (let i = 0; i < array.length; i++) {
    let converted = await kuroshiro.convert(array[i], {
      mode: "spaced",
      to: "romaji",
    });
    // removes spaces before and after an apostrophe, removes quotes, removes extra spaces
    converted = unidecode(
      converted
        .replace(/\s*'\s*/g, "'") // Remove spaces before and after an apostrophe
        .replace(/["()]/g, "") // Remove all instances of quotes
        .replace(/\s+/g, " ") // Replace multiple spaces with a single space
        .trim()
    );

    transliteratedArr.push(converted);
  }

  return transliteratedArr;
}

export default { getLyrics };
