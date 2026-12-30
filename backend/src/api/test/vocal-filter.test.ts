import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LrclibRateLimitError,
  searchLrclib,
  type LrclibSearchResult,
} from "../lrclib";
import {
  classifyArtistVocalStatus,
  classifySongVocalStatus,
  createVocalFilter,
  isBlockedGenre,
  isObviousVocalGenre,
  type AlbumCandidate,
  type SongCandidate,
} from "../vocal-filter";

function makeSong(
  id: string,
  title: string,
  artist: string,
  artistId = ""
): SongCandidate {
  return {
    card: {
      id,
      title,
      artist,
      album: "",
      albumId: "",
      thumbnailUrl: "",
      fallbackThumbnailUrl: "",
    },
    artistId,
  };
}

function makeAlbum(
  browseId: string,
  title: string,
  artist: string,
  artistId: string,
  primaryGenreName: string
): AlbumCandidate {
  return {
    card: {
      browseId,
      title,
      type: "Album",
      artist,
      year: "2025",
      thumbnailUrl: `https://is1-ssl.mzstatic.com/image/thumb/${browseId}/544x544bb.jpg`,
      fallbackThumbnailUrl: `https://is1-ssl.mzstatic.com/image/thumb/${browseId}/100x100bb.jpg`,
    },
    artistId,
    primaryGenreName,
  };
}

function makeLrclibRows(
  artistName: string,
  lyricalCount: number,
  instrumentalCount: number
): LrclibSearchResult[] {
  const rows: LrclibSearchResult[] = [];
  for (let i = 0; i < lyricalCount; i++) {
    rows.push({
      trackName: `Lyrical ${i}`,
      artistName,
      instrumental: false,
      hasLyrics: true,
    });
  }
  for (let i = 0; i < instrumentalCount; i++) {
    rows.push({
      trackName: `Instrumental ${i}`,
      artistName,
      instrumental: true,
      hasLyrics: false,
    });
  }
  return rows;
}

