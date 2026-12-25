import type { Request, Response } from "express";
import { isValidArtistBrowseId, type ArtistDetail } from "../api/artist";

export type ArtistViewState =
  | { kind: "artist"; artist: ArtistDetail }
  | { kind: "invalid" }
  | { kind: "error"; message: string };

export interface ArtistHandlerDeps {
  getArtist: (browseId: string) => Promise<ArtistDetail>;
  viewPath: string;
}

export function createArtistHandler(
  deps: ArtistHandlerDeps
): (req: Request, res: Response) => Promise<void> {
  return async (req: Request, res: Response): Promise<void> => {
    const rawBrowseId: unknown = req.params.browseId;
    const browseId = typeof rawBrowseId === "string" ? rawBrowseId : "";
    if (!isValidArtistBrowseId(browseId)) {
      const state: ArtistViewState = { kind: "invalid" };
      res.status(400).render(deps.viewPath, { state });
      return;
    }

    try {
      const artist = await deps.getArtist(browseId);
      const state: ArtistViewState = { kind: "artist", artist };
      res.status(200).render(deps.viewPath, { state });
    } catch (error: unknown) {
      console.error("Artist request failed:", error);
      const state: ArtistViewState = {
        kind: "error",
        message: "This artist is temporarily unavailable.",
      };
      res.status(502).render(deps.viewPath, { state });
    }
  };
}
