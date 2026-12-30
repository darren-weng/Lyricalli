import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import ejs from "ejs";
import type { ArtistDetail } from "../../api/artist";
import { createArtistHandler, type ArtistHandlerDeps } from "../artist";

const ARTIST_VIEW_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "frontend",
  "src",
  "html",
  "artist-page"
);

const SAMPLE_ARTIST: ArtistDetail = {
  browseId: "1504424880",
  name: "Laufey",
  image: {
    kind: "photo",
    url: "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/544x544cc.jpg",
    fallbackUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/aa/486x486bb.png",
  },
  albums: [
    {
      browseId: "1650319526",
      title: "A Matter of Time",
      year: "2026",
      thumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/544x544bb.jpg",
      fallbackThumbnailUrl:
        "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/100x100bb.jpg",
    },
    {
      browseId: "1700000001",
      title: "Bewitched",
      year: null,
      thumbnailUrl: "",
      fallbackThumbnailUrl: "",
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

async function startArtistServer(
  t: TestContext,
  deps: Omit<ArtistHandlerDeps, "viewPath">
): Promise<string> {
  const handler = createArtistHandler({
    ...deps,
    viewPath: ARTIST_VIEW_PATH,
  });

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method !== "GET" || !pathname.startsWith("/artist/")) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const browseId = decodeURIComponent(pathname.slice("/artist/".length));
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

test("GET /artist/:browseId renders portrait hero, blank subtitle, album grid links, and omits extra chrome", async (t) => {
  const baseUrl = await startArtistServer(t, {
    getArtist: async (browseId) => {
      assert.equal(browseId, "1504424880");
      return SAMPLE_ARTIST;
    },
  });

  const response = await fetch(`${baseUrl}/artist/1504424880`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /href="\/style\/search-header\.css"/);
  assert.match(html, /href="\/style\/artist-page\.css"/);
  assert.match(html, /src="\/script\/search-header\.js" defer/);
  assert.match(html, /src="\/script\/search-page\.js" defer/);
  assert.match(html, /class="brand" href="\/"/);
  assert.match(html, /<div class="art-wrap is-photo">/);
  assert.match(
    html,
    /<span class="artist-type">Artist<\/span>\s*<h1 class="artist-name">Laufey<\/h1>\s*<\/div>/
  );
  assert.match(html, /<h2 id="albums-heading" class="albums-heading">Albums<\/h2>/);
  assert.match(
    html,
    /<a class="album-card" href="\/album\/1650319526">/
  );
  assert.match(html, /<span class="album-card-title">A Matter of Time<\/span>/);
  assert.match(html, /<span class="album-card-year">2026<\/span>/);
  assert.match(html, /loading="lazy"/);
  assert.match(html, /<a class="album-card" href="\/album\/1700000001">/);
  assert.equal(html.includes("Following"), false);
  assert.equal(html.includes("Popular"), false);
  assert.equal(html.includes("Singles"), false);
  assert.equal(html.includes("Compilations"), false);
  assert.equal(html.includes("Appears On"), false);
  assert.equal(html.includes("play-fab"), false);
});

test("GET /artist/:browseId renders albumCover fallback without is-photo class", async (t) => {
  const baseUrl = await startArtistServer(t, {
    getArtist: async () => ({
      ...SAMPLE_ARTIST,
      image: {
        kind: "albumCover",
        url: "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/544x544bb.jpg",
        fallbackUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/100x100bb.jpg",
      },
    }),
  });

  const response = await fetch(`${baseUrl}/artist/1504424880`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(html.includes("is-photo"), false);
  assert.match(
    html,
    /<div class="artist-avatar">\s*<div class="art-wrap">\s*<img\s+src="https:\/\/is1-ssl\.mzstatic\.com\/image\/thumb\/Music\/v4\/aa\/544x544bb\.jpg"/
  );
});

test("GET /artist/:browseId renders initials without is-hidden and zero-album empty state", async (t) => {
  const baseUrl = await startArtistServer(t, {
    getArtist: async () => ({
      browseId: "1504424880",
      name: "Laufey",
      image: { kind: "none" },
      albums: [],
    }),
  });

  const response = await fetch(`${baseUrl}/artist/1504424880`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /<div class="art-fallback art-tone-\d+" aria-hidden="true">LA<\/div>/);
  assert.equal(html.includes("is-hidden"), false);
  assert.match(html, /No full-length albums listed\./);
  assert.match(html, /<a class="retry-btn" href="\/">Back to search<\/a>/);
});

test("GET /artist/:browseId escapes XSS in artist name and album title", async (t) => {
  const baseUrl = await startArtistServer(t, {
    getArtist: async () => ({
      browseId: "1504424880",
      name: '<script>alert("artist")</script>',
      image: { kind: "none" },
      albums: [
        {
          browseId: "1650319526",
          title: 'Bad "Album" <b>One</b>',
          year: "2026",
          thumbnailUrl: "",
          fallbackThumbnailUrl: "",
        },
      ],
    }),
  });

  const response = await fetch(`${baseUrl}/artist/1504424880`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(html.includes('<script>alert("artist")</script>'), false);
  assert.match(
    html,
    /&lt;script&gt;alert\(&#34;artist&#34;\)&lt;\/script&gt;/
  );
  assert.equal(html.includes("<b>One</b>"), false);
  assert.match(html, /Bad &#34;Album&#34; &lt;b&gt;One&lt;\/b&gt;/);
});

test("GET /artist/:browseId returns HTTP 400 and skips getArtist for invalid browseId", async (t) => {
  let called = false;
  const baseUrl = await startArtistServer(t, {
    getArtist: async () => {
      called = true;
      return SAMPLE_ARTIST;
    },
  });

  const response = await fetch(`${baseUrl}/artist/INVALID_ID`);
  const html = await response.text();

  assert.equal(response.status, 400);
  assert.equal(called, false);
  assert.match(html, /Artist not found\./);
  assert.match(html, /<a class="retry-btn" href="\/">Back to search<\/a>/);
});

test("GET /artist/:browseId returns HTTP 502 with generic message when getArtist fails", async (t) => {
  const originalConsoleError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalConsoleError;
  });

  const baseUrl = await startArtistServer(t, {
    getArtist: async () => {
      throw new Error("internal upstream secret-token stack");
    },
  });

  const response = await fetch(`${baseUrl}/artist/1504424880`);
  const html = await response.text();

  assert.equal(response.status, 502);
  assert.match(html, /This artist is temporarily unavailable\./);
  assert.match(html, /<a class="retry-btn" href="\/">Back to search<\/a>/);
  assert.equal(html.includes("secret-token"), false);
  assert.equal(html.includes("internal upstream"), false);
});
