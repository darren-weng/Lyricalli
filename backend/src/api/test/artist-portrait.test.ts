import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fetchArtistPortrait,
  fetchArtistPortraits,
  parseArtistPortrait,
  resolveArtistPortrait,
  type ArtistPortrait,
} from "../artist-portrait";
import { createTtlCache } from "../ttl-cache";

function createMockFetch(
  responder: (url: string) => Promise<Response>
): typeof fetch {
  return async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return responder(url);
  };
}

test("parseArtistPortrait prefers JSON-LD square fallback, rewrites cw og:image, and validates hosts", () => {
  const withJsonLdAndOg = `
    <html>
      <head>
        <meta content="https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/1200x630cw.png?v=1" property="og:image" />
        <script type="application/ld+json">
          {
            "@type": "MusicGroup",
            "name": "Laufey",
            "image": "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/486x486bb.png"
          }
        </script>
      </head>
    </html>
  `;
  assert.deepEqual(parseArtistPortrait(withJsonLdAndOg), {
    kind: "photo",
    url: "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/544x544cc.jpg",
    fallbackUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/486x486bb.png",
  });

  const withJsonLdArrayAndObjectUrl = `
    <script type='application/ld+json'>
      [
        { "image": { "url": "https://is2-ssl.mzstatic.com/image/thumb/Music/v4/bb/1200x630cw.png" } }
      ]
    </script>
  `;
  assert.deepEqual(parseArtistPortrait(withJsonLdArrayAndObjectUrl), {
    kind: "photo",
    url: "https://is2-ssl.mzstatic.com/image/thumb/Music/v4/bb/544x544cc.jpg",
    fallbackUrl:
      "https://is2-ssl.mzstatic.com/image/thumb/Music/v4/bb/544x544bb.jpg",
  });

  const withJsonLdImageArray = `
    <script type="application/ld+json">
      {
        "image": [
          "https://is3-ssl.mzstatic.com/image/thumb/Music/v4/cc/1200x630cw.png",
          "https://is3-ssl.mzstatic.com/image/thumb/Music/v4/cc/600x600bb.webp?token=abc"
        ]
      }
    </script>
  `;
  assert.deepEqual(parseArtistPortrait(withJsonLdImageArray), {
    kind: "photo",
    url: "https://is3-ssl.mzstatic.com/image/thumb/Music/v4/cc/544x544cc.jpg",
    fallbackUrl:
      "https://is3-ssl.mzstatic.com/image/thumb/Music/v4/cc/600x600bb.webp",
  });

  const withSingleQuotedMetaOnly = `
    <meta content='https://is4-ssl.mzstatic.com/image/thumb/Features/v4/dd/1200x630cw.png?foo=bar' property='og:image:secure_url'>
  `;
  assert.deepEqual(parseArtistPortrait(withSingleQuotedMetaOnly), {
    kind: "photo",
    url: "https://is4-ssl.mzstatic.com/image/thumb/Features/v4/dd/544x544cc.jpg",
    fallbackUrl:
      "https://is4-ssl.mzstatic.com/image/thumb/Features/v4/dd/544x544bb.jpg",
  });

  const withTwitterMeta = `
    <meta name="twitter:image" content="https://is5-ssl.mzstatic.com/image/thumb/Features/v4/ee/1200x630cw.png" />
  `;
  assert.deepEqual(parseArtistPortrait(withTwitterMeta), {
    kind: "photo",
    url: "https://is5-ssl.mzstatic.com/image/thumb/Features/v4/ee/544x544cc.jpg",
    fallbackUrl:
      "https://is5-ssl.mzstatic.com/image/thumb/Features/v4/ee/544x544bb.jpg",
  });

  const unsafeHosts = `
    <script type="application/ld+json">{ invalid json</script>
    <meta property="og:image" content="http://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg" />
    <meta property="og:image" content="https://evil.example.com/image/thumb/Music/100x100bb.jpg" />
    <meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/no-size.jpg" />
    <meta property="og:image" content="not-a-url" />
  `;
  assert.deepEqual(parseArtistPortrait(unsafeHosts), { kind: "none" });
});

test("fetchArtistPortraits skips fetching for empty or invalid artist IDs", async () => {
  let called = false;
  const fetchImpl = createMockFetch(async () => {
    called = true;
    return new Response("", { status: 200 });
  });

  assert.deepEqual(await fetchArtistPortraits([], { fetchImpl }), new Map());
  assert.deepEqual(
    await fetchArtistPortraits(["", "   ", "UC123", "123/456"], { fetchImpl }),
    new Map()
  );
  assert.equal(called, false);
});

