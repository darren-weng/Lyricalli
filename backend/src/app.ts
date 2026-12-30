import http, { type IncomingMessage, type ServerResponse } from "http";
import path from "path";
import fs from "fs";
import zlib from "zlib";
import { flushMediaCaches, getLyrics, hasCachedLyrics } from "./api/lrclib";
import { browseCatalog } from "./api/search";
import { createBrowseCache } from "./api/browse-cache";
import { getDefaultCacheFile } from "./api/ttl-cache";
import {
  flushAlbumCache,
  getAlbum,
  hasCachedAlbum,
  isValidAlbumBrowseId,
} from "./api/album";
import {
  flushArtistCache,
  getArtist,
  hasCachedArtist,
  isValidArtistBrowseId,
} from "./api/artist";
import { defaultPortraitCache } from "./api/artist-portrait";
import {
  defaultSuggestCache,
  getSuggestions,
  hasCachedSuggestions,
  normalizeSuggestQuery,
} from "./api/suggest";
import {
  ConcurrencyLimitError,
  createConcurrencyGate,
  createRateLimiter,
  getClientIp,
  isAllowedSameOriginPost,
  parseTrustProxyMode,
  type ConcurrencyGate,
  type RateLimiter,
  type TrustProxyMode,
} from "./api/limits";
import { normalizeSongNameInput } from "./api/url-safety";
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
const SERVER_HEADERS_TIMEOUT_MS = 15_000;
const SERVER_REQUEST_TIMEOUT_MS = 30_000;
const SERVER_KEEP_ALIVE_TIMEOUT_MS = 5_000;

class FormBodyTooLargeError extends Error {
  constructor() {
    super("Request body too large");
    this.name = "FormBodyTooLargeError";
  }
}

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
const frontendRealDir = fs.realpathSync(frontendSrcDir);
const htmlDir = path.join(frontendSrcDir, "html");
const ALLOWED_STATIC_DIRS = new Set(["style", "script", "assets"]);
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://www.youtube.com https://s.ytimg.com",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "frame-src https://www.youtube.com",
  "img-src 'self' https://*.mzstatic.com https://*.googleusercontent.com https://*.ytimg.com https://*.ggpht.com",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

function applySecurityHeaders(res: ServerResponse, enableHsts: boolean): void {
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (enableHsts) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}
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

const MIN_COMPRESS_BYTES = 1024;
type ResponseEncoding = "br" | "gzip";

function isCompressibleContentType(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType.startsWith("application/javascript") ||
    contentType.startsWith("application/json") ||
    contentType.startsWith("image/svg+xml")
  );
}

function acceptsEncoding(acceptEncoding: string, target: ResponseEncoding): boolean {
  const parts = acceptEncoding.toLowerCase().split(",");
  for (const part of parts) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName?.trim();
    if (name !== target) continue;
    let quality = 1;
    for (const param of params) {
      const [k, v] = param.trim().split("=");
      if (k?.trim() === "q" && v !== undefined) {
        const parsed = Number(v.trim());
        if (Number.isFinite(parsed)) {
          quality = parsed;
        }
      }
    }
    return quality > 0;
  }
  return false;
}

function pickResponseEncoding(
  req: IncomingMessage,
  contentType: string,
  byteLength: number
): ResponseEncoding | null {
  if (byteLength < MIN_COMPRESS_BYTES || !isCompressibleContentType(contentType)) {
    return null;
  }
  const raw = req.headers["accept-encoding"];
  if (typeof raw !== "string") return null;
  if (acceptsEncoding(raw, "br")) return "br";
  if (acceptsEncoding(raw, "gzip")) return "gzip";
  return null;
}

function compressBody(body: Buffer, encoding: ResponseEncoding): Buffer {
  if (encoding === "br") {
    return zlib.brotliCompressSync(body, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    });
  }
  return zlib.gzipSync(body, { level: 6 });
}

function ifNoneMatchMatches(
  header: string | undefined,
  etag: string
): boolean {
  if (typeof header !== "string" || header.trim() === "") {
    return false;
  }
  return header
    .split(",")
    .map((entry) => entry.trim())
    .some((entry) => entry === "*" || entry === etag);
}

