import type { Request, Response } from "express";
import type { SearchResults } from "../api/search";

export type SearchViewState =
  | { kind: "browse"; results: SearchResults }
  | { kind: "empty" }
  | { kind: "error"; message: string };

export interface SearchHandlerDeps {
  getBrowseSnapshot: () => Promise<SearchResults>;
  viewPath: string;
}

function hasNoResults(results: SearchResults): boolean {
  return (
    results.songs.length === 0 &&
    results.albums.length === 0 &&
    results.artists.length === 0
  );
}

export function createSearchHandler(
  deps: SearchHandlerDeps
): (req: Request, res: Response) => Promise<void> {
  return async (_req: Request, res: Response): Promise<void> => {
    try {
      const results = await deps.getBrowseSnapshot();
      const state: SearchViewState = hasNoResults(results)
        ? { kind: "empty" }
        : { kind: "browse", results };

      res.status(200).render(deps.viewPath, { state });
    } catch (error: unknown) {
      console.error("Search request failed:", error);
      const state: SearchViewState = {
        kind: "error",
        message: "Top charts are temporarily unavailable.",
      };
      res.status(502).render(deps.viewPath, { state });
    }
  };
}
