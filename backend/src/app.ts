import http, { type IncomingMessage, type ServerResponse } from "http";
import path from "path";
import fs from "fs";
import { getLyrics } from "./api/lrclib";
import { browseCatalog } from "./api/search";
import { createBrowseCache } from "./api/browse-cache";
import { getDefaultCacheFile } from "./api/ttl-cache";
import { getAlbum } from "./api/album";
import { getArtist } from "./api/artist";
import { getSuggestions } from "./api/suggest";
import { createAlbumHandler } from "./routes/album";
import { createArtistHandler } from "./routes/artist";
import { createSuggestHandler } from "./routes/suggest";
import {
  createSearchHandler,
  type RenderableResponse,
} from "./routes/search";

function loadEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  try {
    process.loadEnvFile(envPath);
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return;
    }
    throw error;
  }
}

loadEnvIfPresent();

const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const MAX_FORM_BODY_BYTES = 64 * 1024;

function findFrontendDir(): string {
  const candidates = [
    path.join(__dirname, "..", "..", "frontend", "src"),
    path.join(__dirname, "..", "frontend", "src"),
    path.resolve(process.cwd(), "frontend", "src"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return path.resolve(process.cwd(), "frontend", "src");
}

const frontendSrcDir = path.resolve(findFrontendDir());
const htmlDir = path.join(frontendSrcDir, "html");
const browseCache = createBrowseCache(() => browseCatalog(25), {
  filePath: getDefaultCacheFile("browse.json"),
});

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

type EjsRenderFile = (
  filename: string,
  data: object,
  options: { cache: boolean; filename: string }
) => Promise<string>;

let ejsRenderFilePromise: Promise<EjsRenderFile> | null = null;

function getEjsRenderFile(): Promise<EjsRenderFile> {
  if (ejsRenderFilePromise !== null) {
    return ejsRenderFilePromise;
  }
  ejsRenderFilePromise = import("ejs").then((mod) => {
    const candidate: unknown =
      typeof mod.renderFile === "function"
        ? mod.renderFile
        : typeof mod.default?.renderFile === "function"
          ? mod.default.renderFile
          : null;
    if (candidate === null) {
      throw new Error("Failed to load ejs.renderFile");
    }
    return candidate as EjsRenderFile;
  });
  return ejsRenderFilePromise;
}

async function sendRenderedView(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  viewPath: string,
  locals: object
): Promise<void> {
  const filename = viewPath.endsWith(".ejs") ? viewPath : `${viewPath}.ejs`;
  const renderFile = await getEjsRenderFile();
  const html = await renderFile(filename, locals, {
    cache: true,
    filename,
  });
  if (res.headersSent) return;
  const body = Buffer.from(html, "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(body.byteLength),
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function createResponseAdapter(
  req: IncomingMessage,
  res: ServerResponse
): RenderableResponse {
  return {
    status(code: number) {
      return {
        render(view: string, locals: object) {
          sendRenderedView(req, res, code, view, locals).catch((error: unknown) => {
            console.error("View render failed:", error);
            if (!res.headersSent) {
              res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
            }
            res.end("Internal Server Error");
          });
        },
      };
    },
  };
}

function readFormBody(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_FORM_BODY_BYTES) {
        req.destroy();
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      resolve(new URLSearchParams(raw));
    });
    req.on("error", reject);
  });
}

function tryServeStatic(
  method: string,
  pathname: string,
  res: ServerResponse
): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return true;
  }
  if (decoded.includes("\0")) {
    return false;
  }
  const relativePath = decoded.replace(/^\/+/, "");
  if (relativePath === "") {
    return false;
  }
  const filePath = path.resolve(frontendSrcDir, relativePath);
  const rootPrefix = frontendSrcDir.endsWith(path.sep)
    ? frontendSrcDir
    : `${frontendSrcDir}${path.sep}`;
  if (!filePath.startsWith(rootPrefix)) {
    return false;
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) {
    return false;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(stat.size),
    "Cache-Control": "public, max-age=3600",
  });
  if (method === "HEAD") {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on("error", (error: unknown) => {
    console.error("Static file read failed:", error);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end();
  });
  res.on("close", () => {
    stream.destroy();
  });
  stream.pipe(res);
  return true;
}

const searchHandler = createSearchHandler({
  getBrowseSnapshot: () => browseCache.getSnapshot(),
  viewPath: path.join(htmlDir, "search-page"),
});

const albumHandler = createAlbumHandler({
  getAlbum,
  viewPath: path.join(htmlDir, "album-page"),
});

const artistHandler = createArtistHandler({
  getArtist,
  viewPath: path.join(htmlDir, "artist-page"),
});

const suggestHandler = createSuggestHandler({
  getSuggestions,
});

function extractPathname(rawUrl: string | undefined): string {
  const value = rawUrl ?? "/";
  const queryIndex = value.indexOf("?");
  return queryIndex === -1 ? value : value.slice(0, queryIndex);
}

function extractQueryParam(rawUrl: string | undefined, key: string): string {
  try {
    return new URL(rawUrl ?? "/", "http://localhost").searchParams.get(key) ?? "";
  } catch {
    return "";
  }
}

function handleRequest(req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? "GET";
  const pathname = extractPathname(req.url);

  if (method === "GET" || method === "HEAD") {
    if (pathname === "/" || pathname === "/search") {
      void searchHandler({ params: {} }, createResponseAdapter(req, res));
      return;
    }

    if (pathname === "/api/suggest") {
      const q = extractQueryParam(req.url, "q");
      void suggestHandler({ method, params: { q } }, res);
      return;
    }

    if (pathname.startsWith("/album/")) {
      const rawSegment = pathname.slice("/album/".length);
      const segment = rawSegment.endsWith("/")
        ? rawSegment.slice(0, -1)
        : rawSegment;
      if (segment !== "" && !segment.includes("/")) {
        let browseId = "";
        try {
          browseId = decodeURIComponent(segment);
        } catch {
          browseId = "";
        }
        void albumHandler({ params: { browseId } }, createResponseAdapter(req, res));
        return;
      }
    }

    if (pathname.startsWith("/artist/")) {
      const rawSegment = pathname.slice("/artist/".length);
      const segment = rawSegment.endsWith("/")
        ? rawSegment.slice(0, -1)
        : rawSegment;
      if (segment !== "" && !segment.includes("/")) {
        let browseId = "";
        try {
          browseId = decodeURIComponent(segment);
        } catch {
          browseId = "";
        }
        void artistHandler(
          { params: { browseId } },
          createResponseAdapter(req, res)
        );
        return;
      }
    }

    if (tryServeStatic(method, pathname, res)) {
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  if (method === "POST" && pathname === "/play") {
    readFormBody(req)
      .then((params) => {
        const songName = params.get("songName") ?? "";
        return getLyrics(songName);
      })
      .then((result) =>
        sendRenderedView(req, res, 200, path.join(htmlDir, "play"), {
          lyricsData: result.lyrics,
          ytUrl: result.youtubeUrl,
          thumbnailUrl: result.thumbnailUrl,
        })
      )
      .catch((error: unknown) => {
        console.error("Error retrieving lyrics:", error);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end("Error retrieving song lyrics");
      });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
}

export function createAppServer(): http.Server {
  return http.createServer(handleRequest);
}

const server = createAppServer();
export { server };

if (process.env.NODE_ENV !== "test") {
  server.listen(port, () => {
    console.log("App listening on port " + port);
    browseCache.warm();
  });
}

export default server;
