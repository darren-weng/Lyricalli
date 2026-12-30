import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  applyArtistPortraits,
  fetchAlbumPrimaryGenres,
  isValidAppleId,
  parseAppleBrowsePayloads,
  upgradeThumbnailUrl,
} from "../search";
import { runYtMusicScript } from "../ytmusic-runner";

test("isValidAppleId accepts numeric strings and rejects malformed IDs", () => {
  assert.equal(isValidAppleId("1798556426"), true);
  assert.equal(isValidAppleId("0"), true);
  assert.equal(isValidAppleId("MPREb_123"), false);
  assert.equal(isValidAppleId("UCArtist123"), false);
  assert.equal(isValidAppleId("123/456"), false);
  assert.equal(isValidAppleId("123\n"), false);
  assert.equal(isValidAppleId(""), false);
});

test("upgradeThumbnailUrl rewrites Apple mzstatic artwork sizes for jpg and png", () => {
  assert.equal(
    upgradeThumbnailUrl(
      "https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/aa/bb/cc/100x100bb.jpg"
    ),
    "https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/aa/bb/cc/544x544bb.jpg"
  );
  assert.equal(
    upgradeThumbnailUrl(
      "https://is5-ssl.mzstatic.com/image/thumb/Music/v4/dd/ee/100x99bb.jpg"
    ),
    "https://is5-ssl.mzstatic.com/image/thumb/Music/v4/dd/ee/544x544bb.jpg"
  );
  assert.equal(
    upgradeThumbnailUrl(
      "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/11/22/200x200bb.png"
    ),
    "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/11/22/544x544bb.png"
  );
});

test("upgradeThumbnailUrl leaves unsupported hosts, non-matching paths, and invalid URLs unchanged", () => {
  const ytImg = "https://i.ytimg.com/vi/abc123/hqdefault.jpg";
  assert.equal(upgradeThumbnailUrl(ytImg), ytImg);

  const googleThumb =
    "https://yt3.googleusercontent.com/abc123=w120-h120-l90-rj";
  assert.equal(upgradeThumbnailUrl(googleThumb), googleThumb);

  const nonMatchingPath =
    "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/bb/source.jpg";
  assert.equal(upgradeThumbnailUrl(nonMatchingPath), nonMatchingPath);

  assert.equal(upgradeThumbnailUrl("not a url"), "not a url");
  assert.equal(upgradeThumbnailUrl("   "), "");
});