function createFakeFetch(
  status: number,
  body: unknown,
  statusText = ""
): {
  fetchImpl: typeof fetch;
  urls: string[];
  methods: string[];
} {
  const urls: string[] = [];
  const methods: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    urls.push(typeof input === "string" ? input : input.toString());
    methods.push(init?.method ?? "GET");
    return new Response(JSON.stringify(body), {
      status,
      statusText,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetchImpl, urls, methods };
}

test("searchLrclib builds query URLs and parses lyrics flags while skipping non-records", async () => {
  const fake = createFakeFetch(200, [
    {
      trackName: "  luther  ",
      artistName: "  Kendrick Lamar  ",
      instrumental: false,
      syncedLyrics: "[00:01.00] hello",
      plainLyrics: "",
    },
    {
      trackName: "Plain Only",
      artistName: "Artist B",
      instrumental: false,
      syncedLyrics: "   ",
      plainLyrics: "some words",
    },
    {
      trackName: "Rain Sounds",
      artistName: "Sleep",
      instrumental: true,
      syncedLyrics: "[00:01.00] stray",
      plainLyrics: null,
    },
    {
      trackName: "Empty Row",
      artistName: "Artist C",
      instrumental: false,
      syncedLyrics: "  ",
      plainLyrics: "\n",
    },
    null,
    "bad-entry",
    42,
  ]);

  const byTrack = await searchLrclib(
    { trackName: "luther (feat. SZA)", artistName: "Kendrick Lamar & SZA" },
    { fetchImpl: fake.fetchImpl }
  );
  const byQuery = await searchLrclib(
    { q: "Vince Guaraldi Trio" },
    { fetchImpl: fake.fetchImpl }
  );

  assert.deepEqual(fake.urls, [
    "https://lrclib.net/api/search?track_name=luther%20(feat.%20SZA)&artist_name=Kendrick%20Lamar%20%26%20SZA",
    "https://lrclib.net/api/search?q=Vince%20Guaraldi%20Trio",
  ]);
  assert.deepEqual(fake.methods, ["GET", "GET"]);
  assert.deepEqual(byTrack, [
    {
      trackName: "luther",
      artistName: "Kendrick Lamar",
      instrumental: false,
      hasLyrics: true,
    },
    {
      trackName: "Plain Only",
      artistName: "Artist B",
      instrumental: false,
      hasLyrics: true,
    },
    {
      trackName: "Rain Sounds",
      artistName: "Sleep",
      instrumental: true,
      hasLyrics: true,
    },
    {
      trackName: "Empty Row",
      artistName: "Artist C",
      instrumental: false,
      hasLyrics: false,
    },
  ]);
  assert.equal(byQuery.length, 4);
});

test("searchLrclib throws LrclibRateLimitError on 429 and Error on other non-OK or non-array responses", async () => {
  const rateLimited = createFakeFetch(429, { error: "slow down" }, "Too Many Requests");
  await assert.rejects(
    searchLrclib({ q: "artist" }, { fetchImpl: rateLimited.fetchImpl }),
    (error: unknown) => error instanceof LrclibRateLimitError
  );

  const serverError = createFakeFetch(503, { error: "down" }, "Service Unavailable");
  await assert.rejects(
    searchLrclib({ q: "artist" }, { fetchImpl: serverError.fetchImpl }),
    /HTTP 503 Service Unavailable/
  );

  const badShape = createFakeFetch(200, { results: [] });
  await assert.rejects(
    searchLrclib({ q: "artist" }, { fetchImpl: badShape.fetchImpl }),
    /non-array/
  );
});

test("genre helpers classify blocked, obvious vocal, and ambiguous genres case-insensitively", () => {
  assert.equal(isBlockedGenre("New Age"), true);
  assert.equal(isBlockedGenre("  instrumental "), true);
  assert.equal(isBlockedGenre("CHILDREN'S MUSIC"), true);

  assert.equal(isObviousVocalGenre("Pop"), true);
  assert.equal(isObviousVocalGenre("  Música Mexicana "), true);
  assert.equal(isObviousVocalGenre("Christmas: Pop"), true);
  assert.equal(isObviousVocalGenre("Hip-Hop/Rap"), true);

  for (const ambiguous of ["Jazz", "Soundtrack", "Holiday", "Christmas: Classic", ""]) {
    assert.equal(isBlockedGenre(ambiguous), false, ambiguous);
    assert.equal(isObviousVocalGenre(ambiguous), false, ambiguous);
  }
});

test("classifySongVocalStatus separates vocal, instrumental, and missing results", () => {
  assert.deepEqual(classifySongVocalStatus([]), { kind: "missing" });
  assert.deepEqual(
    classifySongVocalStatus([
      {
        trackName: "Track",
        artistName: "Artist",
        instrumental: true,
        hasLyrics: true,
      },
      {
        trackName: "Track",
        artistName: "Artist",
        instrumental: false,
        hasLyrics: false,
      },
    ]),
    { kind: "instrumental" }
  );
  assert.deepEqual(
    classifySongVocalStatus([
      {
        trackName: "Track",
        artistName: "Artist",
        instrumental: true,
        hasLyrics: false,
      },
      {
        trackName: "Track",
        artistName: "Artist",
        instrumental: false,
        hasLyrics: true,
      },
    ]),
    { kind: "vocal" }
  );
});

test("classifyArtistVocalStatus isolates exact artist matches and enforces the 0.25 lyrical ratio", () => {
  assert.deepEqual(
    classifyArtistVocalStatus(
      [
        {
          trackName: "Hit",
          artistName: "Other Artist",
          instrumental: false,
          hasLyrics: true,
        },
        {
          trackName: "Collab",
          artistName: "Target Artist & Guest",
          instrumental: false,
          hasLyrics: true,
        },
      ],
      "target artist"
    ),
    { kind: "missing" }
  );

  assert.deepEqual(
    classifyArtistVocalStatus(makeLrclibRows(" Target Artist ", 20, 0), "target artist"),
    { kind: "vocal" }
  );
  assert.deepEqual(
    classifyArtistVocalStatus(makeLrclibRows("Target Artist", 1, 19), "Target Artist"),
    { kind: "instrumental" }
  );
  assert.deepEqual(
    classifyArtistVocalStatus(makeLrclibRows("Target Artist", 3, 17), "Target Artist"),
    { kind: "instrumental" }
  );
  assert.deepEqual(
    classifyArtistVocalStatus(makeLrclibRows("Target Artist", 0, 20), "Target Artist"),
    { kind: "instrumental" }
  );
  assert.deepEqual(
    classifyArtistVocalStatus(makeLrclibRows("Target Artist", 1, 3), "Target Artist"),
    { kind: "vocal" }
  );
});

test("filterBrowseCatalog drops blocked genres, backfills songs, reuses proven artists, and skips obvious vocal genres", async () => {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const filter = createVocalFilter({
    spacingMs: 150,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    search: async (params) => {
      if ("trackName" in params) {
        calls.push(`song:${params.trackName}`);
        if (params.trackName === "Inst Song") {
          return makeLrclibRows(params.artistName, 0, 1);
        }
        if (params.trackName === "Missing Song") {
          return [];
        }
        return makeLrclibRows(params.artistName, 1, 0);
      }
      calls.push(`artist:${params.q}`);
      if (params.q === "Piano Trio") {
        return makeLrclibRows("Piano Trio", 1, 19);
      }
      if (params.q === "Vocal Jazz Singer") {
        return makeLrclibRows("Vocal Jazz Singer", 10, 0);
      }
      return [];
    },
  });

  const result = await filter.filterBrowseCatalog({
    limit: 2,
    songs: [
      makeSong("1", "Inst Song", "Rain", "10"),
      makeSong("2", "Missing Song", "Ghost", "11"),
      makeSong("3", "Vocal Hit", "Chart Star", "20"),
      makeSong("4", "Second Hit", "Pop Star", "21"),
      makeSong("5", "Unreached Song", "Late", "22"),
    ],
    albums: [
      makeAlbum("100", "Deep Sleep", "Calm Vibes", "30", "New Age"),
      makeAlbum("101", "Piano Lullabies", "Soft Keys", "31", "Instrumental"),
      makeAlbum("102", "Kids Mix", "Various Artists", "", "Children's Music"),
      makeAlbum("103", "Holiday Hits", "Various Artists", "", "Holiday"),
      makeAlbum("104", "Snowfall", "Piano Trio", "32", "Jazz"),
      makeAlbum("105", "Proven Album", "Chart Star", "20", "Soundtrack"),
      makeAlbum("106", "Pop Record", "Only Pop", "33", "Pop"),
      makeAlbum("107", "Jazz Standard", "Vocal Jazz Singer", "34", "Jazz"),
    ],
  });

  assert.deepEqual(
    result.songs.map((song) => song.id),
    ["3", "4"]
  );
  assert.deepEqual(
    result.albums.map((album) => album.browseId),
    ["103", "105"]
  );
  assert.deepEqual(
    result.artists.map((artist) => artist.browseId),
    ["20", "33"]
  );
  assert.deepEqual(calls, [
    "song:Inst Song",
    "song:Missing Song",
    "song:Vocal Hit",
    "song:Second Hit",
    "artist:Piano Trio",
  ]);
  assert.deepEqual(sleeps, [150, 150, 150, 150]);
});

test("filterBrowseCatalog respects cached instrumental artist even when a later album has an obvious vocal genre", async () => {
  const calls: string[] = [];
  const filter = createVocalFilter({
    spacingMs: 0,
    search: async (params) => {
      if ("q" in params) {
        calls.push(params.q);
        return makeLrclibRows(params.q, 1, 19);
      }
      return [];
    },
  });

  const first = await filter.filterBrowseCatalog({
    limit: 1,
    songs: [],
    albums: [makeAlbum("200", "Silent OST", "Score Maker", "50", "Soundtrack")],
  });
  const second = await filter.filterBrowseCatalog({
    limit: 1,
    songs: [],
    albums: [
      makeAlbum("201", "Pop Crossover", "Score Maker", "50", "Pop"),
      makeAlbum("202", "Real Pop", "Pop Singer", "51", "Pop"),
    ],
  });

  assert.deepEqual(first.albums, []);
  assert.deepEqual(first.artists, []);
  assert.deepEqual(
    second.albums.map((album) => album.browseId),
    ["202"]
  );
  assert.deepEqual(
    second.artists.map((artist) => artist.browseId),
    ["51"]
  );
  assert.deepEqual(calls, ["Score Maker"]);
});

test("filterBrowseCatalog stops probing on HTTP 429 and fails open on unchecked items", async () => {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const filter = createVocalFilter({
    spacingMs: 150,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    search: async (params) => {
      calls.push("trackName" in params ? `song:${params.trackName}` : `artist:${params.q}`);
      throw new LrclibRateLimitError();
    },
  });

  const result = await filter.filterBrowseCatalog({
    limit: 2,
    songs: [
      makeSong("1", "First Song", "Artist A", "10"),
      makeSong("2", "Second Song", "Artist B", "11"),
    ],
    albums: [
      makeAlbum("100", "Jazz One", "Jazz A", "20", "Jazz"),
      makeAlbum("101", "Jazz Two", "Jazz B", "21", "Jazz"),
    ],
  });

  assert.deepEqual(
    result.songs.map((song) => song.id),
    ["1", "2"]
  );
  assert.deepEqual(
    result.albums.map((album) => album.browseId),
    ["100", "101"]
  );
  assert.deepEqual(
    result.artists.map((artist) => artist.browseId),
    ["20", "21"]
  );
  assert.deepEqual(calls, ["song:First Song"]);
  assert.deepEqual(sleeps, []);
});

test("filterBrowseCatalog caches vocal and instrumental for verdictTtlMs, missing for missingTtlMs, and never caches error", async () => {
  let clock = 1_000;
  const calls: string[] = [];
  let failErrorSong = true;

  const filter = createVocalFilter({
    now: () => clock,
    verdictTtlMs: 1_000,
    missingTtlMs: 200,
    spacingMs: 0,
    search: async (params) => {
      if (!("trackName" in params)) return [];
      calls.push(params.trackName);
      if (params.trackName === "Vocal Song") {
        return makeLrclibRows(params.artistName, 1, 0);
      }
      if (params.trackName === "Instrumental Song") {
        return makeLrclibRows(params.artistName, 0, 1);
      }
      if (params.trackName === "Missing Song") {
        return [];
      }
      if (params.trackName === "Error Song" && failErrorSong) {
        throw new Error("temporary network failure");
      }
      return makeLrclibRows(params.artistName, 1, 0);
    },
  });

  const songs = [
    makeSong("1", "Vocal Song", "Artist A"),
    makeSong("2", "Instrumental Song", "Artist B"),
    makeSong("3", "Missing Song", "Artist C"),
    makeSong("4", "Error Song", "Artist D"),
  ];

  const run1 = await filter.filterBrowseCatalog({ songs, albums: [], limit: 4 });
  assert.deepEqual(
    run1.songs.map((song) => song.id),
    ["1", "4"]
  );
  assert.deepEqual(calls, [
    "Vocal Song",
    "Instrumental Song",
    "Missing Song",
    "Error Song",
  ]);

  calls.length = 0;
  clock = 1_100;
  failErrorSong = false;
  const run2 = await filter.filterBrowseCatalog({ songs, albums: [], limit: 4 });
  assert.deepEqual(
    run2.songs.map((song) => song.id),
    ["1", "4"]
  );
  assert.deepEqual(calls, ["Error Song"]);

  calls.length = 0;
  clock = 1_250;
  await filter.filterBrowseCatalog({ songs, albums: [], limit: 4 });
  assert.deepEqual(calls, ["Missing Song"]);

  calls.length = 0;
  clock = 2_000;
  await filter.filterBrowseCatalog({ songs, albums: [], limit: 4 });
  assert.deepEqual(calls, [
    "Vocal Song",
    "Instrumental Song",
    "Missing Song",
  ]);
});

test("filterBrowseCatalog runs concurrent waves without exceeding remaining limit and overlaps genre lookup", async () => {
  let active = 0;
  let maxActive = 0;
  let genreStartedBeforeSongFinished = false;
  let firstSongFinished = false;
  const calls: string[] = [];

  const filter = createVocalFilter({
    concurrency: 3,
    spacingMs: 0,
    search: async (params) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const label =
        "trackName" in params ? `song:${params.trackName}` : `artist:${params.q}`;
      calls.push(label);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      if (label.startsWith("song:")) {
        firstSongFinished = true;
      }
      if ("trackName" in params) {
        return makeLrclibRows(params.artistName, 1, 0);
      }
      return makeLrclibRows(params.q, 5, 0);
    },
  });

  const result = await filter.filterBrowseCatalog({
    limit: 4,
    songs: [
      makeSong("1", "S1", "A1", "10"),
      makeSong("2", "S2", "A2", "11"),
      makeSong("3", "S3", "A3", "12"),
      makeSong("4", "S4", "A4", "13"),
      makeSong("5", "S5", "A5", "14"),
    ],
    albums: [
      makeAlbum("201", "Al1", "Jazz1", "20", ""),
      makeAlbum("202", "Al2", "Jazz1", "20", ""),
      makeAlbum("203", "Al3", "Jazz2", "21", ""),
      makeAlbum("204", "Al4", "Jazz3", "22", ""),
      makeAlbum("205", "Al5", "Jazz4", "23", ""),
    ],
    resolveAlbumGenres: async () => {
      genreStartedBeforeSongFinished = !firstSongFinished;
      return new Map([
        ["201", "Jazz"],
        ["202", "Jazz"],
        ["203", "Jazz"],
        ["204", "Pop"],
        ["205", "Jazz"],
      ]);
    },
  });

  assert.equal(genreStartedBeforeSongFinished, true);
  assert.equal(maxActive, 3);
  assert.deepEqual(
    result.songs.map((s) => s.id),
    ["1", "2", "3", "4"]
  );
  assert.deepEqual(
    result.albums.map((a) => a.browseId),
    ["201", "202", "203", "204"]
  );
  assert.deepEqual(
    result.artists.map((a) => a.browseId),
    ["20", "21", "22", "23"]
  );
  assert.deepEqual(calls.slice(0, 4), [
    "song:S1",
    "song:S2",
    "song:S3",
    "song:S4",
  ]);
  assert.deepEqual(calls.slice(4), [
    "artist:Jazz1",
    "artist:Jazz2",
    "artist:Jazz4",
  ]);
});

