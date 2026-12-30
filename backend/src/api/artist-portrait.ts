import { upstreamFetch } from "./http-client";
import { createTtlCache, getDefaultCacheFile, type TtlCache } from "./ttl-cache";
import { sanitizeAppleArtistDirectUrl } from "./url-safety";

export type ArtistPortrait =
  | { kind: "photo"; url: string; fallbackUrl: string }
  | { kind: "none" };

export type ArtistPhotoPortrait = Extract<ArtistPortrait, { kind: "photo" }>;

export interface FetchArtistPortraitsOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  concurrency?: number;
  cache?: TtlCache<ArtistPortrait>;
  artistUrls?: ReadonlyMap<string, string>;
}

export const DEFAULT_PORTRAIT_TIMEOUT_MS = 5_000;
const DEFAULT_PORTRAIT_CONCURRENCY = 25;
const DEFAULT_PORTRAIT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PORTRAIT_HEAD_BYTES = 128 * 1024;
const HEAD_CLOSE_RE = /<\/head\s*>/i;

function isArtistPortrait(value: unknown): value is ArtistPortrait {
  if (!isRecord(value)) return false;
  if (value.kind === "none") return true;
  return (
    value.kind === "photo" &&
    typeof value.url === "string" &&
    typeof value.fallbackUrl === "string"
  );
}

export const defaultPortraitCache = createTtlCache<ArtistPortrait>({
  defaultTtlMs: DEFAULT_PORTRAIT_CACHE_TTL_MS,
  maxEntries: 500,
  filePath: getDefaultCacheFile("artist-portraits.json"),
  validate: isArtistPortrait,
  flushDebounceMs: 50,
});

const inFlightByCache = new WeakMap<
  TtlCache<ArtistPortrait>,
  Map<string, Promise<ArtistPortrait>>
>();

const APPLE_ID_RE = /^\d+$/;
const APPLE_ARTWORK_HOST_RE = /^is\d+-ssl\.mzstatic\.com$/i;
const APPLE_IMAGE_SEGMENT_RE = /\/(\d+)x(\d+)([a-z]*)\.(jpg|png|webp)$/i;
const JSON_LD_SCRIPT_RE =
  /<script\b[^>]*\btype\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')[^>]*>([\s\S]*?)<\/script>/gi;
const META_TAG_RE = /<meta\b[^>]*>/gi;
const HTML_ATTR_RE =
  /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const PORTRAIT_META_PROPERTIES = new Set(["og:image", "og:image:secure_url"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ParsedArtworkCandidate {
  url: URL;
  isSquareNonCw: boolean;
}

function parseArtworkCandidate(rawUrl: string): ParsedArtworkCandidate | null {
  const trimmed = rawUrl.trim();
  if (trimmed === "") return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (!APPLE_ARTWORK_HOST_RE.test(parsed.hostname)) return null;

  const match = APPLE_IMAGE_SEGMENT_RE.exec(parsed.pathname);
  if (!match) return null;

  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width <= 0 || height <= 0) return null;

  const flags = (match[3] ?? "").toLowerCase();
  parsed.search = "";
  parsed.hash = "";
  return {
    url: parsed,
    isSquareNonCw: width === height && !flags.includes("cw"),
  };
}

function rewriteArtworkSegment(base: URL, segment: string): string {
  const rewritten = new URL(base.toString());
  rewritten.pathname = rewritten.pathname.replace(
    APPLE_IMAGE_SEGMENT_RE,
    segment
  );
  rewritten.search = "";
  rewritten.hash = "";
  return rewritten.toString();
}

function collectImageStringsFromValue(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") {
        out.push(item);
      } else if (isRecord(item) && typeof item.url === "string") {
        out.push(item.url);
      }
    }
    return;
  }
  if (isRecord(value) && typeof value.url === "string") {
    out.push(value.url);
  }
}

