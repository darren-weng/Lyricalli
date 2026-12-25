import type { SearchResults } from "../api/search";

export interface RouteRequest {
  params: Record<string, string | string[] | undefined>;
}

export interface RenderableResponse {
  status(code: number): {
    render(view: string, locals: object): void;
  };
}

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
): (req: RouteRequest, res: RenderableResponse) => Promise<void> {
  return async (_req: RouteRequest, res: RenderableResponse): Promise<void> => {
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