test("filterBrowseCatalog reports only guaranteed in-shelf artists before LRCLIB completes", async () => {
  let guaranteed: string[] = [];
  let songStarted = false;

  const filter = createVocalFilter({
    concurrency: 2,
    spacingMs: 0,
    search: async (params) => {
      if ("trackName" in params) {
        songStarted = true;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return makeLrclibRows(params.artistName, 1, 0);
      }
      return makeLrclibRows(params.q, 5, 0);
    },
  });

  const result = await filter.filterBrowseCatalog({
    limit: 2,
    songs: [makeSong("1", "S1", "A1", "10")],
    albums: [
      makeAlbum("100", "Sleep", "Calm", "30", "New Age"),
      makeAlbum("101", "Maybe Jazz", "Jazz Band", "31", "Jazz"),
      makeAlbum("102", "Pop Hit", "Pop Star", "32", "Pop"),
      makeAlbum("103", "Third Pop", "Late Pop", "33", "Pop"),
    ],
    resolveAlbumGenres: async () =>
      new Map([
        ["100", "New Age"],
        ["101", "Jazz"],
        ["102", "Pop"],
        ["103", "Pop"],
      ]),
    onGuaranteedArtists: (ids) => {
      guaranteed = [...ids];
    },
  });

  assert.equal(songStarted, true);
  assert.deepEqual(guaranteed, ["32"]);
  assert.deepEqual(
    result.artists.map((a) => a.browseId),
    ["31", "32"]
  );
});

