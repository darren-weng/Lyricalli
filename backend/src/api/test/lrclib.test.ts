import assert from "node:assert/strict";
import { test } from "node:test";
import { buildYoutubeEmbedUrl } from "../lrclib";

test("buildYoutubeEmbedUrl allows valid 11-char IDs and rejects invalid values", () => {
  assert.equal(
    buildYoutubeEmbedUrl("dQw4w9WgXcQ"),
    "https://www.youtube.com/embed/dQw4w9WgXcQ?enablejsapi=1&controls=0&disablekb=1&rel=0"
  );
  assert.equal(buildYoutubeEmbedUrl("bad?autoplay=1"), "");
  assert.equal(buildYoutubeEmbedUrl("../embed/abc"), "");
  assert.equal(buildYoutubeEmbedUrl(""), "");
});
