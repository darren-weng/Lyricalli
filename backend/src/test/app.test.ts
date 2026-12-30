import assert from "node:assert/strict";
import { test } from "node:test";

test("node:http app server serves static assets with Cache-Control, blocks path traversal, and validates routes", async (t) => {
  process.env.NODE_ENV = "test";
  const { createAppServer } = await import("../app");
  const server = createAppServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  const addr = server.address();
  if (typeof addr !== "object" || addr === null || !("port" in addr)) {
    throw new Error("Expected TCP server address");
  }
  const base = `http://127.0.0.1:${addr.port}`;

  const cssRes = await fetch(`${base}/style/search-page.css`);
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get("content-type") ?? "", /text\/css/);
  assert.equal(cssRes.headers.get("cache-control"), "public, max-age=3600");
  assert.equal(cssRes.headers.get("vary"), "Accept-Encoding");
  const cssEtag = cssRes.headers.get("etag");
  assert.ok(cssEtag && cssEtag.startsWith('W/"'));
  assert.equal(cssRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(cssRes.headers.get("x-frame-options"), "DENY");
  assert.equal(
    cssRes.headers.get("referrer-policy"),
    "strict-origin-when-cross-origin"
  );
  assert.match(
    cssRes.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'none'/
  );
  assert.equal(cssRes.headers.get("strict-transport-security"), null);

  const cssNotModified = await fetch(`${base}/style/search-page.css`, {
    headers: { "If-None-Match": cssEtag },
  });
  assert.equal(cssNotModified.status, 304);
  assert.equal((await cssNotModified.text()).length, 0);

  const cssIdentityRes = await fetch(`${base}/style/play.css`, {
    headers: { "Accept-Encoding": "identity" },
  });
  assert.equal(cssIdentityRes.status, 200);
  assert.equal(cssIdentityRes.headers.get("content-encoding"), null);

  const pngRes = await fetch(`${base}/assets/lyricalli-logo.png`, {
    headers: { "Accept-Encoding": "br, gzip" },
  });
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get("content-encoding"), null);

  for (const blockedPath of [
    "/html/play.ejs",
    "/html/partials/search-header.ejs",
    "/html/index.ejs",
    "/script/script.js",
    "/..%5C..%5Cpackage.json",
  ]) {
    const blockedRes = await fetch(`${base}${blockedPath}`);
    assert.equal(blockedRes.status, 404, blockedPath);
  }

  const headCssRes = await fetch(`${base}/style/search-page.css`, {
    method: "HEAD",
  });
  assert.equal(headCssRes.status, 200);
  assert.equal((await headCssRes.text()).length, 0);

  const traversalRes = await fetch(`${base}/..%2F..%2Fpackage.json`);
  assert.equal(traversalRes.status, 404);

  const badAlbumRes = await fetch(`${base}/album/INVALID_ID`);
  assert.equal(badAlbumRes.status, 400);
  assert.match(await badAlbumRes.text(), /Album not found\./);

  const badAlbumSlashRes = await fetch(`${base}/album/INVALID_ID/`);
  assert.equal(badAlbumSlashRes.status, 400);

  const badArtistRes = await fetch(`${base}/artist/INVALID_ID`);
  assert.equal(badArtistRes.status, 400);
  assert.match(await badArtistRes.text(), /Artist not found\./);

  const badArtistSlashRes = await fetch(`${base}/artist/INVALID_ID/`);
  assert.equal(badArtistSlashRes.status, 400);

  const suggestShortRes = await fetch(`${base}/api/suggest?q=a`);
  assert.equal(suggestShortRes.status, 200);
  assert.equal(
    suggestShortRes.headers.get("content-type"),
    "application/json; charset=utf-8"
  );
  assert.equal(suggestShortRes.headers.get("cache-control"), "private, max-age=3600");
  assert.deepEqual(await suggestShortRes.json(), {
    query: "a",
    artists: [],
    albums: [],
    songs: [],
    degraded: false,
  });

  const headSuggestShortRes = await fetch(`${base}/api/suggest?q=a`, {
    method: "HEAD",
  });
  assert.equal(headSuggestShortRes.status, 200);
  assert.equal(
    headSuggestShortRes.headers.get("content-type"),
    "application/json; charset=utf-8"
  );
  assert.equal(
    headSuggestShortRes.headers.get("cache-control"),
    "private, max-age=3600"
  );
  assert.equal((await headSuggestShortRes.text()).length, 0);

  const notFoundRes = await fetch(`${base}/does-not-exist`);
  assert.equal(notFoundRes.status, 404);

  assert.equal(server.headersTimeout, 15_000);
  assert.equal(server.requestTimeout, 30_000);
  assert.equal(server.keepAliveTimeout, 5_000);

  const longIdRes = await fetch(`${base}/album/${"9".repeat(21)}`);
  assert.equal(longIdRes.status, 400);

  const longArtistIdRes = await fetch(`${base}/artist/${"9".repeat(21)}`);
  assert.equal(longArtistIdRes.status, 400);

  const wrongCtRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ songName: "Hello" }),
  });
  assert.equal(wrongCtRes.status, 415);

  const emptySongRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "songName=%20%20",
  });
  assert.equal(emptySongRes.status, 400);
  assert.match(await emptySongRes.text(), /Invalid song request\./);

  const tooLongSongRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `songName=${"a".repeat(201)}`,
  });
  assert.equal(tooLongSongRes.status, 400);

  const controlCharSongRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "songName=hello%0Aworld",
  });
  assert.equal(controlCharSongRes.status, 400);

  const tooLargeBodyRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `songName=${"a".repeat(70_000)}`,
  });
  assert.equal(tooLargeBodyRes.status, 413);
  assert.match(await tooLargeBodyRes.text(), /Request too large\./);
});

