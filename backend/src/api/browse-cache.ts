import type { SearchResults } from "./search";

export interface BrowseCache {
  warm(): void;
  getSnapshot(): Promise<SearchResults>;
}

export function createBrowseCache(
  loadBrowse: () => Promise<SearchResults>
): BrowseCache {
  let snapshot: SearchResults | null = null;
  let inFlight: Promise<SearchResults> | null = null;

  function loadOnce(): Promise<SearchResults> {
    if (snapshot !== null) {
      return Promise.resolve(snapshot);
    }
    if (inFlight !== null) {
      return inFlight;
    }
    inFlight = loadBrowse().then(
      (results) => {
        snapshot = results;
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
