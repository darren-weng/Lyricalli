import type { SearchResults } from "./search";
import { createTtlCache } from "./ttl-cache";

export interface BrowseCacheOptions {
  ttlMs?: number;
  now?: () => number;
  filePath?: string | null;
}

export interface BrowseCache {
  warm(): void;
  getSnapshot(): Promise<SearchResults>;
}

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

function isSearchResults(value: unknown): value is SearchResults {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "songs" in value &&
    Array.isArray(value.songs) &&
    "albums" in value &&
    Array.isArray(value.albums) &&
    "artists" in value &&
    Array.isArray(value.artists)
  );
}

export function createBrowseCache(
  loadBrowse: () => Promise<SearchResults>,
  options: BrowseCacheOptions = {}
): BrowseCache {
  const ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_TTL_MS);
  const cache = createTtlCache<SearchResults>({
    defaultTtlMs: ttlMs,
    maxEntries: 1,
    now: options.now,
    filePath: options.filePath ?? null,
    validate: isSearchResults,
    flushDebounceMs: 0,
  });

  function loadOnce(): Promise<SearchResults> {
    return cache.getOrLoad("browse", loadBrowse, ttlMs);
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