test("fetchArtistPortraits deduplicates valid IDs, caps concurrency, and omits failed or missing portraits", async () => {
  const requestedUrls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const pendingReleases: Array<() => void> = [];

  const fetchImpl = createMockFetch(async (url) => {
    requestedUrls.push(url);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);

    await new Promise<void>((resolve) => {
      pendingReleases.push(resolve);
      if (pendingReleases.length >= 2 || requestedUrls.length === 5) {
        while (pendingReleases.length > 0) {
          const release = pendingReleases.shift();
          release?.();
        }
      }
    });

    inFlight -= 1;

    if (url.endsWith("/101")) {
      return new Response(
        '<meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Features/v4/101/1200x630cw.png" />',
        { status: 200 }
      );
    }
    if (url.endsWith("/102")) {
      return new Response(
        `<script type="application/ld+json">{"image":"https://is2-ssl.mzstatic.com/image/thumb/Features/v4/102/486x486bb.png"}</script>`,
        { status: 200 }
      );
    }
    if (url.endsWith("/103")) {
      return new Response("upstream error", { status: 503 });
    }
    if (url.endsWith("/104")) {
      throw new Error("network timeout");
    }
    return new Response("<html><head></head></html>", { status: 200 });
  });

  const portraits = await fetchArtistPortraits(
    ["101", " 101 ", "invalid", "102", "103", "104", "105", "102"],
    { fetchImpl, concurrency: 2 }
  );

  assert.deepEqual(requestedUrls, [
    "https://music.apple.com/us/artist/101",
    "https://music.apple.com/us/artist/102",
    "https://music.apple.com/us/artist/103",
    "https://music.apple.com/us/artist/104",
    "https://music.apple.com/us/artist/105",
  ]);
  assert.equal(maxInFlight, 2);
  assert.deepEqual(
    portraits,
    new Map([
      [
        "101",
        {
          kind: "photo",
          url: "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/101/544x544cc.jpg",
          fallbackUrl:
            "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/101/544x544bb.jpg",
        },
      ],
      [
        "102",
        {
          kind: "photo",
          url: "https://is2-ssl.mzstatic.com/image/thumb/Features/v4/102/544x544cc.jpg",
          fallbackUrl:
            "https://is2-ssl.mzstatic.com/image/thumb/Features/v4/102/486x486bb.png",
        },
      ],
    ])
  );
});

test("fetchArtistPortrait stops reading and cancels the stream after </head>", async () => {
  let chunksPulled = 0;
  let cancelled = false;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled === 1) {
          controller.enqueue(
            encoder.encode(
              '<html><head><meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/1200x630cw.png" /></he'
            )
          );
          return;
        }
        if (chunksPulled === 2) {
          controller.enqueue(encoder.encode("ad><body>ignored body"));
          return;
        }
        controller.enqueue(encoder.encode("<div>should never be read</div>"));
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 }
  );

  const portrait = await fetchArtistPortrait(
    "1504424880",
    createMockFetch(async () => new Response(body, { status: 200 }))
  );

  assert.deepEqual(portrait, {
    kind: "photo",
    url: "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/544x544cc.jpg",
    fallbackUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/544x544bb.jpg",
  });
  assert.equal(chunksPulled, 2);
  assert.equal(cancelled, true);
});

test("fetchArtistPortrait uses validated direct artistUrl and ignores unsafe URLs", async () => {
  const requested: string[] = [];
  const fetchImpl = createMockFetch(async (url) => {
    requested.push(url);
    return new Response(
      '<meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/1200x630cw.png" />',
      { status: 200 }
    );
  });

  await fetchArtistPortrait(
    "1504424880",
    fetchImpl,
    5_000,
    "https://music.apple.com/us/artist/laufey/1504424880"
  );
  await fetchArtistPortrait(
    "1504424880",
    fetchImpl,
    5_000,
    "https://evil.example.com/us/artist/laufey/1504424880"
  );

  assert.deepEqual(requested, [
    "https://music.apple.com/us/artist/laufey/1504424880",
    "https://music.apple.com/us/artist/1504424880",
  ]);
});

test("resolveArtistPortrait caches HTTP-200 missing portraits, skips caching errors, and coalesces concurrent fetches", async () => {
  const cache = createTtlCache<ArtistPortrait>({
    defaultTtlMs: 60_000,
    maxEntries: 10,
    filePath: null,
  });
  let noneCalls = 0;
  const noneFetch = createMockFetch(async () => {
    noneCalls += 1;
    return new Response("<html><head><title>Artist</title></head></html>", {
      status: 200,
    });
  });
  assert.deepEqual(
    await resolveArtistPortrait("201", { fetchImpl: noneFetch, cache }),
    { kind: "none" }
  );
  assert.deepEqual(
    await resolveArtistPortrait("201", { fetchImpl: noneFetch, cache }),
    { kind: "none" }
  );
  assert.equal(noneCalls, 1);

  let errorCalls = 0;
  const errorFetch = createMockFetch(async () => {
    errorCalls += 1;
    if (errorCalls === 1) {
      return new Response("boom", { status: 503 });
    }
    if (errorCalls === 2) {
      throw new Error("timeout");
    }
    return new Response(
      '<meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Features/v4/202/1200x630cw.png" />',
      { status: 200 }
    );
  });
  assert.deepEqual(
    await resolveArtistPortrait("202", { fetchImpl: errorFetch, cache }),
    { kind: "none" }
  );
  assert.deepEqual(
    await resolveArtistPortrait("202", { fetchImpl: errorFetch, cache }),
    { kind: "none" }
  );
  const recovered = await resolveArtistPortrait("202", {
    fetchImpl: errorFetch,
    cache,
  });
  assert.equal(recovered.kind, "photo");
  assert.equal(errorCalls, 3);

  let concurrentCalls = 0;
  let releaseFetch!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  const concurrentFetch = createMockFetch(async () => {
    concurrentCalls += 1;
    await gate;
    return new Response(
      '<meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Features/v4/203/1200x630cw.png" />',
      { status: 200 }
    );
  });
  const pending = Promise.all([
    resolveArtistPortrait("203", { fetchImpl: concurrentFetch, cache }),
    resolveArtistPortrait("203", { fetchImpl: concurrentFetch, cache }),
    resolveArtistPortrait("203", { fetchImpl: concurrentFetch, cache }),
  ]);
  await Promise.resolve();
  releaseFetch();
  const settled = await pending;
  assert.equal(concurrentCalls, 1);
  assert.ok(settled.every((item) => item.kind === "photo"));
});