test("parseAppleBrowsePayloads parses songs, albums, and derives unique artists from full albums feed", () => {
  const songsRaw = {
    feed: {
      results: [
        {
          id: "1781270323",
          name: "luther",
          artistName: "Kendrick Lamar & SZA",
          url: "https://music.apple.com/us/album/luther/1781270319?i=1781270323",
          artworkUrl100:
            "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/11/100x100bb.jpg",
        },
        {
          id: "1781270999",
          name: "Second Song",
          artistName: "Artist Two",
          url: "https://music.apple.com/us/song/no-album",
          artworkUrl100: "",
        },
        {
          id: "1781271000",
          name: "Over Limit Song",
          artistName: "Artist Three",
          artworkUrl100: "",
        },
      ],
    },
  };

  const albumsRaw = {
    feed: {
      results: [
        {
          id: "1001",
          name: "Various Hits",
          artistName: "Various Artists",
          releaseDate: "2025-01-10",
          artworkUrl100:
            "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/va/100x100bb.jpg",
        },
        {
          id: "1002",
          name: "Top Album",
          artistName: "Laufey",
          artistId: "1524801260",
          releaseDate: "2025-08-22",
          artworkUrl100:
            "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l1/100x100bb.jpg",
        },
        {
          id: "1003",
          name: "Older Album",
          artistName: "Laufey",
          artistId: "1524801260",
          releaseDate: "2023-09-08",
          artworkUrl100:
            "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l2/100x100bb.jpg",
        },
        {
          id: "1004",
          name: "Beyond Slice Album",
          artistName: "Clairo",
          artistId: "1306944019",
          releaseDate: "2024-07-12",
          artworkUrl100:
            "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/c1/100x99bb.png",
        },
      ],
    },
  };

  assert.deepEqual(parseAppleBrowsePayloads(songsRaw, albumsRaw, 2), {
    songs: [
      {
        id: "1781270323",
        title: "luther",
        artist: "Kendrick Lamar & SZA",
        album: "",
        albumId: "1781270319",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/11/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/11/100x100bb.jpg",
      },
      {
        id: "1781270999",
        title: "Second Song",
        artist: "Artist Two",
        album: "",
        albumId: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
    albums: [
      {
        browseId: "1001",
        title: "Various Hits",
        type: "Album",
        artist: "Various Artists",
        year: "2025",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/va/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/va/100x100bb.jpg",
      },
      {
        browseId: "1002",
        title: "Top Album",
        type: "Album",
        artist: "Laufey",
        year: "2025",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l1/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l1/100x100bb.jpg",
      },
    ],
    artists: [
      {
        browseId: "1524801260",
        name: "Laufey",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l1/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l1/100x100bb.jpg",
      },
      {
        browseId: "1306944019",
        name: "Clairo",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/c1/544x544bb.png",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/c1/100x99bb.png",
      },
    ],
  });
});

test("parseAppleBrowsePayloads drops malformed entries and defaults missing optional fields", () => {
  const songsRaw = {
    feed: {
      results: [
        { id: "not-numeric", name: "Bad ID" },
        { id: 12345, name: "Number ID" },
        { id: "2001", name: " " },
        { id: "2002", name: "Good Song" },
        { id: "2003", name: "Bad Artist", artistName: 42 },
        null,
      ],
    },
  };

  const albumsRaw = {
    feed: {
      results: [
        { id: "abc", name: "Bad Album ID", artistId: "300" },
        { id: "3001", name: "No Artist Or Date" },
        { id: "3002", name: "Bad ArtistId", artistName: "Ghost", artistId: "nope" },
        { id: "3003", name: "Valid Without Artist Name", artistId: "900" },
        { id: "3004", name: "Valid Artist", artistName: "Real Artist", artistId: "901" },
      ],
    },
  };

  assert.deepEqual(parseAppleBrowsePayloads(songsRaw, albumsRaw, 10), {
    songs: [
      {
        id: "2002",
        title: "Good Song",
        artist: "",
        album: "",
        albumId: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
    albums: [
      {
        browseId: "3001",
        title: "No Artist Or Date",
        type: "Album",
        artist: "",
        year: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
      {
        browseId: "3002",
        title: "Bad ArtistId",
        type: "Album",
        artist: "Ghost",
        year: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
      {
        browseId: "3003",
        title: "Valid Without Artist Name",
        type: "Album",
        artist: "",
        year: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
      {
        browseId: "3004",
        title: "Valid Artist",
        type: "Album",
        artist: "Real Artist",
        year: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
    artists: [
      {
        browseId: "901",
        name: "Real Artist",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
  });
});

test("parseAppleBrowsePayloads throws on invalid songs or albums payloads", () => {
  const valid = { feed: { results: [] } };
  assert.throws(
    () => parseAppleBrowsePayloads(null, valid, 5),
    /unexpected browse payload/
  );
  assert.throws(
    () => parseAppleBrowsePayloads({ feed: {} }, valid, 5),
    /unexpected browse payload/
  );
  assert.throws(
    () => parseAppleBrowsePayloads(valid, { feed: { results: "bad" } }, 5),
    /unexpected browse payload/
  );
  assert.throws(
    () => parseAppleBrowsePayloads(valid, [], 5),
    /unexpected browse payload/
  );
});

test("runYtMusicScript rejects on non-zero exit and timeout and preserves UTF-8 stdout", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lyricalli-runner-"));
  const failScript = path.join(tempDir, "fail.py");
  const slowScript = path.join(tempDir, "slow.py");
  const utf8Script = path.join(tempDir, "utf8.py");

  fs.writeFileSync(
    failScript,
    "import sys\nprint('boom', file=sys.stderr)\nsys.exit(3)\n",
    "utf8"
  );
  fs.writeFileSync(slowScript, "import time\ntime.sleep(5)\n", "utf8");
  fs.writeFileSync(
    utf8Script,
    "import sys\nprint(sys.argv[1])\n",
    "utf8"
  );

  try {
    await assert.rejects(
      runYtMusicScript([], { scriptPath: failScript, timeoutMs: 5_000 }),
      /Python process exited with code 3: boom/
    );
    await assert.rejects(
      runYtMusicScript([], { scriptPath: slowScript, timeoutMs: 150 }),
      /timed out after 150ms/
    );
    const output = await runYtMusicScript(["宇多田ヒカル"], {
      scriptPath: utf8Script,
      timeoutMs: 5_000,
    });
    assert.equal(output.trim(), "宇多田ヒカル");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("fetchAlbumPrimaryGenres returns an empty map without fetching for empty or invalid IDs", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };

  assert.deepEqual(await fetchAlbumPrimaryGenres([], { fetchImpl }), new Map());
  assert.deepEqual(
    await fetchAlbumPrimaryGenres(["bad-id", ""], { fetchImpl }),
    new Map()
  );
  assert.equal(called, false);
});

test("fetchAlbumPrimaryGenres deduplicates IDs and maps numeric and string collectionIds", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    urls.push(typeof input === "string" ? input : input.toString());
    return new Response(
      JSON.stringify({
        results: [
          { collectionId: 1001, primaryGenreName: " Pop " },
          { collectionId: "1002", primaryGenreName: "Jazz" },
          { collectionId: -5, primaryGenreName: "Ignored" },
          { collectionId: "1003", primaryGenreName: "   " },
          { collectionId: "not-a-number", primaryGenreName: "Rock" },
          null,
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const genres = await fetchAlbumPrimaryGenres(
    ["1001", " 1002 ", "1001", "invalid"],
    { fetchImpl }
  );

  assert.deepEqual(urls, [
    "https://itunes.apple.com/lookup?id=1001,1002&country=us",
  ]);
  assert.deepEqual(
    genres,
    new Map([
      ["1001", "Pop"],
      ["1002", "Jazz"],
    ])
  );
});

test("fetchAlbumPrimaryGenres fails open on non-OK HTTP responses and malformed payloads", async () => {
  const nonOkFetch: typeof fetch = async () =>
    new Response("unavailable", { status: 502 });
  assert.deepEqual(
    await fetchAlbumPrimaryGenres(["1001"], { fetchImpl: nonOkFetch }),
    new Map()
  );

  const badJsonFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ unexpected: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  assert.deepEqual(
    await fetchAlbumPrimaryGenres(["1001"], { fetchImpl: badJsonFetch }),
    new Map()
  );
});

test("applyArtistPortraits replaces artwork for matched artists and preserves album covers otherwise", () => {
  const artists = [
    {
      browseId: "1524801260",
      name: "Laufey",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l1/544x544bb.jpg",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/l1/100x100bb.jpg",
    },
    {
      browseId: "1306944019",
      name: "Clairo",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/c1/544x544bb.png",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/c1/100x99bb.png",
    },
  ];
  const portraits = new Map([
    [
      "1524801260",
      {
        kind: "photo" as const,
        url: "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p1/544x544cc.jpg",
        fallbackUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p1/486x486bb.png",
      },
    ],
  ]);

  assert.deepEqual(applyArtistPortraits(artists, portraits), [
    {
      browseId: "1524801260",
      name: "Laufey",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p1/544x544cc.jpg",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p1/486x486bb.png",
    },
    {
      browseId: "1306944019",
      name: "Clairo",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/c1/544x544bb.png",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/c1/100x99bb.png",
    },
  ]);
});