test("filterBrowseCatalog uses probeSongFast before search, falls back on unknown, and trips 429 breaker", async () => {
  const fastCalls: string[] = [];
  const searchCalls: string[] = [];

  const filter = createVocalFilter({
    concurrency: 1,
    spacingMs: 0,
    probeSongFast: async ({ trackName }) => {
      fastCalls.push(trackName);
      if (trackName === "Fast Hit") return "vocal";
      if (trackName === "Rate Limited") throw new LrclibRateLimitError();
      return "unknown";
    },
    search: async (params) => {
      if ("trackName" in params) {
        searchCalls.push(params.trackName);
        if (params.trackName === "Fallback Inst") {
          return makeLrclibRows(params.artistName, 0, 1);
        }
        return makeLrclibRows(params.artistName, 1, 0);
      }
      return [];
    },
  });

  const result = await filter.filterBrowseCatalog({
    limit: 3,
    songs: [
      makeSong("1", "Fast Hit", "A1", "10"),
      makeSong("2", "Fallback Inst", "A2", "11"),
      makeSong("3", "Rate Limited", "A3", "12"),
      makeSong("4", "Skipped After 429", "A4", "13"),
    ],
    albums: [],
  });

  assert.deepEqual(
    result.songs.map((s) => s.id),
    ["1", "3", "4"]
  );
  assert.deepEqual(fastCalls, ["Fast Hit", "Fallback Inst", "Rate Limited"]);
  assert.deepEqual(searchCalls, ["Fallback Inst"]);
});

test("filterBrowseCatalog drains in-flight songs on mid-wave 429 without truncating keptSongs", async () => {
  const filter = createVocalFilter({
    concurrency: 2,
    spacingMs: 0,
    search: async (params) => {
      if ("trackName" in params) {
        if (params.trackName === "Slow Vocal") {
          await new Promise((resolve) => setTimeout(resolve, 25));
          return makeLrclibRows(params.artistName, 1, 0);
        }
        if (params.trackName === "Fast 429") {
          throw new LrclibRateLimitError();
        }
        return makeLrclibRows(params.artistName, 1, 0);
      }
      return [];
    },
  });

  const result = await filter.filterBrowseCatalog({
    limit: 3,
    songs: [
      makeSong("1", "Slow Vocal", "A1", "10"),
      makeSong("2", "Fast 429", "A2", "11"),
      makeSong("3", "After 429", "A3", "12"),
    ],
    albums: [],
  });

  assert.deepEqual(
    result.songs.map((s) => s.id),
    ["1", "2", "3"]
  );
});
