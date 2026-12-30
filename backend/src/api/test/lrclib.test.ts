import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildYoutubeEmbedUrl,
  canReuseLrclibPayload,
  probeSongVocalViaGet,
  type LrclibPayload,
} from "../lrclib";
import { createTtlCache } from "../ttl-cache";

test("buildYoutubeEmbedUrl allows valid 11-char IDs and rejects invalid values", () => {
  assert.equal(
    buildYoutubeEmbedUrl("dQw4w9WgXcQ"),
    "https://www.youtube.com/embed/dQw4w9WgXcQ?enablejsapi=1&controls=0&disablekb=1&rel=0"
  );
  assert.equal(buildYoutubeEmbedUrl("bad?autoplay=1"), "");
  assert.equal(buildYoutubeEmbedUrl("../embed/abc"), "");
  assert.equal(buildYoutubeEmbedUrl(""), "");
});

test("canReuseLrclibPayload enforces synced lyrics, non-dash album, and 2-second duration tolerance", () => {
  const valid: LrclibPayload = {
    trackName: "Purple",
    artistName: "Olivia Rodrigo",
    albumName: "Guts",
    duration: 240,
    syncedLyrics: "[00:01.00] hello",
  };
  assert.equal(canReuseLrclibPayload(valid, 240), true);
  assert.equal(canReuseLrclibPayload(valid, 242), true);
  assert.equal(canReuseLrclibPayload(valid, 238), true);
  assert.equal(canReuseLrclibPayload(valid, 243), false);
  assert.equal(canReuseLrclibPayload({ ...valid, albumName: "-" }, 240), false);
  assert.equal(canReuseLrclibPayload({ ...valid, albumName: "  " }, 240), false);
  assert.equal(canReuseLrclibPayload({ ...valid, syncedLyrics: "" }, 240), false);
  assert.equal(canReuseLrclibPayload({ ...valid, duration: undefined }, 240), false);
});

test("probeSongVocalViaGet stores only reusable synced payloads in payloadCache", async () => {
  const payloadCache = createTtlCache<LrclibPayload>({
    defaultTtlMs: 60_000,
    maxEntries: 10,
    filePath: null,
  });

  const verdictGood = await probeSongVocalViaGet(
    { trackName: "Purple", artistName: "Olivia Rodrigo" },
    {
      payloadCache,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            trackName: "Purple",
            artistName: "Olivia Rodrigo",
            albumName: "Guts",
            duration: 240,
            instrumental: false,
            syncedLyrics: "[00:01.00] line",
          }),
          { status: 200 }
        ),
    }
  );
  assert.equal(verdictGood, "vocal");
  assert.equal(payloadCache.get("olivia rodrigo::purple")?.albumName, "Guts");

  const verdictDash = await probeSongVocalViaGet(
    { trackName: "Choosin' Texas", artistName: "Ella Langley" },
    {
      payloadCache,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            trackName: "Choosin' Texas",
            artistName: "Ella Langley",
            albumName: "-",
            duration: 231,
            instrumental: false,
            syncedLyrics: "[00:01.00] line",
          }),
          { status: 200 }
        ),
    }
  );
  assert.equal(verdictDash, "vocal");
  assert.equal(payloadCache.get("ella langley::choosin' texas"), undefined);
});
