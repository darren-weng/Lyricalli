import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

type CallCategory =
  | "apple_rss"
  | "itunes_lookup_genres"
  | "itunes_lookup_album"
  | "itunes_lookup_artist"
  | "itunes_search_artist"
  | "itunes_search_album"
  | "itunes_search_song"
  | "apple_artist_301"
  | "apple_artist_html"
  | "lrclib_get"
  | "lrclib_search"
  | "ytmusic_spawn"
  | "other";

interface ScenarioResult {
  name: string;
  totalCalls: number;
  httpCalls: number;
  ytmusicSpawns: number;
  bytesReceived: number;
  byCategory: Partial<Record<CallCategory, number>>;
  notes?: Record<string, number | string | boolean>;
}

interface BenchmarkReport {
  generatedAt: string;
  nodeVersion: string;
  scenarios: ScenarioResult[];
  staticAudit: {
    duplicateCssFontImports: string[];
    cssFontImportCount: number;
    responses: Array<{
      path: string;
      status: number;
      cacheControl: string | null;
      etag: string | null;
      contentEncoding: string | null;
      bytes: number;
    }>;
  };
  pythonColdImport: {
    runsMs: number[];
    medianMs: number;
    error?: string;
  };
}

interface RecordedState {
  counts: Partial<Record<CallCategory, number>>;
  bytes: number;
  ytmusicSpawns: number;
  artistPortraitIds: string[];
}

function emptyState(): RecordedState {
  return {
    counts: {},
    bytes: 0,
    ytmusicSpawns: 0,
    artistPortraitIds: [],
  };
}

function bump(state: RecordedState, category: CallCategory, bytes = 0): void {
  state.counts[category] = (state.counts[category] ?? 0) + 1;
  state.bytes += bytes;
}

function makeFakeSpawn(
  state: RecordedState,
  onSong: (query: string) => [string, string, string, number, string, string]
): typeof childProcess.spawn {
  const realSpawn = childProcess.spawn;
  return function fakeSpawn(
    command: string,
    args?: readonly string[],
    options?: childProcess.SpawnOptions
  ): childProcess.ChildProcess {
    const firstArg = args?.[0] ?? "";
    if (command === "python3" && firstArg.endsWith("ytmusic.py")) {
      state.ytmusicSpawns += 1;
      bump(state, "ytmusic_spawn");
      const query = args?.[2] ?? "";
      const payload = JSON.stringify(onSong(query));
      const child = new EventEmitter() as childProcess.ChildProcess;
      const stdout = new Readable({ read() {} });
      const stderr = new Readable({ read() {} });
      (child as { stdout: Readable }).stdout = stdout;
      (child as { stderr: Readable }).stderr = stderr;
      child.kill = () => true;
      setImmediate(() => {
        stdout.push(Buffer.from(payload, "utf8"));
        stdout.push(null);
        stderr.push(null);
        child.emit("close", 0);
      });
      return child;
    }
    return realSpawn(command, args ?? [], options ?? {});
  } as typeof childProcess.spawn;
}