function extractJsonLdImageUrls(html: string): string[] {
  const urls: string[] = [];
  JSON_LD_SCRIPT_RE.lastIndex = 0;

  let scriptMatch: RegExpExecArray | null;
  while ((scriptMatch = JSON_LD_SCRIPT_RE.exec(html)) !== null) {
    const body = scriptMatch[1]?.trim() ?? "";
    if (body === "") continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      continue;
    }

    const entries = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of entries) {
      if (isRecord(entry) && "image" in entry) {
        collectImageStringsFromValue(entry.image, urls);
      }
    }
  }

  return urls;
}

function parseTagAttributes(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  HTML_ATTR_RE.lastIndex = 0;

  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = HTML_ATTR_RE.exec(tag)) !== null) {
    const name = attrMatch[1]?.toLowerCase();
    const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
    if (name) {
      attrs.set(name, value);
    }
  }

  return attrs;
}

function extractMetaImageUrls(html: string): string[] {
  const urls: string[] = [];
  META_TAG_RE.lastIndex = 0;

  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = META_TAG_RE.exec(html)) !== null) {
    const attrs = parseTagAttributes(metaMatch[0]);
    const property = attrs.get("property")?.toLowerCase();
    const name = attrs.get("name")?.toLowerCase();
    if (
      (property && PORTRAIT_META_PROPERTIES.has(property)) ||
      name === "twitter:image"
    ) {
      const content = attrs.get("content");
      if (content) {
        urls.push(content);
      }
    }
  }

  return urls;
}

export function parseArtistPortrait(html: string): ArtistPortrait {
  const jsonLdCandidates: ParsedArtworkCandidate[] = [];
  for (const rawUrl of extractJsonLdImageUrls(html)) {
    const parsed = parseArtworkCandidate(rawUrl);
    if (parsed !== null) {
      jsonLdCandidates.push(parsed);
    }
  }

  const metaCandidates: ParsedArtworkCandidate[] = [];
  for (const rawUrl of extractMetaImageUrls(html)) {
    const parsed = parseArtworkCandidate(rawUrl);
    if (parsed !== null) {
      metaCandidates.push(parsed);
    }
  }

  const primaryCandidate = jsonLdCandidates[0] ?? metaCandidates[0];
  if (!primaryCandidate) {
    return { kind: "none" };
  }

  // Raw Apple Music og:image uses 1200x630cw.png, which masks a small circle inside white padding.
  const url = rewriteArtworkSegment(primaryCandidate.url, "/544x544cc.jpg");
  const squareJsonLd = jsonLdCandidates.find((entry) => entry.isSquareNonCw);
  const fallbackUrl = squareJsonLd
    ? squareJsonLd.url.toString()
    : rewriteArtworkSegment(primaryCandidate.url, "/544x544bb.jpg");

  return { kind: "photo", url, fallbackUrl };
}

async function readResponseHead(response: Response): Promise<string> {
  if (!response.body) {
    return response.text();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let html = "";
  let totalBytes = 0;

  try {
    while (totalBytes < MAX_PORTRAIT_HEAD_BYTES) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      const chunk = decoder.decode(value, { stream: true });
      const prevLen = html.length;
      html += chunk;
      const searchFrom = Math.max(0, prevLen - 16);
      const match = HEAD_CLOSE_RE.exec(html.slice(searchFrom));
      if (match !== null) {
        html = html.slice(0, searchFrom + match.index + match[0].length);
        break;
      }
    }
    html += decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
  }

  return html;
}

async function fetchArtistPortraitWithStatus(
  browseId: string,
  fetchImpl: typeof fetch,
  timeoutMs = DEFAULT_PORTRAIT_TIMEOUT_MS,
  directUrl?: string
): Promise<{ portrait: ArtistPortrait; cacheable: boolean }> {
  const safeDirectUrl = directUrl ? sanitizeAppleArtistDirectUrl(directUrl) : "";
  const url =
    safeDirectUrl !== ""
      ? safeDirectUrl
      : `https://music.apple.com/us/artist/${encodeURIComponent(browseId)}`;
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return { portrait: { kind: "none" }, cacheable: false };
    }
    const html = await readResponseHead(response);
    return { portrait: parseArtistPortrait(html), cacheable: true };
  } catch {
    return { portrait: { kind: "none" }, cacheable: false };
  }
}

