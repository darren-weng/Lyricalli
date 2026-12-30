import http2 from "http2";
import zlib from "zlib";

interface PooledSession {
  session: http2.ClientHttp2Session;
  activeStreams: number;
}

const nativeFetch = globalThis.fetch;
const sessions = new Map<string, PooledSession>();
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const MAX_RESPONSE_BODY_BYTES = 5 * 1024 * 1024;
const ALLOWED_UPSTREAM_HOSTS = new Set([
  "rss.marketingtools.apple.com",
  "itunes.apple.com",
  "music.apple.com",
  "lrclib.net",
]);

export function isAllowedUpstreamRedirect(nextUrl: URL): boolean {
  return (
    nextUrl.protocol === "https:" &&
    ALLOWED_UPSTREAM_HOSTS.has(nextUrl.hostname.toLowerCase())
  );
}

export function exceedsByteLimit(
  currentBytes: number,
  chunkBytes: number,
  limitBytes = MAX_RESPONSE_BODY_BYTES
): boolean {
  return currentBytes + chunkBytes > limitBytes;
}

function dropSession(origin: string, entry: PooledSession): void {
  if (sessions.get(origin) === entry) {
    sessions.delete(origin);
  }
}

function getOrCreateSession(origin: string): PooledSession {
  const existing = sessions.get(origin);
  if (existing && !existing.session.closed && !existing.session.destroyed) {
    return existing;
  }
  const session = http2.connect(origin);
  session.unref();
  const entry: PooledSession = { session, activeStreams: 0 };
  session.on("close", () => dropSession(origin, entry));
  session.on("error", () => dropSession(origin, entry));
  session.on("goaway", () => dropSession(origin, entry));
  sessions.set(origin, entry);
  return entry;
}

function acquireStream(entry: PooledSession): () => void {
  if (entry.activeStreams === 0 && !entry.session.destroyed) {
    entry.session.ref();
  }
  entry.activeStreams += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.activeStreams = Math.max(0, entry.activeStreams - 1);
    if (entry.activeStreams === 0 && !entry.session.destroyed) {
      entry.session.unref();
    }
  };
}

export function preconnectOrigin(origin: string): void {
  if (globalThis.fetch !== nativeFetch) {
    return;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:") return;
    getOrCreateSession(parsed.origin);
  } catch {
    // Ignore malformed origins during opportunistic preconnect.
  }
}

export function closeAllHttp2Sessions(): void {
  for (const entry of sessions.values()) {
    if (!entry.session.destroyed) {
      entry.session.destroy();
    }
  }
  sessions.clear();
}

function toHeaderRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const normalized = new Headers(headers);
  normalized.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower !== "host" && lower !== "connection" && lower !== "content-length") {
      out[lower] = value;
    }
  });
  return out;
}

const SENSITIVE_REDIRECT_HEADERS = new Set([
  "authorization",
  "cookie",
  "lrclib-api-key",
  "lrclib-app-id",
]);

function stripCrossOriginHeaders(
  init: RequestInit | undefined
): RequestInit | undefined {
  if (!init?.headers) return init;
  const cleaned = new Headers(init.headers);
  for (const key of SENSITIVE_REDIRECT_HEADERS) {
    cleaned.delete(key);
  }
  return { ...init, headers: cleaned };
}

function createDecompressStream(
  encoding: string
): zlib.Gunzip | zlib.BrotliDecompress | zlib.Inflate | null {
  const lower = encoding.trim().toLowerCase();
  if (lower === "br") return zlib.createBrotliDecompress();
  if (lower === "gzip" || lower === "x-gzip") return zlib.createGunzip();
  if (lower === "deflate") return zlib.createInflate();
  return null;
}