async function sendRenderedView(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  viewPath: string,
  locals: object,
  extraHeaders?: Record<string, string>
): Promise<void> {
  const filename = viewPath.endsWith(".ejs") ? viewPath : `${viewPath}.ejs`;
  const renderFile = await getEjsRenderFile();
  const html = await renderFile(filename, locals, {
    cache: true,
    filename,
  });
  if (res.headersSent) return;
  const rawBody = Buffer.from(html, "utf8");
  const contentType = "text/html; charset=utf-8";
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    ...extraHeaders,
  };
  let body: Buffer<ArrayBufferLike> = rawBody;
  if (rawBody.byteLength >= MIN_COMPRESS_BYTES) {
    headers.Vary = "Accept-Encoding";
    const encoding = pickResponseEncoding(req, contentType, rawBody.byteLength);
    if (encoding !== null) {
      body = compressBody(rawBody, encoding);
      headers["Content-Encoding"] = encoding;
    }
  }
  headers["Content-Length"] = String(body.byteLength);
  res.writeHead(statusCode, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendErrorPage(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  heading: string,
  message: string,
  extraHeaders?: Record<string, string>,
  onDone?: () => void
): void {
  sendRenderedView(
    req,
    res,
    statusCode,
    path.join(htmlDir, "error-page"),
    { heading, message },
    extraHeaders
  )
    .then(() => {
      if (onDone) onDone();
    })
    .catch((error: unknown) => {
      console.error("Error page render failed:", error);
      if (!res.headersSent) {
        res.writeHead(statusCode, {
          "Content-Type": "text/plain; charset=utf-8",
          ...extraHeaders,
        });
      }
      if (!res.writableEnded) {
        res.end(heading, onDone);
      } else if (onDone) {
        onDone();
      }
    });
}

function createResponseAdapter(
  req: IncomingMessage,
  res: ServerResponse,
  okHeaders?: Record<string, string>
): RenderableResponse {
  return {
    status(code: number) {
      return {
        render(view: string, locals: object) {
          const extra = code === 200 ? okHeaders : undefined;
          sendRenderedView(req, res, code, view, locals, extra).catch(
            (error: unknown) => {
              console.error("View render failed:", error);
              if (!res.headersSent) {
                res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
              }
              if (!res.writableEnded) {
                res.end("Internal Server Error");
              }
            }
          );
        },
      };
    },
  };
}

function isUrlEncodedFormContentType(req: IncomingMessage): boolean {
  const raw = req.headers["content-type"];
  if (typeof raw !== "string") {
    return false;
  }
  const mediaType = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/x-www-form-urlencoded";
}

function readFormBody(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_FORM_BODY_BYTES) {
        settled = true;
        req.pause();
        reject(new FormBodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      resolve(new URLSearchParams(raw));
    });
    req.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function tryServeStatic(
  req: IncomingMessage,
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
  const candidatePath = path.resolve(frontendSrcDir, relativePath);
  const rootPrefix = frontendSrcDir.endsWith(path.sep)
    ? frontendSrcDir
    : `${frontendSrcDir}${path.sep}`;
  if (!candidatePath.startsWith(rootPrefix)) {
    return false;
  }

  let filePath: string;
  try {
    filePath = fs.realpathSync(candidatePath);
  } catch {
    return false;
  }
  const relFromRealRoot = path.relative(frontendRealDir, filePath);
  if (
    relFromRealRoot === "" ||
    relFromRealRoot.startsWith("..") ||
    path.isAbsolute(relFromRealRoot)
  ) {
    return false;
  }
  const topDir = relFromRealRoot.split(path.sep)[0] ?? "";
  if (!ALLOWED_STATIC_DIRS.has(topDir)) {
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
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const compressible =
    stat.size >= MIN_COMPRESS_BYTES && isCompressibleContentType(contentType);

  if (ifNoneMatchMatches(req.headers["if-none-match"], etag)) {
    const headers: Record<string, string> = {
      ETag: etag,
      "Cache-Control": "public, max-age=3600",
    };
    if (compressible) {
      headers.Vary = "Accept-Encoding";
    }
    res.writeHead(304, headers);
    res.end();
    return true;
  }

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=3600",
    ETag: etag,
  };
  if (compressible) {
    headers.Vary = "Accept-Encoding";
  }

  if (method === "HEAD") {
    headers["Content-Length"] = String(stat.size);
    res.writeHead(200, headers);
    res.end();
    return true;
  }

  const encoding = pickResponseEncoding(req, contentType, stat.size);
  if (encoding !== null) {
    fs.readFile(filePath, (error, raw) => {
      if (error) {
        console.error("Static file read failed:", error);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      if (res.headersSent) return;
      const compressed = compressBody(raw, encoding);
      res.writeHead(200, {
        ...headers,
        "Content-Encoding": encoding,
        "Content-Length": String(compressed.byteLength),
      });
      res.end(compressed);
    });
    return true;
  }

  headers["Content-Length"] = String(stat.size);
  res.writeHead(200, headers);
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

const ONE_MINUTE_MS = 60_000;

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

export interface CreateAppServerOptions {
  trustProxyMode?: TrustProxyMode;
  enableHsts?: boolean;
  playHitLimiter?: RateLimiter;
  playMissLimiter?: RateLimiter;
  suggestHitLimiter?: RateLimiter;
  suggestMissLimiter?: RateLimiter;
  catalogMissLimiter?: RateLimiter;
  upstreamMissGate?: ConcurrencyGate;
  getLyricsImpl?: typeof getLyrics;
  hasCachedLyricsImpl?: typeof hasCachedLyrics;
  getSuggestionsImpl?: typeof getSuggestions;
  hasCachedSuggestionsImpl?: typeof hasCachedSuggestions;
  getAlbumImpl?: typeof getAlbum;
  hasCachedAlbumImpl?: typeof hasCachedAlbum;
  getArtistImpl?: typeof getArtist;
  hasCachedArtistImpl?: typeof hasCachedArtist;
}

function writeSuggestRateLimited(
  req: IncomingMessage,
  res: ServerResponse,
  rawQuery: string,
  retryAfterSec: number
): void {
  if (res.headersSent) return;
  const body = Buffer.from(
    JSON.stringify({
      query: normalizeSuggestQuery(rawQuery),
      artists: [],
      albums: [],
      songs: [],
      degraded: true,
    }),
    "utf8"
  );
  res.writeHead(429, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.byteLength),
    "Cache-Control": "no-store",
    "Retry-After": String(retryAfterSec),
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function createRequestHandler(
  options: CreateAppServerOptions = {}
): (req: IncomingMessage, res: ServerResponse) => void {
  const trustProxyMode =
    options.trustProxyMode ?? parseTrustProxyMode(process.env.TRUST_PROXY);
  const enableHsts =
    options.enableHsts ??
    (process.env.ENABLE_HSTS === "1" ||
      process.env.ENABLE_HSTS?.toLowerCase() === "true");
  const playHitLimiter =
    options.playHitLimiter ??
    createRateLimiter({ windowMs: ONE_MINUTE_MS, max: 60 });
  const playMissLimiter =
    options.playMissLimiter ??
    createRateLimiter({ windowMs: ONE_MINUTE_MS, max: 12 });
  const suggestHitLimiter =
    options.suggestHitLimiter ??
    createRateLimiter({ windowMs: ONE_MINUTE_MS, max: 120 });
  const suggestMissLimiter =
    options.suggestMissLimiter ??
    createRateLimiter({ windowMs: ONE_MINUTE_MS, max: 30 });
  const catalogMissLimiter =
    options.catalogMissLimiter ??
    createRateLimiter({ windowMs: ONE_MINUTE_MS, max: 30 });
  const upstreamMissGate =
    options.upstreamMissGate ?? createConcurrencyGate(12);

  const getLyricsFn = options.getLyricsImpl ?? getLyrics;
  const hasCachedLyricsFn = options.hasCachedLyricsImpl ?? hasCachedLyrics;
  const getSuggestionsFn = options.getSuggestionsImpl ?? getSuggestions;
  const hasCachedSuggestionsFn =
    options.hasCachedSuggestionsImpl ?? hasCachedSuggestions;
  const getAlbumFn = options.getAlbumImpl ?? getAlbum;
  const hasCachedAlbumFn = options.hasCachedAlbumImpl ?? hasCachedAlbum;
  const getArtistFn = options.getArtistImpl ?? getArtist;
  const hasCachedArtistFn = options.hasCachedArtistImpl ?? hasCachedArtist;

  const activeAlbumHandler = options.getAlbumImpl
    ? createAlbumHandler({
        getAlbum: getAlbumFn,
        viewPath: path.join(htmlDir, "album-page"),
      })
    : albumHandler;
  const activeArtistHandler = options.getArtistImpl
    ? createArtistHandler({
        getArtist: getArtistFn,
        viewPath: path.join(htmlDir, "artist-page"),
      })
    : artistHandler;
  const activeSuggestHandler = options.getSuggestionsImpl
    ? createSuggestHandler({ getSuggestions: getSuggestionsFn })
    : suggestHandler;

  return function handleRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): void {
    applySecurityHeaders(res, enableHsts);
    const method = req.method ?? "GET";
    const pathname = extractPathname(req.url);
    const clientIp = getClientIp(req, trustProxyMode);

    if (method === "GET" || method === "HEAD") {
      if (pathname === "/" || pathname === "/search") {
        void searchHandler(
          { params: {} },
          createResponseAdapter(req, res, {
            "Cache-Control": "private, max-age=60",
          })
        );
        return;
      }

      if (pathname === "/api/suggest") {
        const q = extractQueryParam(req.url, "q");
        const isHit = hasCachedSuggestionsFn(q);
        const decision = isHit
          ? suggestHitLimiter.check(clientIp)
          : suggestMissLimiter.check(clientIp);
        if (!decision.allowed) {
          writeSuggestRateLimited(req, res, q, decision.retryAfterSec);
          return;
        }
        if (isHit) {
          void activeSuggestHandler({ method, params: { q } }, res);
          return;
        }
        const release = upstreamMissGate.tryAcquire();
        if (release === null) {
          writeSuggestRateLimited(req, res, q, 5);
          return;
        }
        void activeSuggestHandler({ method, params: { q } }, res).finally(
          release
        );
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
          if (isValidAlbumBrowseId(browseId) && !hasCachedAlbumFn(browseId)) {
            const decision = catalogMissLimiter.check(clientIp);
            if (!decision.allowed) {
              sendErrorPage(
                req,
                res,
                429,
                "Too many requests.",
                "Please wait a moment before opening another album.",
                { "Retry-After": String(decision.retryAfterSec) }
              );
              return;
            }
            const release = upstreamMissGate.tryAcquire();
            if (release === null) {
              sendErrorPage(
                req,
                res,
                429,
                "Server is busy.",
                "Please wait a moment and try again.",
                { "Retry-After": "5" }
              );
              return;
            }
            void activeAlbumHandler(
              { params: { browseId } },
              createResponseAdapter(req, res)
            ).finally(release);
            return;
          }
          void activeAlbumHandler(
            { params: { browseId } },
            createResponseAdapter(req, res)
          );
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
          if (isValidArtistBrowseId(browseId) && !hasCachedArtistFn(browseId)) {
            const decision = catalogMissLimiter.check(clientIp);
            if (!decision.allowed) {
              sendErrorPage(
                req,
                res,
                429,
                "Too many requests.",
                "Please wait a moment before opening another artist.",
                { "Retry-After": String(decision.retryAfterSec) }
              );
              return;
            }
            const release = upstreamMissGate.tryAcquire();
            if (release === null) {
              sendErrorPage(
                req,
                res,
                429,
                "Server is busy.",
                "Please wait a moment and try again.",
                { "Retry-After": "5" }
              );
              return;
            }
            void activeArtistHandler(
              { params: { browseId } },
              createResponseAdapter(req, res)
            ).finally(release);
            return;
          }
          void activeArtistHandler(
            { params: { browseId } },
            createResponseAdapter(req, res)
          );
          return;
        }
      }

      if (tryServeStatic(req, method, pathname, res)) {
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    if (method === "POST" && pathname === "/play") {
      if (!isAllowedSameOriginPost(req.headers)) {
        sendErrorPage(
          req,
          res,
          403,
          "Forbidden request.",
          "Start songs directly from Lyricalli."
        );
        return;
      }

      if (!isUrlEncodedFormContentType(req)) {
        const decision = playHitLimiter.check(clientIp);
        if (!decision.allowed) {
          sendErrorPage(
            req,
            res,
            429,
            "Too many requests.",
            "Please wait a moment and try again.",
            { "Retry-After": String(decision.retryAfterSec) }
          );
          return;
        }
        sendErrorPage(
          req,
          res,
          415,
          "Unsupported form submission.",
          "Use the search bar or pick a song card to play a track."
        );
        return;
      }

      readFormBody(req)
        .then(async (params) => {
          const validation = normalizeSongNameInput(
            params.get("songName") ?? ""
          );
          if (!validation.ok) {
            const decision = playHitLimiter.check(clientIp);
            if (!decision.allowed) {
              sendErrorPage(
                req,
                res,
                429,
                "Too many requests.",
                "Please wait a moment and try again.",
                { "Retry-After": String(decision.retryAfterSec) }
              );
              return;
            }
            const message =
              validation.reason === "too_long"
                ? "That song query is too long. Try a shorter title and artist."
                : "Enter a valid song name to play.";
            sendErrorPage(req, res, 400, "Invalid song request.", message);
            return;
          }

          const isHit = hasCachedLyricsFn(validation.value);
          const decision = isHit
            ? playHitLimiter.check(clientIp)
            : playMissLimiter.check(clientIp);
          if (!decision.allowed) {
            sendErrorPage(
              req,
              res,
              429,
              "Too many requests.",
              "Please wait a moment before loading another song.",
              { "Retry-After": String(decision.retryAfterSec) }
            );
            return;
          }

          const result = await getLyricsFn(validation.value);
          await sendRenderedView(req, res, 200, path.join(htmlDir, "play"), {
            lyricsData: result.lyrics,
            ytUrl: result.youtubeUrl,
            thumbnailUrl: result.thumbnailUrl,
          });
        })
        .catch((error: unknown) => {
          if (error instanceof FormBodyTooLargeError) {
            sendErrorPage(
              req,
              res,
              413,
              "Request too large.",
              "That request exceeded the maximum allowed size.",
              { Connection: "close" },
              () => req.destroy()
            );
            return;
          }
          if (error instanceof ConcurrencyLimitError) {
            sendErrorPage(
              req,
              res,
              429,
              "Server is busy.",
              "Too many songs are loading right now. Try again in a moment.",
              { "Retry-After": "5" }
            );
            return;
          }
          console.error("Error retrieving lyrics:", error);
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          }
          if (!res.writableEnded) {
            res.end("Error retrieving song lyrics");
          }
        });
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  };
}

export function createAppServer(options?: CreateAppServerOptions): http.Server {
  const httpServer = http.createServer(createRequestHandler(options));
  httpServer.headersTimeout = SERVER_HEADERS_TIMEOUT_MS;
  httpServer.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
  httpServer.keepAliveTimeout = SERVER_KEEP_ALIVE_TIMEOUT_MS;
  return httpServer;
}

const server = createAppServer();
export { server };

function flushAllCaches(): void {
  flushAlbumCache();
  flushArtistCache();
  flushMediaCaches();
  defaultSuggestCache.flushSync();
  defaultPortraitCache.flushSync();
}

if (process.env.NODE_ENV !== "test") {
  const onShutdown = () => {
    flushAllCaches();
    server.closeIdleConnections?.();
    server.close(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", onShutdown);
  process.once("SIGTERM", onShutdown);

  server.listen(port, () => {
    console.log("App listening on port " + port);
    browseCache.warm();
  });
}

export default server;