export async function fetchArtistPortrait(
  browseId: string,
  fetchImpl: typeof fetch,
  timeoutMs = DEFAULT_PORTRAIT_TIMEOUT_MS,
  directUrl?: string
): Promise<ArtistPortrait> {
  const result = await fetchArtistPortraitWithStatus(
    browseId,
    fetchImpl,
    timeoutMs,
    directUrl
  );
  return result.portrait;
}

export async function resolveArtistPortrait(
  browseId: string,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    cache?: TtlCache<ArtistPortrait>;
    directUrl?: string;
    flush?: boolean;
  }
): Promise<ArtistPortrait> {
  const fetchImpl = options?.fetchImpl ?? upstreamFetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PORTRAIT_TIMEOUT_MS;
  const cache = options?.cache;
  const directUrl = options?.directUrl;

  if (!cache) {
    return fetchArtistPortrait(browseId, fetchImpl, timeoutMs, directUrl);
  }

  const cached = cache.get(browseId);
  if (cached !== undefined) {
    return cached;
  }

  let cacheInFlight = inFlightByCache.get(cache);
  if (!cacheInFlight) {
    cacheInFlight = new Map<string, Promise<ArtistPortrait>>();
    inFlightByCache.set(cache, cacheInFlight);
  }

  const existing = cacheInFlight.get(browseId);
  if (existing !== undefined) {
    return existing;
  }

  const promise = fetchArtistPortraitWithStatus(
    browseId,
    fetchImpl,
    timeoutMs,
    directUrl
  )
    .then(({ portrait, cacheable }) => {
      if (cacheable) {
        cache.set(browseId, portrait);
        if (options?.flush !== false) {
          cache.flushSync();
        }
      }
      return portrait;
    })
    .finally(() => {
      cacheInFlight.delete(browseId);
    });

  cacheInFlight.set(browseId, promise);
  return promise;
}

function clampConcurrency(concurrency?: number): number {
  if (concurrency === undefined || !Number.isFinite(concurrency)) {
    return DEFAULT_PORTRAIT_CONCURRENCY;
  }
  return Math.max(1, Math.trunc(concurrency));
}

export async function fetchArtistPortraits(
  artistIds: readonly string[],
  options?: FetchArtistPortraitsOptions
): Promise<Map<string, ArtistPhotoPortrait>> {
  const portraits = new Map<string, ArtistPhotoPortrait>();
  const validUniqueIds = Array.from(
    new Set(
      artistIds
        .map((id) => id.trim())
        .filter((id) => APPLE_ID_RE.test(id))
    )
  );
  if (validUniqueIds.length === 0) {
    return portraits;
  }

  const fetchImpl = options?.fetchImpl ?? upstreamFetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PORTRAIT_TIMEOUT_MS;
  const cache = options?.cache;
  const artistUrls = options?.artistUrls;
  const idsToFetch: string[] = [];

  for (const artistId of validUniqueIds) {
    const cached = cache?.get(artistId);
    if (cached !== undefined) {
      if (cached.kind === "photo") {
        portraits.set(artistId, cached);
      }
    } else {
      idsToFetch.push(artistId);
    }
  }

  if (idsToFetch.length === 0) {
    return portraits;
  }

  const workerCount = Math.min(
    clampConcurrency(options?.concurrency),
    idsToFetch.length
  );
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < idsToFetch.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      const artistId = idsToFetch[currentIndex];
      if (artistId === undefined) {
        return;
      }
      const portrait = await resolveArtistPortrait(artistId, {
        fetchImpl,
        timeoutMs,
        cache,
        directUrl: artistUrls?.get(artistId),
        flush: false,
      });
      if (portrait.kind === "photo") {
        portraits.set(artistId, portrait);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  cache?.flushSync();
  return portraits;
}