function requestHttp2(
  url: URL,
  init: RequestInit | undefined,
  redirectCount: number
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const signal = init?.signal ?? undefined;
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new Error("Request aborted"));
  }

  let poolEntry: PooledSession;
  try {
    poolEntry = getOrCreateSession(url.origin);
  } catch {
    return nativeFetch(url, init);
  }

  const reqHeaders: http2.OutgoingHttpHeaders = {
    ":method": method,
    ":path": `${url.pathname}${url.search}`,
    "accept-encoding": "br, gzip, deflate",
    ...toHeaderRecord(init?.headers),
  };

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let req: http2.ClientHttp2Stream;
    try {
      req = poolEntry.session.request(reqHeaders);
    } catch {
      dropSession(url.origin, poolEntry);
      nativeFetch(url, init).then(resolve, reject);
      return;
    }

    const releaseStream = acquireStream(poolEntry);

    const cleanupAbort = () => {
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const finishStream = () => {
      cleanupAbort();
      releaseStream();
    };

    const onAbort = signal
      ? () => {
          finishStream();
          req.close(http2.constants.NGHTTP2_CANCEL);
          if (!settled) {
            settled = true;
            reject(signal.reason ?? new Error("Request aborted"));
          }
        }
      : null;

    if (signal && onAbort) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    let reqEnded = false;
    let streamEnded = false;
    let onStreamFailure: ((err: Error) => void) | null = null;

    req.on("end", () => {
      reqEnded = true;
    });

    req.on("error", (err: Error) => {
      finishStream();
      if (!settled) {
        settled = true;
        dropSession(url.origin, poolEntry);
        nativeFetch(url, init).then(resolve, reject);
        return;
      }
      if (!streamEnded && onStreamFailure) {
        onStreamFailure(err);
      }
    });

    req.on("close", () => {
      releaseStream();
      if (settled && !reqEnded && !streamEnded && onStreamFailure) {
        onStreamFailure(new Error("HTTP/2 stream closed before end"));
      }
    });

    req.on("response", (rawHeaders) => {
      if (settled) return;
      const status =
        typeof rawHeaders[":status"] === "number" ? rawHeaders[":status"] : 0;
      const locationHeader = rawHeaders.location;
      const location =
        typeof locationHeader === "string"
          ? locationHeader
          : Array.isArray(locationHeader)
            ? locationHeader[0]
            : undefined;

      if (REDIRECT_STATUSES.has(status) && location && redirectCount < MAX_REDIRECTS) {
        settled = true;
        streamEnded = true;
        finishStream();
        req.close(http2.constants.NGHTTP2_CANCEL);
        try {
          const nextUrl = new URL(location, url);
          if (!isAllowedUpstreamRedirect(nextUrl)) {
            reject(
              new Error(`Blocked upstream redirect to ${nextUrl.origin}`)
            );
            return;
          }
          const nextInit =
            nextUrl.origin === url.origin ? init : stripCrossOriginHeaders(init);
          requestHttp2(nextUrl, nextInit, redirectCount + 1).then(resolve, reject);
        } catch (err) {
          reject(err);
        }
        return;
      }

      const responseHeaders = new Headers();
      let contentEncoding = "";
      for (const [key, value] of Object.entries(rawHeaders)) {
        if (key.startsWith(":") || value === undefined) continue;
        const lower = key.toLowerCase();
        if (lower === "content-encoding") {
          contentEncoding = Array.isArray(value) ? value.join(", ") : String(value);
          continue;
        }
        if (lower === "content-length" && rawHeaders["content-encoding"]) {
          continue;
        }
        if (Array.isArray(value)) {
          for (const item of value) {
            responseHeaders.append(key, String(item));
          }
        } else {
          responseHeaders.append(key, String(value));
        }
      }

      const decompressor =
        status === 204 || status === 304 || method === "HEAD"
          ? null
          : createDecompressStream(contentEncoding);
      if (decompressor === null && contentEncoding !== "") {
        responseHeaders.set("content-encoding", contentEncoding);
      }
      const sourceStream = decompressor ? req.pipe(decompressor) : req;

      const webStream =
        status === 204 || status === 304 || method === "HEAD"
          ? null
          : new ReadableStream<Uint8Array>({
              start(controller) {
                let receivedBytes = 0;
                onStreamFailure = (err: Error) => {
                  if (streamEnded) return;
                  streamEnded = true;
                  finishStream();
                  if (decompressor) {
                    req.unpipe(decompressor);
                    decompressor.destroy();
                  }
                  try {
                    controller.error(err);
                  } catch {
                    // Already closed/errored.
                  }
                };
                sourceStream.on("data", (chunk: Buffer) => {
                  if (streamEnded) return;
                  if (exceedsByteLimit(receivedBytes, chunk.byteLength)) {
                    const err = new Error(
                      `Upstream response exceeded ${MAX_RESPONSE_BODY_BYTES} bytes`
                    );
                    if (onStreamFailure) {
                      onStreamFailure(err);
                    }
                    req.close(http2.constants.NGHTTP2_CANCEL);
                    return;
                  }
                  receivedBytes += chunk.byteLength;
                  try {
                    controller.enqueue(
                      new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                    );
                  } catch {
                    // Stream may already be closed/canceled.
                  }
                });
                sourceStream.on("end", () => {
                  streamEnded = true;
                  finishStream();
                  try {
                    controller.close();
                  } catch {
                    // Already closed.
                  }
                });
                sourceStream.on("error", (err: Error) => {
                  streamEnded = true;
                  finishStream();
                  try {
                    controller.error(err);
                  } catch {
                    // Already closed/errored.
                  }
                });
              },
              cancel() {
                streamEnded = true;
                finishStream();
                if (decompressor) {
                  req.unpipe(decompressor);
                  decompressor.removeAllListeners();
                  decompressor.on("error", () => {});
                  decompressor.destroy();
                }
                req.close(http2.constants.NGHTTP2_CANCEL);
              },
            });

      if (webStream === null) {
        streamEnded = true;
        finishStream();
      }
      settled = true;
      resolve(new Response(webStream, { status, headers: responseHeaders }));
    });
  });
}

export function upstreamFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  if (globalThis.fetch !== nativeFetch) {
    return globalThis.fetch(input, init);
  }
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return nativeFetch(input, init);
  }
  let url: URL;
  try {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    url = new URL(raw);
  } catch {
    return nativeFetch(input, init);
  }
  if (url.protocol !== "https:") {
    return nativeFetch(input, init);
  }
  return requestHttp2(url, init, 0);
}