function jsonResp(payload: unknown, state: RecordedState, cat: CallCategory, status = 200): Response {
  const body = JSON.stringify(payload);
  bump(state, cat, Buffer.byteLength(body, "utf8"));
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function htmlHeadResp(
  imageUrl: string | null,
  state: RecordedState,
  cat: CallCategory,
  padBodyBytes = 60_000
): Response {
  const head = imageUrl
    ? `<!doctype html><html><head><meta property="og:image" content="${imageUrl}" /></head>`
    : `<!doctype html><html><head><title>Artist</title></head>`;
  const full = `${head}<body>${"x".repeat(padBodyBytes)}</body></html>`;
  bump(state, cat, Buffer.byteLength(head, "utf8"));
  return new Response(full, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function buildBrowseFixtures() {
  const songs = Array.from({ length: 50 }, (_, i) => {
    const id = String(10000 + i);
    const artistId = String(2000 + (i % 25));
    const albumId = String(3000 + i);
    const title = `Track ${i + 1}`;
    const artist = `Artist ${(i % 25) + 1}`;
    return {
      id,
      name: title,
      artistName: artist,
      artistId,
      url: `https://music.apple.com/us/album/album-${i + 1}/${albumId}?i=${id}`,
      artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/Music/${id}/100x100bb.jpg`,
    };
  });

  const albums = Array.from({ length: 50 }, (_, i) => {
    const id = String(5000 + i);
    const artistId = String(2000 + i);
    const artistSlug = `artist-${i + 1}`;
    return {
      id,
      name: `Album ${i + 1}`,
      artistName: `Artist ${i + 1}`,
      artistId,
      artistUrl: `https://music.apple.com/us/artist/${artistSlug}/${artistId}`,
      releaseDate: "2026-01-15",
      artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/Music/${id}/100x100bb.jpg`,
    };
  });

  const genreByAlbumId = new Map<string, string>();
  albums.forEach((album, i) => {
    if (i === 2) {
      genreByAlbumId.set(album.id, "New Age");
    } else if (i === 4 || i === 7) {
      genreByAlbumId.set(album.id, "Soundtrack");
    } else {
      genreByAlbumId.set(album.id, "Pop");
    }
  });

  return { songs, albums, genreByAlbumId };
}

function makeSyncedLrc(title: string, artist: string): string {
  const lines = Array.from(
    { length: 24 },
    (_, i) => `[00:${String(i * 2).padStart(2, "0")}.00] ${title} line ${i + 1} by ${artist}`
  );
  return lines.join("\n");
}

function createFixtureFetch(
  state: RecordedState,
  options: {
    allVocalSongs?: boolean;
    noPhotoArtistIds?: Set<string>;
    simulate301OnBareArtistUrl?: boolean;
  } = {}
): typeof fetch {
  const { songs, albums, genreByAlbumId } = buildBrowseFixtures();
  const noPhoto = options.noPhotoArtistIds ?? new Set(["2010", "2020", "999002"]);
  const allVocal = options.allVocalSongs ?? false;
  const simulate301 = options.simulate301OnBareArtistUrl ?? true;

  return async (input: string | URL | Request): Promise<Response> => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(raw);

    if (url.hostname === "rss.marketingtools.apple.com") {
      if (url.pathname.endsWith("/songs.json")) {
        return jsonResp({ feed: { results: songs } }, state, "apple_rss");
      }
      if (url.pathname.endsWith("/albums.json")) {
        return jsonResp({ feed: { results: albums } }, state, "apple_rss");
      }
    }

    if (url.hostname === "itunes.apple.com" && url.pathname === "/lookup") {
      const entity = url.searchParams.get("entity");
      const idParam = url.searchParams.get("id") ?? "";
      if (entity === "song") {
        const albumId = idParam;
        return jsonResp(
          {
            results: [
              {
                wrapperType: "collection",
                collectionId: Number(albumId),
                collectionName: `Album ${albumId}`,
                artistName: "Fixture Artist",
                artistId: 999001,
                releaseDate: "2025-05-01T07:00:00Z",
                artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/Music/${albumId}/100x100bb.jpg`,
              },
              ...Array.from({ length: 10 }, (_, idx) => ({
                wrapperType: "track",
                kind: "song",
                trackNumber: idx + 1,
                discNumber: 1,
                trackName: `Song ${idx + 1}`,
                artistName: "Fixture Artist",
                trackTimeMillis: 195_000,
                isStreamable: true,
              })),
            ],
          },
          state,
          "itunes_lookup_album"
        );
      }
      if (entity === "album") {
        const artistId = idParam;
        const slug = `fixture-artist-${artistId}`;
        return jsonResp(
          {
            results: [
              {
                wrapperType: "artist",
                artistId: Number(artistId),
                artistName: `Fixture Artist ${artistId}`,
                artistLinkUrl: `https://music.apple.com/us/artist/${slug}/${artistId}?uo=4`,
              },
              {
                wrapperType: "collection",
                collectionType: "Album",
                collectionId: 770001,
                artistId: Number(artistId),
                collectionName: "Fixture LP",
                releaseDate: "2025-03-01T07:00:00Z",
                trackCount: 12,
                artworkUrl100: "https://is1-ssl.mzstatic.com/image/thumb/Music/770001/100x100bb.jpg",
              },
            ],
          },
          state,
          "itunes_lookup_artist"
        );
      }
      const ids = idParam.split(",").filter(Boolean);
      return jsonResp(
        {
          results: ids.map((id) => ({
            collectionId: Number(id),
            primaryGenreName: genreByAlbumId.get(id) ?? "Pop",
          })),
        },
        state,
        "itunes_lookup_genres"
      );
    }

    if (url.hostname === "itunes.apple.com" && url.pathname === "/search") {
      const entity = url.searchParams.get("entity");
      const term = url.searchParams.get("term") ?? "query";
      if (entity === "musicArtist") {
        return jsonResp(
          {
            results: [
              { wrapperType: "artist", artistId: 159260351, artistName: `Taylor ${term}` },
              { wrapperType: "artist", artistId: 1504424880, artistName: "Laufey" },
            ],
          },
          state,
          "itunes_search_artist"
        );
      }
      if (entity === "album") {
        return jsonResp(
          {
            results: [
              {
                wrapperType: "collection",
                collectionType: "Album",
                collectionId: 880001,
                artistId: 159260351,
                artistName: `Taylor ${term}`,
                collectionName: `Album for ${term}`,
                releaseDate: "2024-01-01T07:00:00Z",
                trackCount: 12,
                artworkUrl100: "https://is1-ssl.mzstatic.com/image/thumb/Music/880001/100x100bb.jpg",
              },
            ],
          },
          state,
          "itunes_search_album"
        );
      }
      if (entity === "song") {
        return jsonResp(
          {
            results: [
              {
                wrapperType: "track",
                kind: "song",
                trackId: 990001,
                collectionId: 880001,
                artistId: 159260351,
                artistName: `Taylor ${term}`,
                collectionName: `Album for ${term}`,
                trackName: `Song for ${term}`,
                artworkUrl100: "https://is1-ssl.mzstatic.com/image/thumb/Music/880001/100x100bb.jpg",
              },
            ],
          },
          state,
          "itunes_search_song"
        );
      }
    }

    if (url.hostname === "lrclib.net" && url.pathname === "/api/get") {
      const trackName = url.searchParams.get("track_name") ?? "";
      const artistName = url.searchParams.get("artist_name") ?? "";
      const match = /^Track (\d+)$/.exec(trackName);
      const trackIdx = match ? Number(match[1]) - 1 : -1;
      if (!allVocal && trackIdx === 5) {
        return jsonResp({ message: "Not Found" }, state, "lrclib_get", 404);
      }
      if (!allVocal && trackIdx === 9) {
        return jsonResp(
          {
            trackName,
            artistName,
            albumName: "Instrumental Album",
            duration: 210,
            instrumental: true,
            syncedLyrics: "",
            plainLyrics: "",
          },
          state,
          "lrclib_get"
        );
      }
      const lrc = makeSyncedLrc(trackName, artistName);
      return jsonResp(
        {
          id: 100000 + Math.max(0, trackIdx),
          trackName,
          artistName,
          albumName: "Fixture Album",
          duration: 210,
          instrumental: false,
          syncedLyrics: lrc,
          plainLyrics: lrc.replace(/\[\d{2}:\d{2}\.\d{2}\]\s?/g, ""),
        },
        state,
        "lrclib_get"
      );
    }

    if (url.hostname === "lrclib.net" && url.pathname === "/api/search") {
      const q = url.searchParams.get("q");
      const trackName = url.searchParams.get("track_name") ?? "";
      const artistName = q ?? url.searchParams.get("artist_name") ?? "";
      const lrc = makeSyncedLrc(trackName || "Artist Track", artistName);
      const rows =
        trackName === "Track 6"
          ? []
          : trackName === "Track 10"
            ? [
                {
                  trackName,
                  artistName,
                  instrumental: true,
                  syncedLyrics: "",
                  plainLyrics: "",
                },
              ]
            : Array.from({ length: 12 }, (_, i) => ({
                trackName: `${trackName || "Song"} ${i + 1}`,
                artistName,
                instrumental: false,
                syncedLyrics: lrc,
                plainLyrics: lrc.replace(/\[\d{2}:\d{2}\.\d{2}\]\s?/g, ""),
              }));
      return jsonResp(rows, state, "lrclib_search");
    }

    if (url.hostname === "music.apple.com" && url.pathname.startsWith("/us/artist/")) {
      const parts = url.pathname.split("/").filter(Boolean);
      const isBare = parts.length === 3 && /^\d+$/.test(parts[2] ?? "");
      const artistId = parts[parts.length - 1] ?? "";
      if (isBare && simulate301) {
        bump(state, "apple_artist_301");
        const redirected = new URL(
          `https://music.apple.com/us/artist/fixture-artist-${artistId}/${artistId}`
        );
        return fetch(redirected.toString());
      }
      state.artistPortraitIds.push(artistId);
      const imgUrl = noPhoto.has(artistId)
        ? null
        : `https://is1-ssl.mzstatic.com/image/thumb/Features/${artistId}/1200x630cw.png`;
      return htmlHeadResp(imgUrl, state, "apple_artist_html");
    }

    bump(state, "other");
    return new Response("Not Found", { status: 404 });
  };
}

