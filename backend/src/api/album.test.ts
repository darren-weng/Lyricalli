import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getAlbum,
  isValidAlbumBrowseId,
  parseAlbumDetail,
} from "./album";
import { runYtMusicScript } from "./ytmusic-runner";

test("isValidAlbumBrowseId accepts MPRE IDs and rejects malformed values", () => {
  assert.equal(isValidAlbumBrowseId("MPREb_abc123-XYZ_9"), true);
  assert.equal(isValidAlbumBrowseId("MPRE"), false);
  assert.equal(isValidAlbumBrowseId("UCArtist123"), false);
  assert.equal(isValidAlbumBrowseId("MPREb_abc/../../etc"), false);
  assert.equal(isValidAlbumBrowseId("MPREb_abc\n"), false);
  assert.equal(isValidAlbumBrowseId(""), false);
});

test("parseAlbumDetail parses full album, upgrades cover art, and normalizes tracks", () => {
  const raw = {
    browseId: "MPREb_12345",
    title: "A Matter of Time",
    type: "EP",
    artist: "Laufey",
    year: "2026-04-12",
    thumbnailUrl: "https://lh3.googleusercontent.com/cover=w226-h226-l90-rj",
    tracks: [
      {
        trackNumber: 1,
        title: "Clockwork",
        artist: "Laufey",
        isExplicit: true,
        duration: " 2:30 ",
        videoId: "vid1",
        isAvailable: true,
      },
      {
        trackNumber: null,
        title: "Silver Lining",
        artist: "",
        isExplicit: false,
        duration: "   ",
        videoId: "vid2",
        isAvailable: true,
      },
      {
        trackNumber: 0,
        title: "Locked Bonus",
        artist: "Laufey",
        isExplicit: false,
        duration: "3:04",
        videoId: "vid3",
        isAvailable: false,
      },
      {
        trackNumber: 4,
        title: "No Video",
        artist: "Laufey",
        isExplicit: false,
        duration: null,
        videoId: "",
        isAvailable: true,
      },
    ],
  };

  assert.deepEqual(parseAlbumDetail(raw), {
    browseId: "MPREb_12345",
    title: "A Matter of Time",
    type: "EP",
    artist: "Laufey",
    year: "2026",
    thumbnailUrl: "https://lh3.googleusercontent.com/cover=w544-h544-l90-rj",
    fallbackThumbnailUrl:
      "https://lh3.googleusercontent.com/cover=w226-h226-l90-rj",
    tracks: [
      {
        trackNumber: 1,
        title: "Clockwork",
        artist: "Laufey",
        isExplicit: true,
        duration: "2:30",
        playQuery: { kind: "playable", songName: "Clockwork Laufey" },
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
        trackNumber: 3,
        title: "Locked Bonus",
        artist: "Laufey",
        isExplicit: false,
        duration: "3:04",
        playQuery: { kind: "unavailable" },
      },
      {
        trackNumber: 4,
        title: "No Video",
        artist: "Laufey",
        isExplicit: false,
        duration: null,
        playQuery: { kind: "unavailable" },
      },
    ],
  });
});

test("parseAlbumDetail defaults type, handles missing year, and skips malformed tracks", () => {
  const raw = {
    browseId: "MPREb_999",
    title: "Unreleased Archive",
    tracks: [
      null,
      { title: "   " },
      { title: "Demo One", videoId: "demo1" },
      { title: "Demo Two", videoId: "demo2", isExplicit: "yes", trackNumber: 2.5 },
    ],
  };

  assert.deepEqual(parseAlbumDetail(raw), {
    browseId: "MPREb_999",
    title: "Unreleased Archive",
    type: "Album",
    artist: "",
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
        duration: null,
        playQuery: { kind: "playable", songName: "Demo Two" },
      },
    ],
  });
});

test("parseAlbumDetail rejects non-object, invalid browseId, missing title, and non-array tracks", () => {
  assert.throws(() => parseAlbumDetail(null), /unexpected album payload/);
  assert.throws(() => parseAlbumDetail([]), /unexpected album payload/);
  assert.throws(
    () => parseAlbumDetail({ browseId: "UC123", title: "Bad", tracks: [] }),
    /unexpected album payload/
  );
  assert.throws(
    () => parseAlbumDetail({ browseId: "MPREb_1", title: " ", tracks: [] }),
    /unexpected album payload/
  );
  assert.throws(
    () => parseAlbumDetail({ browseId: "MPREb_1", title: "No Tracks" }),
    /unexpected album payload/
  );
  assert.throws(
    () => parseAlbumDetail({ browseId: "MPREb_1", title: "Bad Year", year: 2026, tracks: [] }),
    /unexpected album payload/
  );
});

test("getAlbum rejects invalid browseId before running ytmusic.py", async () => {
  await assert.rejects(getAlbum("INVALID_ID"), /Invalid album browseId/);
});

test("ytmusic.py album rejects invalid browseId with exit code 2", async () => {
  await assert.rejects(
    runYtMusicScript(["album", "INVALID_ID"], { timeoutMs: 5_000 }),
    /Python process exited with code 2: Invalid album browseId: INVALID_ID/
  );
});
