import type { IncomingHttpHeaders } from "http";

export type TrustProxyMode = "off" | "cloudflare" | "forwarded";

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  maxKeys?: number;
  now?: () => number;
}

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSec: number };

export interface RateLimiter {
  check(key: string): RateLimitDecision;
  size(): number;
}

export interface ConcurrencyGate {
  tryAcquire(): (() => void) | null;
  active(): number;
}

export class ConcurrencyLimitError extends Error {
  constructor(message = "Too many concurrent requests") {
    super(message);
    this.name = "ConcurrencyLimitError";
  }
}

const DEFAULT_MAX_KEYS = 5_000;
const MAX_IP_LENGTH = 64;
const SINGLE_IP_RE = /^[0-9a-fA-F:.]+$/;

export function parseTrustProxyMode(
  raw: string | undefined
): TrustProxyMode {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "cloudflare" || normalized === "cf") {
    return "cloudflare";
  }
  if (normalized === "1" || normalized === "true" || normalized === "forwarded") {
    return "forwarded";
  }
  return "off";
}

function normalizeCandidateIp(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > MAX_IP_LENGTH) {
    return null;
  }
  return SINGLE_IP_RE.test(trimmed) ? trimmed : null;
}

export interface ClientIpRequest {
  headers: IncomingHttpHeaders;
  socket: { remoteAddress?: string | undefined };
}

export function getClientIp(
  req: ClientIpRequest,
  mode: TrustProxyMode
): string {
  if (mode === "cloudflare") {
    const cfHeader = req.headers["cf-connecting-ip"];
    const cfIp =
      typeof cfHeader === "string" ? normalizeCandidateIp(cfHeader) : null;
    if (cfIp) return cfIp;
  } else if (mode === "forwarded") {
    const xffHeader = req.headers["x-forwarded-for"];
    if (typeof xffHeader === "string") {
      const parts = xffHeader.split(",");
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const candidate = normalizeCandidateIp(parts[i]);
        if (candidate) return candidate;
      }
    }
  }
  return normalizeCandidateIp(req.socket.remoteAddress) ?? "unknown";
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const windowMs = Math.max(1, Math.trunc(options.windowMs));
  const max = Math.max(1, Math.trunc(options.max));
  const maxKeys = Math.max(1, Math.trunc(options.maxKeys ?? DEFAULT_MAX_KEYS));
  const now = options.now ?? Date.now;
  const buckets = new Map<string, { count: number; resetAt: number }>();

  function pruneExpired(currentTime: number): void {
    for (const [key, bucket] of buckets) {
      if (currentTime >= bucket.resetAt) {
        buckets.delete(key);
      }
    }
  }

  return {
    check(key: string): RateLimitDecision {
      const currentTime = now();
      const existing = buckets.get(key);
      if (existing !== undefined && currentTime < existing.resetAt) {
        if (existing.count >= max) {
          const retryAfterSec = Math.max(
            1,
            Math.ceil((existing.resetAt - currentTime) / 1000)
          );
          return { allowed: false, retryAfterSec };
        }
        existing.count += 1;
        buckets.delete(key);
        buckets.set(key, existing);
        return { allowed: true };
      }

      if (existing !== undefined) {
        buckets.delete(key);
      }

      if (buckets.size >= maxKeys) {
        pruneExpired(currentTime);
        while (buckets.size >= maxKeys) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }

      buckets.set(key, { count: 1, resetAt: currentTime + windowMs });
      return { allowed: true };
    },
    size: () => buckets.size,
  };
}

export function createConcurrencyGate(maxConcurrent: number): ConcurrencyGate {
  const limit = Math.max(1, Math.trunc(maxConcurrent));
  let inFlight = 0;

  return {
    tryAcquire(): (() => void) | null {
      if (inFlight >= limit) {
        return null;
      }
      inFlight += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        inFlight = Math.max(0, inFlight - 1);
      };
    },
    active: () => inFlight,
  };
}

export function isAllowedSameOriginPost(headers: IncomingHttpHeaders): boolean {
  const originHeader = headers.origin;
  if (typeof originHeader === "string" && originHeader.trim() !== "") {
    const hostHeader = headers.host;
    if (typeof hostHeader !== "string" || hostHeader.trim() === "") {
      return false;
    }
    let parsed: URL;
    try {
      parsed = new URL(originHeader);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return parsed.host.toLowerCase() === hostHeader.trim().toLowerCase();
  }

  const fetchSite = headers["sec-fetch-site"];
  if (typeof fetchSite === "string") {
    return fetchSite.trim().toLowerCase() !== "cross-site";
  }

  return true;
}
