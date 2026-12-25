import type { AlbumCard, ArtistCard, SearchResults, SongCard } from "./search";
import {
  LrclibRateLimitError,
  searchLrclib,
  type LrclibSearchResult,
} from "./lrclib";

export type VocalStatus =
  | { kind: "vocal" }
  | { kind: "instrumental" }
  | { kind: "missing" }
  | { kind: "error" };

export interface SongCandidate {
  card: SongCard;
  artistId: string;
}

export interface AlbumCandidate {
  card: AlbumCard;
  artistId: string;
  primaryGenreName: string;
}

export interface VocalFilterDeps {
  search?: typeof searchLrclib;
  now?: () => number;
  verdictTtlMs?: number;
  missingTtlMs?: number;
  sleep?: (ms: number) => Promise<void>;
  spacingMs?: number;
}

export interface BrowseCatalogInput {
  songs: readonly SongCandidate[];
  albums: readonly AlbumCandidate[];
  limit: number;
}

interface CachedVerdict {
  status: Exclude<VocalStatus, { kind: "error" }>;
  expiresAt: number;
}

const DEFAULT_VERDICT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MISSING_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_SPACING_MS = 150;
const INSTRUMENTAL_LYRICAL_RATIO_THRESHOLD = 0.25;

const BLOCKED_GENRES = new Set([
  "new age",
  "instrumental",
  "children's music",
]);

const OBVIOUS_VOCAL_GENRES = new Set([
  "pop",
  "hip-hop/rap",
  "rap",
  "hip-hop",
  "r&b/soul",
  "country",
  "latin",
  "música mexicana",
  "urbano latino",
  "k-pop",
  "rock",
  "singer/songwriter",
  "christmas: pop",
]);

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

export function isBlockedGenre(primaryGenreName: string): boolean {
  return BLOCKED_GENRES.has(normalizeText(primaryGenreName));
}

export function isObviousVocalGenre(primaryGenreName: string): boolean {
  return OBVIOUS_VOCAL_GENRES.has(normalizeText(primaryGenreName));
}

export function classifySongVocalStatus(
  results: readonly LrclibSearchResult[]
): VocalStatus {
  if (results.length === 0) {
    return { kind: "missing" };
  }
  if (results.some((row) => !row.instrumental && row.hasLyrics)) {
    return { kind: "vocal" };
  }
  return { kind: "instrumental" };
}

