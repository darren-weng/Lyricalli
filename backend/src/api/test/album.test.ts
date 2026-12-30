import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getAlbum,
  isValidAlbumBrowseId,
  parseAlbumDetail,
} from "../album";
import { runYtMusicScript } from "../ytmusic-runner";

test("isValidAlbumBrowseId accepts numeric Apple IDs and rejects malformed values", () => {
  assert.equal(isValidAlbumBrowseId("1650319526"), true);
  assert.equal(isValidAlbumBrowseId("0"), true);
  assert.equal(isValidAlbumBrowseId("MPREb_abc123-XYZ_9"), false);
  assert.equal(isValidAlbumBrowseId("UCArtist123"), false);
  assert.equal(isValidAlbumBrowseId("1650319/../../etc"), false);
  assert.equal(isValidAlbumBrowseId("1650319\n"), false);
  assert.equal(isValidAlbumBrowseId(""), false);
});

test("parseAlbumDetail parses iTunes lookup fixture, sorts multi-disc tracks, and upgrades cover art", () => {
  const raw = {
    resultCount: 5,
    results: [
      {
        wrapperType: "collection",
        collectionId: 1650319526,
        collectionName: "A Matter of Time",
        artistName: "Laufey",
        artistId: 1504424880,
        releaseDate: "2026-04-12T07:00:00Z",
        artworkUrl100:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/100x100bb.jpg",
      },
      {
        wrapperType: "track",
        discNumber: 2,
        trackNumber: 1,
        trackName: "Bonus Disc Track",
        artistName: "",
        trackExplicitness: "notExplicit",
        trackTimeMillis: 184400,
        isStreamable: false,
      },
      {
        wrapperType: "track",
        discNumber: 1,
        trackNumber: 2,
        trackName: "Silver Lining",
        trackExplicitness: "cleaned",
        trackTimeMillis: 0,
        isStreamable: true,
      },
      {
        wrapperType: "track",
        discNumber: 1,
        trackNumber: 1,
        trackName: "Clockwork",
        artistName: "Laufey & Guest",
        trackExplicitness: "explicit",
        trackTimeMillis: 149600,
      },
      {
        wrapperType: "track",
        trackName: "   ",
      },
      null,
    ],
  };

  assert.deepEqual(parseAlbumDetail(raw), {
    browseId: "1650319526",
    title: "A Matter of Time",
    type: "Album",
    artist: "Laufey",
    artistId: "1504424880",
    year: "2026",
    thumbnailUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/544x544bb.jpg",
    fallbackThumbnailUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/100x100bb.jpg",
    tracks: [
      {
        trackNumber: 1,
        title: "Clockwork",
        artist: "Laufey & Guest",
        isExplicit: true,
        duration: "2:30",
        playQuery: { kind: "playable", songName: "Clockwork Laufey & Guest" },
      },
      {
        trackNumber: 2,
        title: "Silver Lining",
        artist: "Laufey",
        isExplicit: false,
        duration: null,
        playQuery: { kind: "playable", songName: "Silver Lining Laufey" },
      },
      {
        trackNumber: 1,
        title: "Bonus Disc Track",
        artist: "Laufey",
        isExplicit: false,
        duration: "3:04",
        playQuery: { kind: "unavailable" },
      },
    ],
  });
});

test("parseAlbumDetail accepts string collectionId, handles missing optional fields, and assigns fallback track numbers", () => {
  const raw = {
    results: [
      {
        wrapperType: "collection",
        collectionId: "6842594048",
        collectionName: "Unreleased Archive",
      },
      {
        wrapperType: "track",
        trackName: "Demo One",
      },
      {
        wrapperType: "track",
        trackName: "Demo Two",
        trackNumber: 2.5,
        trackTimeMillis: 59500,
      },
    ],
  };

  assert.deepEqual(parseAlbumDetail(raw), {
    browseId: "6842594048",
    title: "Unreleased Archive",
    type: "Album",
    artist: "",
    artistId: null,
    year: null,
    thumbnailUrl: "",
    fallbackThumbnailUrl: "",
    tracks: [
      {
        trackNumber: 1,
        title: "Demo One",
        artist: "",
        isExplicit: false,
        duration: null,
        playQuery: { kind: "playable", songName: "Demo One" },
      },
      {
        trackNumber: 2,
        title: "Demo Two",
        artist: "",
        isExplicit: false,
        duration: "1:00",
        playQuery: { kind: "playable", songName: "Demo Two" },
      },
    ],
  });
});

test("parseAlbumDetail rejects missing or invalid payloads", () => {
  assert.throws(() => parseAlbumDetail(null), /unexpected album payload/);
  assert.throws(() => parseAlbumDetail([]), /unexpected album payload/);
  assert.throws(() => parseAlbumDetail({}), /unexpected album payload/);
  assert.throws(
    () => parseAlbumDetail({ results: [] }),
    /unexpected album payload/
  );
  assert.throws(
    () =>
      parseAlbumDetail({
        results: [
          {
            wrapperType: "collection",
            collectionId: "MPREb_1",
            collectionName: "Bad ID",
          },
        ],
      }),
    /unexpected album payload/
  );
  assert.throws(
    () =>
      parseAlbumDetail({
        results: [
          {
            wrapperType: "collection",
            collectionId: 12345,
            collectionName: " ",
          },
        ],
      }),
    /unexpected album payload/
  );
});

test("getAlbum rejects invalid browseId before fetching", async () => {
  await assert.rejects(getAlbum("INVALID_ID"), /Invalid album browseId/);
});

test("ytmusic.py album exits with code 2 and prints song-only usage", async () => {
  await assert.rejects(
    runYtMusicScript(["album", "INVALID_ID"], { timeoutMs: 5_000 }),
    /Python process exited with code 2: Usage: ytmusic\.py song <query>/
  );
});
