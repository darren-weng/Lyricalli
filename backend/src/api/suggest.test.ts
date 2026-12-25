import assert from "node:assert/strict";
import { test } from "node:test";
import type { ArtistPhotoPortrait } from "./artist-portrait";
import {
  createSuggester,
  normalizeSuggestQuery,
  type SuggestResponse,
} from "./suggest";
import { createTtlCache } from "./ttl-cache";

function createTestDeps(
  fetchImpl: typeof fetch,
  options?: { now?: () => number }
) {
  const now = options?.now ?? Date.now;
  const cache = createTtlCache<SuggestResponse>({
    defaultTtlMs: 60_000,
    maxEntries: 50,
    filePath: null,
    now,
  });
  const portraitCache = createTtlCache<ArtistPhotoPortrait>({
    defaultTtlMs: 60_000,
    maxEntries: 50,
    filePath: null,
    now,
  });
  const getSuggestions = createSuggester({
    fetchImpl,
    cache,
    portraitCache,
    now,
  });
  return { getSuggestions, cache, portraitCache };
}

function jsonResponse(payload: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string"
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
}

test("normalizeSuggestQuery trims, collapses whitespace, and caps length at 80 chars", () => {
  assert.equal(normalizeSuggestQuery("   taylor   \t swift  "), "taylor swift");
  const overlong = `a ${"b".repeat(77)} cdef`;
  assert.equal(normalizeSuggestQuery(overlong).length, 79);
  assert.equal(normalizeSuggestQuery("x".repeat(95)).length, 80);
});

test("short queries return empty without calling upstream", async () => {
  let calls = 0;
  const { getSuggestions } = createTestDeps(async () => {
    calls += 1;
    return jsonResponse({ results: [] });
  });

  assert.deepEqual(await getSuggestions(""), {
    query: "",
    artists: [],
    albums: [],
    songs: [],
    degraded: false,
  });
  assert.deepEqual(await getSuggestions("  a  "), {
    query: "a",
    artists: [],
    albums: [],
    songs: [],
    degraded: false,
  });
  assert.equal(calls, 0);
});