function summarize(
  name: string,
  state: RecordedState,
  notes?: Record<string, number | string | boolean>
): ScenarioResult {
  const totalCalls = Object.values(state.counts).reduce((sum, n) => sum + (n ?? 0), 0);
  return {
    name,
    totalCalls,
    httpCalls: totalCalls - state.ytmusicSpawns,
    ytmusicSpawns: state.ytmusicSpawns,
    bytesReceived: state.bytes,
    byCategory: state.counts,
    ...(notes ? { notes } : {}),
  };
}

async function withFreshModules<T>(
  cacheDir: string,
  fn: (ctx: {
    browseCatalog: typeof import("../backend/src/api/search").browseCatalog;
    getArtist: typeof import("../backend/src/api/artist").getArtist;
    getAlbum: typeof import("../backend/src/api/album").getAlbum;
    getSuggestions: typeof import("../backend/src/api/suggest").getSuggestions;
    getLyrics: typeof import("../backend/src/api/lrclib").getLyrics;
    createBrowseCache: typeof import("../backend/src/api/browse-cache").createBrowseCache;
    getDefaultCacheFile: typeof import("../backend/src/api/ttl-cache").getDefaultCacheFile;
    createAppServer: typeof import("../backend/src/app").createAppServer;
    flushMediaCaches: typeof import("../backend/src/api/lrclib").flushMediaCaches;
    flushAlbumCache: typeof import("../backend/src/api/album").flushAlbumCache;
    flushArtistCache: typeof import("../backend/src/api/artist").flushArtistCache;
    defaultSuggestCache: typeof import("../backend/src/api/suggest").defaultSuggestCache;
    defaultPortraitCache: typeof import("../backend/src/api/artist-portrait").defaultPortraitCache;
  }) => Promise<T>
): Promise<T> {
  process.env.NODE_ENV = "test";
  process.env.LYRICALLI_CACHE_DIR = cacheDir;

  // Clear compiled/tsx module cache so each scenario loads clean TTL caches from cacheDir.
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${path.sep}backend${path.sep}src${path.sep}`)) {
      delete require.cache[key];
    }
  }

  const searchMod = require("../backend/src/api/search");
  const artistMod = require("../backend/src/api/artist");
  const albumMod = require("../backend/src/api/album");
  const suggestMod = require("../backend/src/api/suggest");
  const lrclibMod = require("../backend/src/api/lrclib");
  const browseCacheMod = require("../backend/src/api/browse-cache");
  const ttlCacheMod = require("../backend/src/api/ttl-cache");
  const portraitMod = require("../backend/src/api/artist-portrait");
  const appMod = require("../backend/src/app");

  return fn({
    browseCatalog: searchMod.browseCatalog,
    getArtist: artistMod.getArtist,
    getAlbum: albumMod.getAlbum,
    getSuggestions: suggestMod.getSuggestions,
    getLyrics: lrclibMod.getLyrics,
    createBrowseCache: browseCacheMod.createBrowseCache,
    getDefaultCacheFile: ttlCacheMod.getDefaultCacheFile,
    createAppServer: appMod.createAppServer,
    flushMediaCaches: lrclibMod.flushMediaCaches,
    flushAlbumCache: albumMod.flushAlbumCache,
    flushArtistCache: artistMod.flushArtistCache,
    defaultSuggestCache: suggestMod.defaultSuggestCache,
    defaultPortraitCache: portraitMod.defaultPortraitCache,
  });
}

function makeTempDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `lyricalli-bench-${label}-`));
}

function rmSafe(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function measurePythonColdImport(): BenchmarkReport["pythonColdImport"] {
  const runsMs: number[] = [];
  const snippet =
    "import time; t0=time.perf_counter(); from ytmusicapi import YTMusic; YTMusic(); print((time.perf_counter()-t0)*1000)";
  for (let i = 0; i < 3; i += 1) {
    const t0 = performance.now();
    const res = childProcess.spawnSync("python3", ["-c", snippet], {
      encoding: "utf8",
      timeout: 15_000,
    });
    if (res.status !== 0) {
      return {
        runsMs,
        medianMs: 0,
        error: res.stderr?.trim() || res.error?.message || `exit ${res.status}`,
      };
    }
    runsMs.push(Math.round((performance.now() - t0) * 10) / 10);
  }
  const sorted = [...runsMs].sort((a, b) => a - b);
  return {
    runsMs,
    medianMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
  };
}

function collectDuplicateCssFontImports(): { count: number; duplicates: string[] } {
  const styleDir = path.resolve(process.cwd(), "frontend/src/style");
  const seen = new Map<string, string[]>();
  let count = 0;
  const importRe = /@import\s+url\((["']?)([^"')]+)\1\)/g;
  for (const file of fs.readdirSync(styleDir)) {
    if (!file.endsWith(".css")) continue;
    const text = fs.readFileSync(path.join(styleDir, file), "utf8");
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(text)) !== null) {
      count += 1;
      const url = m[2] ?? "";
      const list = seen.get(url) ?? [];
      list.push(file);
      seen.set(url, list);
    }
  }
  const duplicates: string[] = [];
  for (const [url, files] of seen) {
    if (files.length > 1) {
      duplicates.push(`${url} (${files.join(", ")})`);
    }
  }
  return { count, duplicates };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const outIdx = args.indexOf("--out");
  const outPath = outIdx >= 0 ? args[outIdx + 1] : undefined;
  const compareIdx = args.indexOf("--compare");
  const comparePath = compareIdx >= 0 ? args[compareIdx + 1] : undefined;

  const originalFetch = globalThis.fetch;
  const originalSpawn = childProcess.spawn;
  const originalDateNow = Date.now;
  const tempDirs: string[] = [];

  const scenarios: ScenarioResult[] = [];
  let staticAudit: BenchmarkReport["staticAudit"] = {
    duplicateCssFontImports: [],
    cssFontImportCount: 0,
    responses: [],
  };

  try {
    {
      const dir = makeTempDir("browse-all-vocal");
      tempDirs.push(dir);
      const state = emptyState();
      globalThis.fetch = createFixtureFetch(state, { allVocalSongs: true });
      const catalog = await withFreshModules(dir, (m) => m.browseCatalog(25));
      const finalArtistIds = new Set(catalog.artists.map((a) => a.browseId));
      const wastedPortraits = state.artistPortraitIds.filter((id) => !finalArtistIds.has(id)).length;
      scenarios.push(
        summarize("browse_cold_all_vocal", state, {
          songsReturned: catalog.songs.length,
          albumsReturned: catalog.albums.length,
          artistsReturned: catalog.artists.length,
          wastedEarlyPortraits: wastedPortraits,
        })
      );
    }

    {
      const dir = makeTempDir("browse-fallbacks");
      tempDirs.push(dir);
      const state = emptyState();
      globalThis.fetch = createFixtureFetch(state, { allVocalSongs: false });
      const catalog = await withFreshModules(dir, (m) => m.browseCatalog(25));
      scenarios.push(
        summarize("browse_cold_with_fallbacks", state, {
          songsReturned: catalog.songs.length,
          albumsReturned: catalog.albums.length,
          artistsReturned: catalog.artists.length,
        })
      );
    }

    {
      const dir = makeTempDir("browse-and-play");
      tempDirs.push(dir);
      const state = emptyState();
      globalThis.fetch = createFixtureFetch(state, { allVocalSongs: true });
      childProcess.spawn = makeFakeSpawn(state, (query) => {
        const m = /^Track (\d+) Artist (\d+)$/.exec(query);
        const title = m ? `Track ${m[1]}` : "Track 1";
        const artist = m ? `Artist ${m[2]}` : "Artist 1";
        return [title, artist, "Fixture Album", 210, "dQw4w9WgXcQ", "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"];
      });
      await withFreshModules(dir, async (m) => {
        const catalog = await m.browseCatalog(25);
        for (const song of catalog.songs.slice(0, 5)) {
          await m.getLyrics(`${song.title} ${song.artist}`);
        }
      });
      childProcess.spawn = originalSpawn;
      if (state.ytmusicSpawns !== 5) {
        throw new Error(`Expected 5 mocked ytmusic spawns, got ${state.ytmusicSpawns}`);
      }
      scenarios.push(
        summarize("browse_cold_plus_play_5_top_songs", state, {
          duplicateLrclibGetCalls: Math.max(0, (state.counts.lrclib_get ?? 0) - 25),
        })
      );
    }

    {
      const dir = makeTempDir("browse-13h");
      tempDirs.push(dir);
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      const seedState = emptyState();
      globalThis.fetch = createFixtureFetch(seedState, { allVocalSongs: true });
      await withFreshModules(dir, async (m) => {
        const bc = m.createBrowseCache(() => m.browseCatalog(25), {
          filePath: m.getDefaultCacheFile("browse.json"),
        });
        await bc.getSnapshot();
        m.defaultPortraitCache.flushSync();
      });

      const warmState = emptyState();
      globalThis.fetch = createFixtureFetch(warmState, { allVocalSongs: true });
      await withFreshModules(dir, async (m) => {
        const bc = m.createBrowseCache(() => m.browseCatalog(25), {
          filePath: m.getDefaultCacheFile("browse.json"),
        });
        await bc.getSnapshot();
      });
      scenarios.push(summarize("browse_warm_restart", warmState));

      Date.now = () => t0 + 13 * 60 * 60 * 1000;
      const refreshState = emptyState();
      globalThis.fetch = createFixtureFetch(refreshState, { allVocalSongs: true });
      await withFreshModules(dir, async (m) => {
        const bc = m.createBrowseCache(() => m.browseCatalog(25), {
          filePath: m.getDefaultCacheFile("browse.json"),
        });
        await bc.getSnapshot();
      });
      Date.now = originalDateNow;
      scenarios.push(
        summarize("browse_refresh_after_13h", refreshState, {
          uncachedNoPhotoRefetches: refreshState.counts.apple_artist_html ?? 0,
        })
      );
    }

    {
      const dir = makeTempDir("suggest-session");
      tempDirs.push(dir);
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      const state = emptyState();
      globalThis.fetch = createFixtureFetch(state);
      const pauses = [
        "ta",
        "tay",
        "taylor",
        "taylor sw",
        "taylor swift",
        "la",
        "lau",
        "lauf",
        "Laufey",
        "laufey",
      ];
      await withFreshModules(dir, async (m) => {
        for (const q of pauses) {
          await m.getSuggestions(q);
        }
      });
      Date.now = originalDateNow;
      scenarios.push(
        summarize("suggest_typing_session_2_searches", state, {
          clientSuggestRequests: pauses.length,
          distinctQueries: 9,
          threeLetterPlusQueries: pauses.slice(0, 9).filter((q) => q.length >= 3).length,
        })
      );
    }

    {
      const dir = makeTempDir("artist-cases");
      tempDirs.push(dir);
      const coldState = emptyState();
      globalThis.fetch = createFixtureFetch(coldState);
      await withFreshModules(dir, async (m) => {
        await m.getArtist("999001");
      });
      scenarios.push(summarize("artist_cold_with_photo", coldState));

      const noPhotoState = emptyState();
      globalThis.fetch = createFixtureFetch(noPhotoState);
      await withFreshModules(dir, async (m) => {
        await m.getArtist("999002");
        await m.getArtist("999002");
        await m.getArtist("999002");
      });
      scenarios.push(
        summarize("artist_no_photo_3_visits", noPhotoState, {
          expectedIfCached: 2,
        })
      );

      const concurrentState = emptyState();
      globalThis.fetch = createFixtureFetch(concurrentState);
      await withFreshModules(dir, async (m) => {
        await Promise.all([
          m.getArtist("999003"),
          m.getArtist("999003"),
          m.getArtist("999003"),
          m.getArtist("999003"),
          m.getArtist("999003"),
        ]);
      });
      scenarios.push(
        summarize("artist_cold_5_concurrent", concurrentState, {
          expectedWithSingleFlight: 2,
        })
      );
    }

    {
      const dir = makeTempDir("ttl-24h");
      tempDirs.push(dir);
      let clock = 1_800_000_000_000;
      Date.now = () => clock;
      const state = emptyState();
      globalThis.fetch = createFixtureFetch(state);
      await withFreshModules(dir, async (m) => {
        for (let hour = 0; hour < 24; hour += 2) {
          clock = 1_800_000_000_000 + hour * 60 * 60 * 1000;
          await m.getAlbum("888001");
          await m.getArtist("999004");
          await m.getSuggestions("taylor swift");
        }
      });
      Date.now = originalDateNow;
      scenarios.push(
        summarize("ttl_churn_every_2h_for_24h", state, {
          visitsPerEntity: 12,
          expectedWith24hTtlOnly: 7,
          expectedWithTtlPlusLinkAnd2Entity: 5,
        })
      );
    }

    {
      const dir = makeTempDir("play-key-frag");
      tempDirs.push(dir);
      const state = emptyState();
      globalThis.fetch = createFixtureFetch(state, { allVocalSongs: true });
      childProcess.spawn = makeFakeSpawn(state, () => [
        "Purple",
        "Olivia Rodrigo",
        "Fixture Album",
        240,
        "dQw4w9WgXcQ",
        "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      ]);
      await withFreshModules(dir, async (m) => {
        await m.getLyrics("Purple Olivia Rodrigo");
        await m.getLyrics("purple  olivia rodrigo");
        await m.getLyrics("Olivia Rodrigo Purple");
        await m.getLyrics("Purple");
      });
      childProcess.spawn = originalSpawn;
      scenarios.push(
        summarize("play_key_fragmentation_4_queries", state, {
          note: "same canonical song returned for all 4 queries",
        })
      );
    }

    {
      const dir = makeTempDir("static-audit");
      tempDirs.push(dir);
      const cssFonts = collectDuplicateCssFontImports();
      const state = emptyState();
      globalThis.fetch = createFixtureFetch(state, { allVocalSongs: true });
      const responses = await withFreshModules(dir, async (m) => {
        const srv = m.createAppServer();
        await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
        const addr = srv.address();
        if (!addr || typeof addr === "string") {
          srv.close();
          throw new Error("Expected numeric listen port");
        }
        const base = `http://127.0.0.1:${addr.port}`;
        const paths = ["/search", "/style/play.css", "/script/search-header.js", "/api/suggest?q=Laufey"];
        const out: BenchmarkReport["staticAudit"]["responses"] = [];
        try {
          for (const p of paths) {
            const entry = await new Promise<BenchmarkReport["staticAudit"]["responses"][number]>(
              (resolve, reject) => {
                const req = http.get(
                  `${base}${p}`,
                  { headers: { "Accept-Encoding": "br, gzip" } },
                  (res) => {
                    const chunks: Buffer[] = [];
                    res.on("data", (c: Buffer) => chunks.push(c));
                    res.on("end", () => {
                      const raw = Buffer.concat(chunks);
                      resolve({
                        path: p,
                        status: res.statusCode ?? 0,
                        cacheControl:
                          typeof res.headers["cache-control"] === "string"
                            ? res.headers["cache-control"]
                            : null,
                        etag:
                          typeof res.headers.etag === "string" ? res.headers.etag : null,
                        contentEncoding:
                          typeof res.headers["content-encoding"] === "string"
                            ? res.headers["content-encoding"]
                            : null,
                        bytes: raw.byteLength,
                      });
                    });
                  }
                );
                req.on("error", reject);
              }
            );
            out.push(entry);
          }
        } finally {
          srv.closeIdleConnections?.();
          await new Promise<void>((resolve) => srv.close(() => resolve()));
        }
        return out;
      });
      staticAudit = {
        duplicateCssFontImports: cssFonts.duplicates,
        cssFontImportCount: cssFonts.count,
        responses,
      };
    }
  } finally {
    globalThis.fetch = originalFetch;
    childProcess.spawn = originalSpawn;
    Date.now = originalDateNow;
    for (const dir of tempDirs) {
      rmSafe(dir);
    }
  }

  const report: BenchmarkReport = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    scenarios,
    staticAudit,
    pythonColdImport: measurePythonColdImport(),
  };

  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), JSON.stringify(report, null, 2) + "\n", "utf8");
  }

  if (asJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    return;
  }

  let baselineMap: Map<string, ScenarioResult> | null = null;
  if (comparePath) {
    const baseline = JSON.parse(fs.readFileSync(path.resolve(comparePath), "utf8")) as BenchmarkReport;
    baselineMap = new Map(baseline.scenarios.map((s) => [s.name, s]));
  }

  console.log(`Lyricalli API efficiency benchmark (${report.nodeVersion})`);
  console.log("");
  console.log("Scenario                               Calls  HTTP  Py   Bytes     Delta vs baseline");
  console.log("--------------------------------------------------------------------------------------");
  for (const s of report.scenarios) {
    const base = baselineMap?.get(s.name);
    const delta = base
      ? `${s.totalCalls - base.totalCalls >= 0 ? "+" : ""}${s.totalCalls - base.totalCalls} calls (${base.totalCalls} -> ${s.totalCalls})`
      : "-";
    console.log(
      `${s.name.padEnd(38)} ${String(s.totalCalls).padStart(5)} ${String(s.httpCalls).padStart(5)} ${String(s.ytmusicSpawns).padStart(3)} ${String(s.bytesReceived).padStart(8)}  ${delta}`
    );
    const cats = Object.entries(s.byCategory)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    console.log(`  breakdown: ${cats}`);
    if (s.notes) {
      const noteStr = Object.entries(s.notes)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      console.log(`  notes: ${noteStr}`);
    }
  }

  console.log("");
  console.log(`CSS @import fonts: ${report.staticAudit.cssFontImportCount} total, ${report.staticAudit.duplicateCssFontImports.length} duplicate(s)`);
  for (const dup of report.staticAudit.duplicateCssFontImports) {
    console.log(`  duplicate: ${dup}`);
  }
  console.log("Local HTTP response headers:");
  for (const r of report.staticAudit.responses) {
    console.log(
      `  ${r.path.padEnd(26)} status=${r.status} bytes=${r.bytes} encoding=${r.contentEncoding ?? "none"} etag=${r.etag ?? "none"} cache-control=${r.cacheControl ?? "none"}`
    );
  }
  console.log("");
  if (report.pythonColdImport.error) {
    console.log(`Python ytmusicapi cold import: error (${report.pythonColdImport.error})`);
  } else {
    console.log(
      `Python ytmusicapi cold import (3 runs): [${report.pythonColdImport.runsMs.join(", ")}] ms, median=${report.pythonColdImport.medianMs} ms`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