test("app server enforces rate limits, concurrency gates, and same-origin POST checks", async (t) => {
  process.env.NODE_ENV = "test";
  const { createAppServer } = await import("../app");
  const { ConcurrencyLimitError, createConcurrencyGate, createRateLimiter } =
    await import("../api/limits");

  const server = createAppServer({
    enableHsts: true,
    playMissLimiter: createRateLimiter({ windowMs: 60_000, max: 1 }),
    playHitLimiter: createRateLimiter({ windowMs: 60_000, max: 2 }),
    suggestMissLimiter: createRateLimiter({ windowMs: 60_000, max: 1 }),
    upstreamMissGate: createConcurrencyGate(1),
    hasCachedLyricsImpl: (song) => song === "cached song",
    getLyricsImpl: async (song) => {
      if (song === "busy song") {
        throw new ConcurrencyLimitError();
      }
      return {
        youtubeUrl: "",
        thumbnailUrl: "",
        lyrics: { kind: "unsynced", lines: [{ time: null, text: song }] },
      };
    },
    hasCachedSuggestionsImpl: () => false,
    getSuggestionsImpl: async (q) => ({
      query: q,
      artists: [],
      albums: [],
      songs: [],
      degraded: false,
    }),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  const addr = server.address();
  if (typeof addr !== "object" || addr === null || !("port" in addr)) {
    throw new Error("Expected TCP server address");
  }
  const base = `http://127.0.0.1:${addr.port}`;

  const crossOriginRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://attacker.example",
    },
    body: "songName=cached+song",
  });
  assert.equal(crossOriginRes.status, 403);

  const secFetchCrossRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Sec-Fetch-Site": "cross-site",
    },
    body: "songName=cached+song",
  });
  assert.equal(secFetchCrossRes.status, 403);

  const firstMissRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "songName=busy+song",
  });
  assert.equal(firstMissRes.status, 429);
  assert.equal(firstMissRes.headers.get("retry-after"), "5");

  const secondMissRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "songName=another+song",
  });
  assert.equal(secondMissRes.status, 429);
  assert.ok(Number(secondMissRes.headers.get("retry-after")) >= 1);

  const hitRes = await fetch(`${base}/play`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "songName=cached+song",
  });
  assert.equal(hitRes.status, 200);

  const suggestOkRes = await fetch(`${base}/api/suggest?q=hello`);
  assert.equal(suggestOkRes.status, 200);
  assert.equal(suggestOkRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    suggestOkRes.headers.get("strict-transport-security"),
    "max-age=31536000; includeSubDomains"
  );

  const suggestLimitedRes = await fetch(`${base}/api/suggest?q=world`);
  assert.equal(suggestLimitedRes.status, 429);
  assert.equal(suggestLimitedRes.headers.get("cache-control"), "no-store");
  assert.ok(Number(suggestLimitedRes.headers.get("retry-after")) >= 1);
  assert.deepEqual(await suggestLimitedRes.json(), {
    query: "world",
    artists: [],
    albums: [],
    songs: [],
    degraded: true,
  });
});
