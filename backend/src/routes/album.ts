import { isValidAlbumBrowseId, type AlbumDetail } from "../api/album";
import type { RenderableResponse, RouteRequest } from "./search";

export type AlbumViewState =
  | { kind: "album"; album: AlbumDetail }
  | { kind: "invalid" }
  | { kind: "error"; message: string };

export interface AlbumHandlerDeps {
  getAlbum: (browseId: string) => Promise<AlbumDetail>;
  viewPath: string;
}

export function createAlbumHandler(
  deps: AlbumHandlerDeps
): (req: RouteRequest, res: RenderableResponse) => Promise<void> {
  return async (req: RouteRequest, res: RenderableResponse): Promise<void> => {
    const rawBrowseId: unknown = req.params.browseId;
    const browseId = typeof rawBrowseId === "string" ? rawBrowseId : "";
    if (!isValidAlbumBrowseId(browseId)) {
      const state: AlbumViewState = { kind: "invalid" };
      res.status(400).render(deps.viewPath, { state });
      return;
    }

    try {
      const album = await deps.getAlbum(browseId);
      const state: AlbumViewState = { kind: "album", album };
      res.status(200).render(deps.viewPath, { state });
    } catch (error: unknown) {
      console.error("Album request failed:", error);
      const state: AlbumViewState = {
        kind: "error",
        message: "This album is temporarily unavailable.",
      };
      res.status(502).render(deps.viewPath, { state });
    }
  };
}