test("issues 3 entity requests and drops malformed records", async () => {
  const seenEntities: string[] = [];
  const { getSuggestions } = createTestDeps(async (input) => {
    const parsed = new URL(urlOf(input));
    const entity = parsed.searchParams.get("entity") ?? "";
    const limit = parsed.searchParams.get("limit") ?? "";
    seenEntities.push(`${entity}:${limit}`);

    if (entity === "musicArtist") {
      return jsonResponse({
        results: [
          null,
          { wrapperType: "track", artistId: 1, artistName: "Wrong Wrapper" },
          { wrapperType: "artist", artistId: "not-a-number", artistName: "Bad Id" },
          { wrapperType: "artist", artistId: 100, artistName: "   " },
          { wrapperType: "artist", artistId: 101, artistName: "Laufey" },
        ],
      });
    }
    if (entity === "album") {
      return jsonResponse({
        results: [
          {
            wrapperType: "collection",
            collectionType: "Single",
            collectionId: 200,
            collectionName: "Not Album",
          },
          {
            wrapperType: "collection",
            collectionType: "Album",
            collectionId: 201,
            collectionName: "Bewitched",
            artistName: 12345,
          },
          {
            wrapperType: "collection",
            collectionType: "Album",
            collectionId: 202,
            collectionName: "Bewitched",
            artistId: 101,
            artistName: "Laufey",
            releaseDate: "2023-09-08T07:00:00Z",
            artworkUrl100:
              "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/100x100bb.jpg",
          },
        ],
      });
    }
    return jsonResponse({
      results: [
        {
          wrapperType: "track",
          kind: "music-video",
          trackId: 300,
          trackName: "Video Only",
        },
        {
          wrapperType: "track",
          kind: "song",
          isStreamable: false,
          trackId: 301,
          trackName: "Blocked Track",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 302,
          trackName: "From The Start",
          artistId: 101,
          artistName: "Laufey",
          collectionName: "Bewitched",
          collectionId: 202,
          artworkUrl100:
            "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/bb/100x100bb.jpg",
        },
      ],
    });
  });

  const result = await getSuggestions("  Laufey  ");
  assert.deepEqual(seenEntities.sort(), [
    "album:8",
    "musicArtist:6",
    "song:10",
  ]);
  assert.deepEqual(result, {
    query: "Laufey",
    artists: [
      {
        kind: "artist",
        browseId: "101",
        name: "Laufey",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
    albums: [
      {
        kind: "album",
        browseId: "202",
        title: "Bewitched",
        artist: "Laufey",
        year: "2023",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/100x100bb.jpg",
      },
    ],
    songs: [
      {
        kind: "song",
        id: "302",
        title: "From The Start",
        artist: "Laufey",
        album: "Bewitched",
        albumId: "202",
        songName: "From The Start Laufey",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/bb/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/bb/100x100bb.jpg",
      },
    ],
    degraded: false,
  });
});

test("dedupes artists by id and exact name, filters uncorroborated artists, keeps Apple popularity order, and re-hydrates portraits", async () => {
  const { getSuggestions, portraitCache } = createTestDeps(async (input) => {
    const entity = new URL(urlOf(input)).searchParams.get("entity");
    if (entity === "album") {
      return jsonResponse({
        results: [
          {
            wrapperType: "collection",
            collectionType: "Album",
            collectionId: 900,
            collectionName: "DAMN.",
            artistId: 2,
            artistName: "Kendrick Lamar",
          },
        ],
      });
    }
    if (entity === "song") {
      return jsonResponse({
        results: [
          {
            wrapperType: "track",
            kind: "song",
            trackId: 901,
            trackName: "Track A",
            artistId: 3,
            artistName: "Kendrick",
          },
          {
            wrapperType: "track",
            kind: "song",
            trackId: 902,
            trackName: "Track B",
            artistId: 5,
            artistName: "Kendrick Scott",
          },
          {
            wrapperType: "track",
            kind: "song",
            trackId: 903,
            trackName: "Blocked Track",
            isStreamable: false,
            artistId: 6,
            artistName: "Kendrick Ghost",
          },
        ],
      });
    }
    return jsonResponse({
      results: [
        { wrapperType: "artist", artistId: 1, artistName: "DJ Kendrick" },
        { wrapperType: "artist", artistId: 2, artistName: "Kendrick Lamar" },
        { wrapperType: "artist", artistId: 3, artistName: "Kendrick" },
        { wrapperType: "artist", artistId: 4, artistName: "kendrick" },
        { wrapperType: "artist", artistId: 3, artistName: "Kendrick Duplicate" },
        { wrapperType: "artist", artistId: 5, artistName: "Kendrick Scott" },
        { wrapperType: "artist", artistId: 6, artistName: "Kendrick Ghost" },
        { wrapperType: "artist", artistId: 99, artistName: "Kendrick Squatter" },
      ],
    });
  });

  const first = await getSuggestions("Kendrick");
  assert.deepEqual(
    first.artists.map((a) => ({ browseId: a.browseId, name: a.name, url: a.thumbnailUrl })),
    [
      { browseId: "2", name: "Kendrick Lamar", url: "" },
      { browseId: "3", name: "Kendrick", url: "" },
      { browseId: "5", name: "Kendrick Scott", url: "" },
    ]
  );

  portraitCache.set("2", {
    kind: "photo",
    url: "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p/544x544cc.jpg",
    fallbackUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p/544x544bb.jpg",
  });

  const second = await getSuggestions("kendrick");
  assert.equal(second.query, "kendrick");
  assert.equal(
    second.artists[0]?.thumbnailUrl,
    "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p/544x544cc.jpg"
  );
  assert.equal(
    second.artists[0]?.fallbackThumbnailUrl,
    "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p/544x544bb.jpg"
  );
});

test("filters single/EP/instrumental albums, dedupes editions, and demotes cover albums", async () => {
  const { getSuggestions } = createTestDeps(async (input) => {
    const entity = new URL(urlOf(input)).searchParams.get("entity");
    if (entity !== "album") return jsonResponse({ results: [] });
    return jsonResponse({
      results: [
        {
          wrapperType: "collection",
          collectionType: "Album",
          collectionId: 10,
          collectionName: "Midnights - Single",
          artistName: "Taylor Swift",
          trackCount: 1,
        },
        {
          wrapperType: "collection",
          collectionType: "Album",
          collectionId: 11,
          collectionName: "Midnights EP",
          artistName: "Taylor Swift",
          trackCount: 5,
        },
        {
          wrapperType: "collection",
          collectionType: "Album",
          collectionId: 12,
          collectionName: "Midnights (Instrumental)",
          artistName: "Taylor Swift",
          trackCount: 13,
        },
        {
          wrapperType: "collection",
          collectionType: "Album",
          collectionId: 13,
          collectionName: "Midnights (Piano Instrumental Cover)",
          artistName: "Piano Players",
          trackCount: 13,
        },
        {
          wrapperType: "collection",
          collectionType: "Album",
          collectionId: 14,
          collectionName: "Midnights",
          artistName: "Taylor Swift",
          collectionExplicitness: "cleaned",
          trackCount: 13,
          releaseDate: "2022-10-21T07:00:00Z",
        },
        {
          wrapperType: "collection",
          collectionType: "Album",
          collectionId: 15,
          collectionName: "Midnights (3am Edition)",
          artistName: "Taylor Swift",
          collectionExplicitness: "explicit",
          trackCount: 20,
          releaseDate: "2022-10-21T07:00:00Z",
        },
      ],
    });
  });

  const result = await getSuggestions("Midnights");
  assert.deepEqual(
    result.albums.map((a) => ({ browseId: a.browseId, title: a.title })),
    [
      { browseId: "15", title: "Midnights (3am Edition)" },
      { browseId: "13", title: "Midnights (Piano Instrumental Cover)" },
    ]
  );
});

test("dedupes songs preferring non-single and explicit, and demotes remixes and KIDZ BOP", async () => {
  const { getSuggestions } = createTestDeps(async (input) => {
    const entity = new URL(urlOf(input)).searchParams.get("entity");
    if (entity !== "song") return jsonResponse({ results: [] });
    return jsonResponse({
      results: [
        {
          wrapperType: "track",
          kind: "song",
          trackId: 1,
          trackName: "Blinding Lights",
          artistName: "KIDZ BOP Kids",
          collectionName: "KIDZ BOP 2021",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 2,
          trackName: "Blinding Lights (Remix)",
          artistName: "The Weeknd",
          collectionName: "After Hours (Deluxe)",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 3,
          trackName: "Blinding Lights",
          artistName: "The Weeknd",
          collectionName: "Blinding Lights - Single",
          trackExplicitness: "explicit",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 4,
          trackName: "Blinding Lights",
          artistName: "The Weeknd",
          collectionName: "After Hours",
          trackExplicitness: "notExplicit",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 5,
          trackName: "Blinding Lights",
          artistName: "The Weeknd",
          collectionName: "After Hours",
          trackExplicitness: "explicit",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 6,
          trackName: "Blinding Lights (Country Version)",
          artistName: "Cover Band",
          collectionName: "Country Covers",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 7,
          trackName: "Long Live",
          artistName: "Taylor Swift",
          collectionName: "Speak Now",
        },
        {
          wrapperType: "track",
          kind: "song",
          trackId: 8,
          trackName: "Blinding Lights (Live at Stadium)",
          artistName: "The Weeknd",
          collectionName: "Live Sessions",
        },
      ],
    });
  });

  const result = await getSuggestions("Blinding Lights");
  assert.deepEqual(
    result.songs.map((s) => ({
      id: s.id,
      title: s.title,
      artist: s.artist,
      album: s.album,
    })),
    [
      {
        id: "5",
        title: "Blinding Lights",
        artist: "The Weeknd",
        album: "After Hours",
      },
      {
        id: "7",
        title: "Long Live",
        artist: "Taylor Swift",
        album: "Speak Now",
      },
      {
        id: "1",
        title: "Blinding Lights",
        artist: "KIDZ BOP Kids",
        album: "KIDZ BOP 2021",
      },
      {
        id: "2",
        title: "Blinding Lights (Remix)",
        artist: "The Weeknd",
        album: "After Hours (Deluxe)",
      },
      {
        id: "6",
        title: "Blinding Lights (Country Version)",
        artist: "Cover Band",
        album: "Country Covers",
      },
    ]
  );
});

test("caches completed queries and coalesces concurrent in-flight requests", async () => {
  let calls = 0;
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const { getSuggestions } = createTestDeps(async (input) => {
    calls += 1;
    await gate;
    const entity = new URL(urlOf(input)).searchParams.get("entity");
    if (entity === "musicArtist") {
      return jsonResponse({
        results: [{ wrapperType: "artist", artistId: 7, artistName: "Sade" }],
      });
    }
    if (entity === "song") {
      return jsonResponse({
        results: [
          {
            wrapperType: "track",
            kind: "song",
            trackId: 70,
            trackName: "Smooth Operator",
            artistId: 7,
            artistName: "Sade",
          },
        ],
      });
    }
    return jsonResponse({ results: [] });
  });

  const pending = Promise.all([
    getSuggestions("Sade"),
    getSuggestions("  sade  "),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 3);
  if (release === null) throw new Error("Expected release handle");
  const finish: () => void = release;
  finish();

  const [upper, lower] = await pending;
  assert.equal(upper.query, "Sade");
  assert.equal(lower.query, "sade");
  assert.equal(upper.artists[0]?.browseId, "7");
  assert.equal(lower.artists[0]?.browseId, "7");

  const cached = await getSuggestions("SADE");
  assert.equal(cached.query, "SADE");
  assert.equal(calls, 3);
});

test("partial failure keeps surviving buckets, marks degraded, and skips caching", async () => {
  let calls = 0;
  let failAlbums = true;

  const { getSuggestions } = createTestDeps(async (input) => {
    calls += 1;
    const entity = new URL(urlOf(input)).searchParams.get("entity");
    if (entity === "album" && failAlbums) {
      throw new Error("network timeout");
    }
    if (entity === "musicArtist") {
      return jsonResponse({
        results: [{ wrapperType: "artist", artistId: 9, artistName: "Daft Punk" }],
      });
    }
    if (entity === "album") {
      return jsonResponse({
        results: [
          {
            wrapperType: "collection",
            collectionType: "Album",
            collectionId: 90,
            collectionName: "Discovery",
            artistName: "Daft Punk",
          },
        ],
      });
    }
    return jsonResponse({ results: [] });
  });

  const degraded = await getSuggestions("Daft Punk");
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.artists.length, 1);
  assert.equal(degraded.albums.length, 0);
  assert.equal(calls, 3);

  failAlbums = false;
  const recovered = await getSuggestions("Daft Punk");
  assert.equal(recovered.degraded, false);
  assert.equal(recovered.albums[0]?.title, "Discovery");
  assert.equal(calls, 6);
});

test("HTTP 429 triggers Retry-After cooldown until expiry", async () => {
  let currentTime = 1_000;
  let calls = 0;

  const { getSuggestions } = createTestDeps(
    async () => {
      calls += 1;
      return new Response("rate limited", {
        status: 429,
        headers: { "Retry-After": "12" },
      });
    },
    { now: () => currentTime }
  );

  const limited = await getSuggestions("Adele");
  assert.deepEqual(limited, {
    query: "Adele",
    artists: [],
    albums: [],
    songs: [],
    degraded: true,
  });
  assert.equal(calls, 3);

  currentTime = 12_999;
  const duringCooldown = await getSuggestions("Drake");
  assert.equal(duringCooldown.degraded, true);
  assert.equal(calls, 3);

  currentTime = 13_000;
  await getSuggestions("Drake");
  assert.equal(calls, 6);
});
