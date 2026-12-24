import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseSearchResults, upgradeThumbnailUrl } from "./search";
import { runYtMusicScript } from "./ytmusic-runner";

test("upgradeThumbnailUrl rewrites square and portrait googleusercontent URLs", () => {
  assert.equal(
    upgradeThumbnailUrl(
      "https://yt3.googleusercontent.com/abc123=w120-h120-l90-rj"
    ),
    "https://yt3.googleusercontent.com/abc123=w544-h544-l90-rj"
  );
  assert.equal(
    upgradeThumbnailUrl(
      "https://lh3.googleusercontent.com/xyz789=w540-h225-p-l90-rj",
      { portrait: true }
    ),
    "https://lh3.googleusercontent.com/xyz789=w544-h544-p-l90-rj"
  );
});

test("upgradeThumbnailUrl leaves unsupported hosts, non-matching paths, and invalid URLs unchanged", () => {
  const ytImg = "https://i.ytimg.com/vi/abc123/hqdefault.jpg";
  assert.equal(upgradeThumbnailUrl(ytImg), ytImg);

  const nonMatching = "https://yt3.googleusercontent.com/abc123";
  assert.equal(upgradeThumbnailUrl(nonMatching), nonMatching);

  assert.equal(upgradeThumbnailUrl("not a url"), "not a url");
  assert.equal(upgradeThumbnailUrl("   "), "");
});

test("parseSearchResults parses valid songs, albums, and artists and upgrades thumbnails", () => {
  const raw = {
    songs: [
      {
        videoId: "vid1",
        title: "From The Start",
        artist: "Laufey",
        album: "Bewitched",
        albumId: "MPREb_123",
        thumbnailUrl: "https://yt3.googleusercontent.com/song=w120-h120-l90-rj",
      },
    ],
    albums: [
      {
        browseId: "MPREb_123",
        title: "Bewitched",
        type: "Album",
        artist: "Laufey",
        year: "2023",
        thumbnailUrl: "https://lh3.googleusercontent.com/alb=w226-h226-l90-rj",
      },
    ],
    artists: [
      {
        browseId: "UCJtROTPxo3qnEzww8JyDxuA",
        name: "Laufey",
        thumbnailUrl:
          "https://lh3.googleusercontent.com/art=w540-h225-p-l90-rj",
      },
    ],
  };

  assert.deepEqual(parseSearchResults(raw), {
    songs: [
      {
        videoId: "vid1",
        title: "From The Start",
        artist: "Laufey",
        album: "Bewitched",
        albumId: "MPREb_123",
        thumbnailUrl: "https://yt3.googleusercontent.com/song=w544-h544-l90-rj",
        fallbackThumbnailUrl:
          "https://yt3.googleusercontent.com/song=w120-h120-l90-rj",
      },
    ],
    albums: [
      {
        browseId: "MPREb_123",
        title: "Bewitched",
        type: "Album",
        artist: "Laufey",
        year: "2023",
        thumbnailUrl: "https://lh3.googleusercontent.com/alb=w544-h544-l90-rj",
        fallbackThumbnailUrl:
          "https://lh3.googleusercontent.com/alb=w226-h226-l90-rj",
      },
    ],
    artists: [
      {
        browseId: "UCJtROTPxo3qnEzww8JyDxuA",
        name: "Laufey",
        thumbnailUrl:
          "https://lh3.googleusercontent.com/art=w544-h544-p-l90-rj",
        fallbackThumbnailUrl:
          "https://lh3.googleusercontent.com/art=w540-h225-p-l90-rj",
      },
    ],
  });
});

test("parseSearchResults defaults missing optional fields and drops malformed or non-UC cards", () => {
  const raw = {
    songs: [
      {
        videoId: "vid2",
        title: "Trending Track",
        artist: "Artist A",
      },
      { videoId: "", title: "No ID" },
      { videoId: "vid3", title: "Bad Album Type", album: 42 },
      null,
    ],
    albums: [
      {
        browseId: "MPREb_456",
        title: "Mystery Release",
        artist: "Artist B",
      },
      { title: "Missing Browse ID" },
    ],
    artists: [
      { browseId: "MPREb_album_as_artist", name: "Wrong ID" },
      { browseId: "UCvalid123", name: "Valid Artist", thumbnailUrl: null },
      { browseId: "UCmissingName" },
    ],
  };

  assert.deepEqual(parseSearchResults(raw), {
    songs: [
      {
        videoId: "vid2",
        title: "Trending Track",
        artist: "Artist A",
        album: "",
        albumId: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
    albums: [
      {
        browseId: "MPREb_456",
        title: "Mystery Release",
        type: "Album",
        artist: "Artist B",
        year: "",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
    artists: [
      {
        browseId: "UCvalid123",
        name: "Valid Artist",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
  });
});

test("parseSearchResults throws on non-object or missing array fields", () => {
  assert.throws(() => parseSearchResults(null), /unexpected search payload/);
  assert.throws(() => parseSearchResults("bad"), /unexpected search payload/);
  assert.throws(() => parseSearchResults([]), /unexpected search payload/);
  assert.throws(
    () => parseSearchResults({ songs: [], albums: [] }),
    /unexpected search payload/
  );
  assert.throws(
    () => parseSearchResults({ songs: "nope", albums: [], artists: [] }),
    /unexpected search payload/
  );
});

test("parseSearchResults preserves 25+ items without truncating", () => {
  const count = 30;
  const raw = {
    songs: Array.from({ length: count }, (_, i) => ({
      videoId: `vid-${i}`,
      title: `Song ${i}`,
      artist: `Artist ${i}`,
      album: `Album ${i}`,
      albumId: `MPREb_${i}`,
      thumbnailUrl: "",
    })),
    albums: Array.from({ length: count }, (_, i) => ({
      browseId: `MPREb_${i}`,
      title: `Album ${i}`,
      type: "Album",
      artist: `Artist ${i}`,
      year: "2025",
      thumbnailUrl: "",
    })),
    artists: Array.from({ length: count }, (_, i) => ({
      browseId: `UCArtist${String(i).padStart(4, "0")}`,
      name: `Artist ${i}`,
      thumbnailUrl: "",
    })),
  };

  const parsed = parseSearchResults(raw);
  assert.equal(parsed.songs.length, count);
  assert.equal(parsed.albums.length, count);
  assert.equal(parsed.artists.length, count);
  assert.equal(parsed.songs[29]?.videoId, "vid-29");
  assert.equal(parsed.albums[29]?.browseId, "MPREb_29");
  assert.equal(parsed.artists[29]?.browseId, "UCArtist0029");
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
