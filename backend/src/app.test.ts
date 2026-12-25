import assert from "node:assert/strict";
import { test } from "node:test";

test("node:http app server serves static assets with Cache-Control, blocks path traversal, and validates routes", async (t) => {
  process.env.NODE_ENV = "test";
  const { createAppServer } = await import("./app");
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
  assert.equal(suggestShortRes.headers.get("cache-control"), "private, max-age=300");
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
    "private, max-age=300"
  );
  assert.equal((await headSuggestShortRes.text()).length, 0);

  const notFoundRes = await fetch(`${base}/does-not-exist`);
  assert.equal(notFoundRes.status, 404);
});
