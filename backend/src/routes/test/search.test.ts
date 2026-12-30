import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import ejs from "ejs";
import { createBrowseCache } from "../../api/browse-cache";
import type { SearchResults } from "../../api/search";
import { createSearchHandler, type SearchHandlerDeps } from "../search";

const EMPTY_RESULTS: SearchResults = {
  songs: [],
  albums: [],
  artists: [],
};

const BROWSE_RESULTS: SearchResults = {
  songs: [
    {
      id: "1781270323",
      title: "Midnight Waltz",
      artist: "Sample Trio",
      album: "Evening Sessions",
      albumId: "1781270319",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/b1/544x544bb.jpg",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/b1/100x100bb.jpg",
    },
  ],
  albums: [
    {
      browseId: "1781270319",
      title: "Evening Sessions",
      type: "Album",
      artist: "Sample Trio",
      year: "2024",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/ba1/544x544bb.jpg",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/ba1/100x100bb.jpg",
    },
  ],
  artists: [
    {
      browseId: "1524801260",
      name: "Sample Trio",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/bar1/544x544bb.jpg",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/bar1/100x100bb.jpg",
    },
  ],
};

const SEARCH_VIEW_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "frontend",
  "src",
  "html",
  "search-page"
);

function isAddressInfo(value: unknown): value is AddressInfo {
  return (
    typeof value === "object" &&
    value !== null &&
    "port" in value &&
    typeof value.port === "number"
  );
}

async function startSearchServer(
  t: TestContext,
  deps: Omit<SearchHandlerDeps, "viewPath">
): Promise<string> {
  const handler = createSearchHandler({
    ...deps,
    viewPath: SEARCH_VIEW_PATH,
  });

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method !== "GET" || pathname !== "/search") {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    void handler(
      { params: {} },
      {
        status(code) {
          return {
            render(view, locals) {
              const filename = view.endsWith(".ejs") ? view : `${view}.ejs`;
              ejs
                .renderFile(filename, locals, { cache: true, filename })
                .then((html) => {
                  res.writeHead(code, {
                    "Content-Type": "text/html; charset=utf-8",
                  });
                  res.end(html);
                })
                .catch((error: unknown) => {
                  res.writeHead(500);
                  res.end(String(error));
                });
            },
          };
        },
      }
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });

  const address = server.address();
  if (!isAddressInfo(address)) {
    throw new Error("Expected TCP server address with numeric port");
  }
  return `http://127.0.0.1:${address.port}`;
}

test("createBrowseCache invokes loader once across concurrent and sequential calls", async () => {
  let calls = 0;
  let releaseLoad: ((value: SearchResults) => void) | null = null;

  const cache = createBrowseCache(() => {
    calls += 1;
    return new Promise<SearchResults>((resolve) => {
      releaseLoad = resolve;
    });
  });

  const concurrent = [
    cache.getSnapshot(),
    cache.getSnapshot(),
    cache.getSnapshot(),
  ];
  assert.equal(calls, 1);

  if (releaseLoad === null) {
    throw new Error("Expected loader promise to start immediately");
  }
  const finishLoad: (value: SearchResults) => void = releaseLoad;
  finishLoad(BROWSE_RESULTS);

  const concurrentResults = await Promise.all(concurrent);
  const sequentialOne = await cache.getSnapshot();
  const sequentialTwo = await cache.getSnapshot();

  assert.equal(calls, 1);
  for (const result of [...concurrentResults, sequentialOne, sequentialTwo]) {
    assert.deepEqual(result, BROWSE_RESULTS);
  }
});

test("createBrowseCache clears failed inFlight promise so the next call retries", async () => {
  let calls = 0;
  const cache = createBrowseCache(async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error("transient failure");
    }
    return BROWSE_RESULTS;
  });

  await assert.rejects(cache.getSnapshot(), /transient failure/);
  const recovered = await cache.getSnapshot();

  assert.equal(calls, 2);
  assert.deepEqual(recovered, BROWSE_RESULTS);
});

test("createBrowseCache reuses cached results before TTL expiry and refreshes after expiry", async () => {
  let currentTime = 1_000;
  let calls = 0;
  const cache = createBrowseCache(
    async () => {
      calls += 1;
      if (calls === 1) return BROWSE_RESULTS;
      return EMPTY_RESULTS;
    },
    { ttlMs: 5_000, now: () => currentTime }
  );

  assert.deepEqual(await cache.getSnapshot(), BROWSE_RESULTS);
  assert.equal(calls, 1);

  currentTime = 5_999;
  assert.deepEqual(await cache.getSnapshot(), BROWSE_RESULTS);
  assert.equal(calls, 1);

  currentTime = 6_000;
  assert.deepEqual(await cache.getSnapshot(), EMPTY_RESULTS);
  assert.equal(calls, 2);
});

