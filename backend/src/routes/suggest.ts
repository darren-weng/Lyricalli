import { normalizeSuggestQuery, type SuggestResponse } from "../api/suggest";
import type { RouteRequest } from "./search";

export interface SuggestRequest extends RouteRequest {
  method?: string;
}

export interface JsonResponse {
  headersSent?: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(body?: Buffer | string): unknown;
}

export interface SuggestHandlerDeps {
  getSuggestions: (rawQuery: string) => Promise<SuggestResponse>;
}

function writeJson(
  req: SuggestRequest,
  res: JsonResponse,
  payload: SuggestResponse
): void {
  if (res.headersSent) return;
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const cacheControl = payload.degraded
    ? "no-store"
    : "private, max-age=3600";
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.byteLength),
    "Cache-Control": cacheControl,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

export function createSuggestHandler(
  deps: SuggestHandlerDeps
): (req: SuggestRequest, res: JsonResponse) => Promise<void> {
  return async (req: SuggestRequest, res: JsonResponse): Promise<void> => {
    const rawParam: unknown = req.params.q;
    const rawQuery = typeof rawParam === "string" ? rawParam : "";
    try {
      const payload = await deps.getSuggestions(rawQuery);
      writeJson(req, res, payload);
    } catch (error: unknown) {
      console.error("Suggest request failed:", error);
      writeJson(req, res, {
        query: normalizeSuggestQuery(rawQuery),
        artists: [],
        albums: [],
        songs: [],
        degraded: true,
      });
    }
  };
}
