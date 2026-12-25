import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import type { SuggestResponse } from "../api/suggest";
import { createSuggestHandler } from "./suggest";

function isAddressInfo(value: unknown): value is AddressInfo {
  return (
    typeof value === "object" &&
    value !== null &&
    "port" in value &&
    typeof value.port === "number"
  );
}

async function startSuggestServer(
  t: TestContext,
  getSuggestions: (rawQuery: string) => Promise<SuggestResponse>
): Promise<string> {
  const handler = createSuggestHandler({ getSuggestions });
  const server = http.createServer((req, res) => {
    const q = new URL(req.url ?? "/", "http://localhost").searchParams.get("q") ?? "";
    void handler({ method: req.method, params: { q } }, res);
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
  if (!isAddressInfo(addr)) {
    throw new Error("Expected TCP server address with numeric port");
  }
  return `http://127.0.0.1:${addr.port}`;
}

test("GET /api/suggest returns JSON payload with private max-age cache header", async (t) => {
  const payload: SuggestResponse = {
    query: "Laufey",
    artists: [
      {
        kind: "artist",
        browseId: "1504424880",
        name: "Laufey",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
    albums: [],
    songs: [],
    degraded: false,
  };
  let seenQuery = "";
  const baseUrl = await startSuggestServer(t, async (rawQuery) => {
    seenQuery = rawQuery;
    return payload;
  });

  const res = await fetch(`${baseUrl}/api/suggest?q=Laufey`);
  assert.equal(seenQuery, "Laufey");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "private, max-age=300");
  assert.deepEqual(await res.json(), payload);
});

test("GET /api/suggest disables caching for degraded responses", async (t) => {
  const payload: SuggestResponse = {
    query: "Laufey",
    artists: [],
    albums: [],
    songs: [],
    degraded: true,
  };
  const baseUrl = await startSuggestServer(t, async () => payload);

  const res = await fetch(`${baseUrl}/api/suggest?q=Laufey`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), payload);
});

test("GET /api/suggest falls back to degraded empty JSON when getSuggestions throws", async (t) => {
  const originalConsoleError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalConsoleError;
  });

  const baseUrl = await startSuggestServer(t, async () => {
    throw new Error("internal upstream detail");
  });

  const res = await fetch(`${baseUrl}/api/suggest?q=%20%20Daft%20%20Punk%20%20`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), {
    query: "Daft Punk",
    artists: [],
    albums: [],
    songs: [],
    degraded: true,
  });
});

test("HEAD /api/suggest returns headers and empty body", async (t) => {
  const payload: SuggestResponse = {
    query: "ab",
    artists: [],
    albums: [],
    songs: [],
    degraded: false,
  };
  const baseUrl = await startSuggestServer(t, async () => payload);

  const res = await fetch(`${baseUrl}/api/suggest?q=ab`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "private, max-age=300");
  assert.equal(
    res.headers.get("content-length"),
    String(Buffer.byteLength(JSON.stringify(payload), "utf8"))
  );
  assert.equal((await res.text()).length, 0);
});
