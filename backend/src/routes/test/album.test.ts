import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import ejs from "ejs";
import type { AlbumDetail } from "../../api/album";
import { createAlbumHandler, type AlbumHandlerDeps } from "../album";

const ALBUM_VIEW_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "frontend",
  "src",
  "html",
  "album-page"
);

const SAMPLE_EP: AlbumDetail = {
  browseId: "6842594048",
  title: "Typical of Me",
  type: "EP",
  artist: "Laufey",
  artistId: "1504424880",
  year: "2021",
  thumbnailUrl:
    "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/ep/544x544bb.jpg",
  fallbackThumbnailUrl:
    "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/ep/100x100bb.jpg",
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
      title: "Regional Bonus",
      artist: "Laufey",
      isExplicit: false,
      duration: "3:04",
      playQuery: { kind: "unavailable" },
    },
  ],
};

function isAddressInfo(value: unknown): value is AddressInfo {
  return (
    typeof value === "object" &&
    value !== null &&
    "port" in value &&
    typeof value.port === "number"
  );
}

async function startAlbumServer(
  t: TestContext,
  deps: Omit<AlbumHandlerDeps, "viewPath">
): Promise<string> {
  const handler = createAlbumHandler({
    ...deps,
    viewPath: ALBUM_VIEW_PATH,
  });

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method !== "GET" || !pathname.startsWith("/album/")) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const browseId = decodeURIComponent(pathname.slice("/album/".length));
    void handler(
      { params: { browseId } },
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

test("GET /album/:browseId renders EP metadata, explicit badge, playable forms, and unavailable row", async (t) => {
  const baseUrl = await startAlbumServer(t, {
    getAlbum: async (browseId) => {
      assert.equal(browseId, "6842594048");
      return SAMPLE_EP;
    },
  });

  const response = await fetch(`${baseUrl}/album/6842594048`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /href="\/style\/search-header\.css"/);
  assert.match(html, /href="\/style\/album-page\.css"/);
  assert.match(html, /src="\/script\/search-page\.js" defer/);
  assert.match(html, /<span class="album-type">EP<\/span>/);
  assert.match(html, /<h1 class="album-title">Typical of Me<\/h1>/);
  assert.match(
    html,
    /<a class="album-meta-artist album-artist-link" href="\/artist\/1504424880">Laufey<\/a><span class="album-meta-sep" aria-hidden="true">&bull;<\/span><span>2021<\/span><span class="album-meta-sep" aria-hidden="true">&bull;<\/span><span>3 songs<\/span>/
  );
  assert.equal(html.includes("5:34"), false);
  assert.equal(html.includes("lyricalli-about"), false);
  assert.equal(html.includes("play-fab"), false);
  assert.equal(html.includes("Shuffle"), false);

  const explicitBadges = html.match(
    /<span class="explicit-badge" role="img" aria-label="Explicit">E<\/span>/g
  );
  assert.equal(explicitBadges?.length, 1);

  const playForms = html.match(/<form method="POST" action="\/play">/g);
  assert.equal(playForms?.length, 2);
  assert.match(html, /value="Clockwork Laufey"/);
  assert.match(html, /value="Silver Lining Laufey"/);
  assert.match(html, /<span class="track-dur"><\/span>/);
  assert.match(
    html,
    /<div class="track-row is-unavailable" aria-disabled="true">/
  );
  assert.equal(html.includes('value="Regional Bonus Laufey"'), false);
});

test("GET /album/:browseId renders Single singular count, omits missing metadata bullets, and escapes XSS", async (t) => {
  const album: AlbumDetail = {
    browseId: "1650319526",
    title: '<script>alert("title")</script>',
    type: "Single",
    artist: "",
    artistId: null,
    year: null,
    thumbnailUrl: "",
    fallbackThumbnailUrl: "",
    tracks: [
      {
        trackNumber: 1,
        title: 'Bad "Track" <b>One</b>',
        artist: "",
        isExplicit: false,
        duration: "2:49",
        playQuery: {
          kind: "playable",
          songName: 'Bad "Track" <b>One</b>',
        },
      },
    ],
  };

  const baseUrl = await startAlbumServer(t, {
    getAlbum: async () => album,
  });

  const response = await fetch(`${baseUrl}/album/1650319526`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /<span class="album-type">Single<\/span>/);
  assert.match(
    html,
    /<div class="album-meta-line"><span>1 song<\/span><\/div>/
  );
  assert.equal(html.includes("&bull;"), false);
  assert.equal(html.includes('<script>alert("title")</script>'), false);
  assert.match(
    html,
    /&lt;script&gt;alert\(&#34;title&#34;\)&lt;\/script&gt;/
  );
  assert.equal(html.includes("<b>One</b>"), false);
  assert.match(
    html,
    /value="Bad &#34;Track&#34; &lt;b&gt;One&lt;\/b&gt;"/
  );
  assert.match(html, /<div class="art-fallback art-tone-\d+" aria-hidden="true">/);
  assert.equal(html.includes("is-hidden"), false);
});

test("GET /album/:browseId renders a plain span when artist name is present without artistId", async (t) => {
  const baseUrl = await startAlbumServer(t, {
    getAlbum: async () => ({
      ...SAMPLE_EP,
      artistId: null,
    }),
  });

  const response = await fetch(`${baseUrl}/album/6842594048`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /<span class="album-meta-artist">Laufey<\/span>/);
  assert.equal(html.includes('href="/artist/'), false);
});

test("GET /album/:browseId returns HTTP 400 and skips getAlbum for invalid browseId", async (t) => {
  let called = false;
  const baseUrl = await startAlbumServer(t, {
    getAlbum: async () => {
      called = true;
      return SAMPLE_EP;
    },
  });

  const response = await fetch(`${baseUrl}/album/INVALID_ID`);
  const html = await response.text();

  assert.equal(response.status, 400);
  assert.equal(called, false);
  assert.match(html, /Album not found\./);
  assert.match(html, /<a class="retry-btn" href="\/">Back to search<\/a>/);
});

test("GET /album/:browseId returns HTTP 502 with generic message when getAlbum fails", async (t) => {
  const originalConsoleError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalConsoleError;
  });

  const baseUrl = await startAlbumServer(t, {
    getAlbum: async () => {
      throw new Error("internal upstream secret-token stack");
    },
  });

  const response = await fetch(`${baseUrl}/album/6842594048`);
  const html = await response.text();

  assert.equal(response.status, 502);
  assert.match(html, /This album is temporarily unavailable\./);
  assert.match(html, /<a class="retry-btn" href="\/">Back to search<\/a>/);
  assert.equal(html.includes("secret-token"), false);
  assert.equal(html.includes("internal upstream"), false);
});