export function classifyArtistVocalStatus(
  results: readonly LrclibSearchResult[],
  artistName: string
): VocalStatus {
  const targetArtist = normalizeText(artistName);
  const matching = results.filter(
    (row) => normalizeText(row.artistName) === targetArtist
  );
  if (matching.length === 0) {
    return { kind: "missing" };
  }

  const lyricalCount = matching.filter(
    (row) => !row.instrumental && row.hasLyrics
  ).length;
  const instrumentalCount = matching.filter((row) => row.instrumental).length;
  const total = lyricalCount + instrumentalCount;

  if (
    lyricalCount === 0 ||
    (total > 0 && lyricalCount / total < INSTRUMENTAL_LYRICAL_RATIO_THRESHOLD)
  ) {
    return { kind: "instrumental" };
  }
  return { kind: "vocal" };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createVocalFilter(deps?: VocalFilterDeps) {
  const search = deps?.search ?? searchLrclib;
  const now = deps?.now ?? Date.now;
  const verdictTtlMs = deps?.verdictTtlMs ?? DEFAULT_VERDICT_TTL_MS;
  const missingTtlMs = deps?.missingTtlMs ?? DEFAULT_MISSING_TTL_MS;
  const sleep = deps?.sleep ?? defaultSleep;
  const spacingMs = deps?.spacingMs ?? DEFAULT_SPACING_MS;

  const cache = new Map<string, CachedVerdict>();

  function readCached(key: string): VocalStatus | null {
    const entry = cache.get(key);
    if (!entry) {
      return null;
    }
    if (now() >= entry.expiresAt) {
      cache.delete(key);
      return null;
    }
    return entry.status;
  }

  function writeCached(key: string, status: VocalStatus): void {
    switch (status.kind) {
      case "vocal":
      case "instrumental":
        cache.set(key, { status, expiresAt: now() + verdictTtlMs });
        return;
      case "missing":
        cache.set(key, { status, expiresAt: now() + missingTtlMs });
        return;
      case "error":
        return;
      default: {
        const _exhaustive: never = status;
        return _exhaustive;
      }
    }
  }

  async function filterBrowseCatalog({
    songs,
    albums,
    limit,
  }: BrowseCatalogInput): Promise<SearchResults> {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(0, Math.trunc(limit))
      : 0;
    let rateLimited = false;
    let madeLiveCall = false;
    const provenVocalArtistIds = new Set<string>();

    async function probe(
      params: Parameters<typeof searchLrclib>[0],
      classify: (rows: readonly LrclibSearchResult[]) => VocalStatus,
      label: string
    ): Promise<VocalStatus> {
      if (rateLimited) {
        return { kind: "error" };
      }
      if (madeLiveCall && spacingMs > 0) {
        await sleep(spacingMs);
      }
      madeLiveCall = true;
      try {
        const rows = await search(params);
        return classify(rows);
      } catch (error: unknown) {
        if (error instanceof LrclibRateLimitError) {
          rateLimited = true;
          console.warn(
            `LRCLIB rate limit hit during browse filter (${label}):`,
            error.message
          );
        } else {
          console.warn(`LRCLIB browse filter probe failed (${label}):`, error);
        }
        return { kind: "error" };
      }
    }

    async function resolveArtistVerdict(
      candidate: AlbumCandidate
    ): Promise<VocalStatus> {
      // Check cached artist verdicts before genre shortcuts so prior instrumental rulings win.
      if (provenVocalArtistIds.has(candidate.artistId)) {
        return { kind: "vocal" };
      }
      const cacheKey = `artist:${candidate.artistId}`;
      const cached = readCached(cacheKey);
      if (cached !== null) {
        return cached;
      }
      if (isObviousVocalGenre(candidate.primaryGenreName)) {
        return { kind: "vocal" };
      }
      const status = await probe(
        { q: candidate.card.artist },
        (rows) => classifyArtistVocalStatus(rows, candidate.card.artist),
        `artist ${candidate.artistId}`
      );
      writeCached(cacheKey, status);
      return status;
    }

    const keptSongs: SongCard[] = [];
    for (const candidate of songs) {
      if (keptSongs.length >= safeLimit) {
        break;
      }
      const cacheKey = `song:${candidate.card.id}`;
      let status = readCached(cacheKey);
      if (status === null) {
        status = await probe(
          {
            trackName: candidate.card.title,
            artistName: candidate.card.artist,
          },
          classifySongVocalStatus,
          `song ${candidate.card.id}`
        );
        writeCached(cacheKey, status);
      }

      if (status.kind === "vocal" || status.kind === "error") {
        keptSongs.push(candidate.card);
        if (status.kind === "vocal" && candidate.artistId !== "") {
          provenVocalArtistIds.add(candidate.artistId);
        }
      }
    }

    const keptAlbums: AlbumCard[] = [];
    const keptArtists: ArtistCard[] = [];
    const seenArtistIds = new Set<string>();

    for (const candidate of albums) {
      if (keptAlbums.length >= safeLimit && keptArtists.length >= safeLimit) {
        break;
      }
      if (isBlockedGenre(candidate.primaryGenreName)) {
        continue;
      }
      if (!candidate.artistId || !candidate.card.artist) {
        if (keptAlbums.length < safeLimit) {
          keptAlbums.push(candidate.card);
        }
        continue;
      }
      if (
        keptAlbums.length >= safeLimit &&
        seenArtistIds.has(candidate.artistId)
      ) {
        continue;
      }

      const verdict = await resolveArtistVerdict(candidate);
      if (verdict.kind === "instrumental") {
        continue;
      }

      if (keptAlbums.length < safeLimit) {
        keptAlbums.push(candidate.card);
      }
      if (
        keptArtists.length < safeLimit &&
        !seenArtistIds.has(candidate.artistId)
      ) {
        seenArtistIds.add(candidate.artistId);
        keptArtists.push({
          browseId: candidate.artistId,
          name: candidate.card.artist,
          thumbnailUrl: candidate.card.thumbnailUrl,
          fallbackThumbnailUrl: candidate.card.fallbackThumbnailUrl,
        });
      }
    }

    return {
      songs: keptSongs,
      albums: keptAlbums,
      artists: keptArtists,
    };
  }

  return { filterBrowseCatalog };
}