test("createBrowseCache retries after a failed TTL refresh", async () => {
  let currentTime = 0;
  let calls = 0;
  const cache = createBrowseCache(
    async () => {
      calls += 1;
      if (calls === 1) return BROWSE_RESULTS;
      if (calls === 2) throw new Error("refresh failed");
      return EMPTY_RESULTS;
    },
    { ttlMs: 1_000, now: () => currentTime }
  );

  assert.deepEqual(await cache.getSnapshot(), BROWSE_RESULTS);
  currentTime = 1_000;
  await assert.rejects(cache.getSnapshot(), /refresh failed/);
  assert.deepEqual(await cache.getSnapshot(), EMPTY_RESULTS);
  assert.equal(calls, 3);
});

test("createBrowseCache warm swallows loader errors without crashing", async () => {
  const originalConsoleError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };

  let calls = 0;
  const cache = createBrowseCache(async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error("warm failure");
    }
    return BROWSE_RESULTS;
  });

  try {
    assert.doesNotThrow(() => cache.warm());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.equal(logged.length, 1);

    const recovered = await cache.getSnapshot();
    assert.equal(calls, 2);
    assert.deepEqual(recovered, BROWSE_RESULTS);
  } finally {
    console.error = originalConsoleError;
  }
});

test("GET /search renders Top charts and posts search input to /play", async (t) => {
  const baseUrl = await startSearchServer(t, {
    getBrowseSnapshot: async () => BROWSE_RESULTS,
  });

  const response = await fetch(`${baseUrl}/search`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /<h1 class="sr-only">Top charts<\/h1>/);
  assert.match(html, /Top songs/);
  assert.match(html, /Top albums/);
  assert.match(html, /Top artists/);
  assert.match(html, /Midnight Waltz/);
  assert.match(html, /Evening Sessions/);
  assert.match(html, /Sample Trio/);
  assert.match(html, /<form class="search-form" method="POST" action="\/play">/);
  assert.match(html, /name="songName"/);
  assert.match(html, /<form class="card-slot" method="POST" action="\/play">/);
  assert.match(html, /href="\/album\//);
  assert.match(html, /href="\/artist\/\d+"/);
  assert.match(html, /href="\/style\/search-page\.css"/);
  assert.match(
    html,
    /<footer class="lyricalli-about" aria-label="About Lyricalli">/
  );
  assert.match(html, /class="lyricalli-about-text"/);
  assert.match(
    html,
    /Lyricalli is a Spotify-inspired game made by a bored student/
  );
});

test("GET /search ignores query params and serves cached browse snapshot", async (t) => {
  let browseCalls = 0;
  const baseUrl = await startSearchServer(t, {
    getBrowseSnapshot: async () => {
      browseCalls += 1;
      return BROWSE_RESULTS;
    },
  });

  const response = await fetch(`${baseUrl}/search?q=anything`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(browseCalls, 1);
  assert.match(html, /<h1 class="sr-only">Top charts<\/h1>/);
  assert.match(html, /Midnight Waltz/);
  assert.equal(html.includes("anything"), false);
});

test("GET /search renders empty message when all three lists are empty", async (t) => {
  const baseUrl = await startSearchServer(t, {
    getBrowseSnapshot: async () => EMPTY_RESULTS,
  });

  const response = await fetch(`${baseUrl}/search`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Catalog is temporarily empty/);
  assert.match(html, /<a class="retry-btn" href="\/">Try again<\/a>/);
  assert.equal(html.includes('href="/search"'), false);
});

test("GET /search returns HTTP 502 with generic message when getBrowseSnapshot fails", async (t) => {
  const originalConsoleError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalConsoleError;
  });

  const baseUrl = await startSearchServer(t, {
    getBrowseSnapshot: async () => {
      throw new Error("internal stderr secret-token");
    },
  });

  const response = await fetch(`${baseUrl}/search`);
  const html = await response.text();

  assert.equal(response.status, 502);
  assert.match(html, /Top charts are temporarily unavailable\./);
  assert.match(html, /<a class="retry-btn" href="\/">Try again<\/a>/);
  assert.equal(html.includes('href="/search"'), false);
  assert.equal(html.includes("secret-token"), false);
  assert.equal(html.includes("internal stderr"), false);
  assert.equal(html.includes("search.test.ts"), false);
});
