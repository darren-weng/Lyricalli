import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APPLE_IMAGE_HOST_SUFFIXES,
  MAX_SONG_NAME_LENGTH,
  YOUTUBE_IMAGE_HOST_SUFFIXES,
  isValidYouTubeVideoId,
  normalizeSongNameInput,
  sanitizeAppleArtistDirectUrl,
  sanitizeHttpsImageUrl,
} from "../url-safety";

test("normalizeSongNameInput trims, collapses spaces, rejects empty, control chars, and long inputs", () => {
  assert.deepEqual(normalizeSongNameInput("  Laufey   Clockwork  "), {
    ok: true,
    value: "Laufey Clockwork",
  });
  assert.deepEqual(normalizeSongNameInput("   "), {
    ok: false,
    reason: "empty",
  });
  assert.deepEqual(normalizeSongNameInput("song\0name"), {
    ok: false,
    reason: "control_chars",
  });
  assert.deepEqual(normalizeSongNameInput("song\nname"), {
    ok: false,
    reason: "control_chars",
  });
  assert.deepEqual(
    normalizeSongNameInput("a".repeat(MAX_SONG_NAME_LENGTH + 1)),
    { ok: false, reason: "too_long" }
  );
  assert.equal(normalizeSongNameInput("a".repeat(MAX_SONG_NAME_LENGTH)).ok, true);
});

test("isValidYouTubeVideoId accepts 11-char IDs and rejects URL manipulation chars", () => {
  assert.equal(isValidYouTubeVideoId("dQw4w9WgXcQ"), true);
  assert.equal(isValidYouTubeVideoId("abc-_123XYZ"), true);
  assert.equal(isValidYouTubeVideoId("short"), false);
  assert.equal(isValidYouTubeVideoId("dQw4w9WgXcQ?x=1"), false);
  assert.equal(isValidYouTubeVideoId("dQw4w9WgXc/"), false);
  assert.equal(isValidYouTubeVideoId(""), false);
});

test("sanitizeHttpsImageUrl allows only HTTPS URLs on allowlisted host suffixes", () => {
  assert.equal(
    sanitizeHttpsImageUrl(
      "https://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg",
      APPLE_IMAGE_HOST_SUFFIXES
    ),
    "https://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg"
  );
  assert.equal(
    sanitizeHttpsImageUrl(
      "http://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg",
      APPLE_IMAGE_HOST_SUFFIXES
    ),
    ""
  );
  assert.equal(
    sanitizeHttpsImageUrl(
      "https://evil-mzstatic.com/image.jpg",
      APPLE_IMAGE_HOST_SUFFIXES
    ),
    ""
  );
  assert.equal(
    sanitizeHttpsImageUrl(
      "https://mzstatic.com/image.jpg",
      APPLE_IMAGE_HOST_SUFFIXES
    ),
    ""
  );
  assert.equal(
    sanitizeHttpsImageUrl(
      "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj",
      YOUTUBE_IMAGE_HOST_SUFFIXES
    ),
    "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj"
  );
  assert.equal(
    sanitizeHttpsImageUrl("javascript:alert(1)", YOUTUBE_IMAGE_HOST_SUFFIXES),
    ""
  );
});

test("sanitizeAppleArtistDirectUrl rejects non-HTTPS, wrong hosts, wrong paths, and strips query/hash", () => {
  assert.equal(
    sanitizeAppleArtistDirectUrl(
      "https://music.apple.com/us/artist/laufey/1504424880?foo=bar#baz"
    ),
    "https://music.apple.com/us/artist/laufey/1504424880"
  );
  assert.equal(
    sanitizeAppleArtistDirectUrl("https://evil.example/us/artist/1504424880"),
    ""
  );
  assert.equal(
    sanitizeAppleArtistDirectUrl("http://music.apple.com/us/artist/1504424880"),
    ""
  );
  assert.equal(
    sanitizeAppleArtistDirectUrl("https://music.apple.com/us/album/1504424880"),
    ""
  );
});
