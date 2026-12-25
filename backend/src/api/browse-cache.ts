import type { SearchResults } from "./search";

export interface BrowseCacheOptions {
  ttlMs?: number;
  now?: () => number;
}

export interface BrowseCache {
  warm(): void;
  getSnapshot(): Promise<SearchResults>;
}

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

export function createBrowseCache(
  loadBrowse: () => Promise<SearchResults>,
  options: BrowseCacheOptions = {}
): BrowseCache {
  const ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_TTL_MS);
  const now = options.now ?? Date.now;
  let entry: { results: SearchResults; expiresAt: number } | null = null;
  let inFlight: Promise<SearchResults> | null = null;

  function loadOnce(): Promise<SearchResults> {
    if (entry !== null && now() < entry.expiresAt) {
      return Promise.resolve(entry.results);
    }
    if (inFlight !== null) {
      return inFlight;
    }
    inFlight = loadBrowse().then(
      (results) => {
        entry = { results, expiresAt: now() + ttlMs };
        inFlight = null;
        return results;
      },
      (error: unknown) => {
        inFlight = null;
        throw error;
      }
    );
    return inFlight;
  }

  function warm(): void {
    loadOnce().catch((error: unknown) => {
      console.error("Browse cache warm failed:", error);
    });
  }

  return {
    warm,
    getSnapshot: loadOnce,
  };
}
