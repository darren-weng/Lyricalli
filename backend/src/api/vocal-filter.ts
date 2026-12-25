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
  concurrency?: number;
}

export interface BrowseCatalogInput {
  songs: readonly SongCandidate[];
  albums: readonly AlbumCandidate[];
  limit: number;
  resolveAlbumGenres?: () => Promise<ReadonlyMap<string, string>>;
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
  const rawConcurrency = deps?.concurrency;
  const concurrency =
    rawConcurrency !== undefined && Number.isFinite(rawConcurrency)
      ? Math.max(1, Math.trunc(rawConcurrency))
      : 1;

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
    resolveAlbumGenres,
  }: BrowseCatalogInput): Promise<SearchResults> {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(0, Math.trunc(limit))
      : 0;
    const genreMapPromise = resolveAlbumGenres ? resolveAlbumGenres() : null;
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
      if (concurrency === 1 && madeLiveCall && spacingMs > 0) {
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

    function resolveKnownArtistVerdict(
      candidate: AlbumCandidate
    ): VocalStatus | null {
      // Check cached artist verdicts before genre shortcuts so prior instrumental rulings win.
      if (provenVocalArtistIds.has(candidate.artistId)) {
        return { kind: "vocal" };
      }
      const cached = readCached(`artist:${candidate.artistId}`);
      if (cached !== null) {
        return cached;
      }
      if (isObviousVocalGenre(candidate.primaryGenreName)) {
        return { kind: "vocal" };
      }
      return null;
    }

    const keptSongs: SongCard[] = [];
    let songIndex = 0;
    while (keptSongs.length < safeLimit && songIndex < songs.length) {
      if (rateLimited) {
        keptSongs.push(songs[songIndex].card);
        songIndex += 1;
        continue;
      }

      const wave: Array<{
        candidate: SongCandidate;
        cacheKey: string;
        status: VocalStatus | null;
      }> = [];
      const toProbe: Array<{
        candidate: SongCandidate;
        cacheKey: string;
        status: VocalStatus | null;
      }> = [];
      let guaranteedKept = 0;

      while (songIndex < songs.length) {
        const remaining = safeLimit - keptSongs.length - guaranteedKept;
        if (remaining <= 0) {
          break;
        }
        const candidate = songs[songIndex];
        const cacheKey = `song:${candidate.card.id}`;
        const cached = readCached(cacheKey);
        if (cached !== null) {
          wave.push({ candidate, cacheKey, status: cached });
          songIndex += 1;
          if (cached.kind === "vocal") {
            guaranteedKept += 1;
          }
          continue;
        }
        if (toProbe.length >= concurrency || toProbe.length >= remaining) {
          break;
        }
        const entry = { candidate, cacheKey, status: null };
        wave.push(entry);
        toProbe.push(entry);
        songIndex += 1;
      }

      if (toProbe.length > 0) {
        await Promise.all(
          toProbe.map(async (entry) => {
            const status = await probe(
              {
                trackName: entry.candidate.card.title,
                artistName: entry.candidate.card.artist,
              },
              classifySongVocalStatus,
              `song ${entry.candidate.card.id}`
            );
            writeCached(entry.cacheKey, status);
            entry.status = status;
          })
        );
      }

      for (const entry of wave) {
        if (keptSongs.length >= safeLimit) {
          break;
        }
        const status = entry.status ?? { kind: "error" };
        if (status.kind === "vocal" || status.kind === "error") {
          keptSongs.push(entry.candidate.card);
          if (status.kind === "vocal" && entry.candidate.artistId !== "") {
            provenVocalArtistIds.add(entry.candidate.artistId);
          }
        }
      }
    }

    const genreMap = genreMapPromise ? await genreMapPromise : null;
    const resolvedAlbums: readonly AlbumCandidate[] = genreMap
      ? albums.map((entry) => ({
          ...entry,
          primaryGenreName: genreMap.get(entry.card.browseId) ?? entry.primaryGenreName,
        }))
      : albums;

    const keptAlbums: AlbumCard[] = [];
    const keptArtists: ArtistCard[] = [];
    const seenArtistIds = new Set<string>();
    let albumIndex = 0;

    function pushKeptAlbum(candidate: AlbumCandidate): void {
      if (keptAlbums.length < safeLimit) {
        keptAlbums.push(candidate.card);
      }
      if (
        candidate.artistId &&
        candidate.card.artist &&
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

    while (
      (keptAlbums.length < safeLimit || keptArtists.length < safeLimit) &&
      albumIndex < resolvedAlbums.length
    ) {
      if (rateLimited) {
        const candidate = resolvedAlbums[albumIndex];
        albumIndex += 1;
        if (isBlockedGenre(candidate.primaryGenreName)) {
          continue;
        }
        if (
          candidate.artistId &&
          candidate.card.artist &&
          keptAlbums.length >= safeLimit &&
          seenArtistIds.has(candidate.artistId)
        ) {
          continue;
        }
        pushKeptAlbum(candidate);
        continue;
      }

      const wave: Array<{
        candidate: AlbumCandidate;
        knownVerdict: VocalStatus | null;
      }> = [];
      const toProbe = new Map<string, AlbumCandidate>();
      let guaranteedAlbums = keptAlbums.length;
      const guaranteedArtistIds = new Set(seenArtistIds);

      while (albumIndex < resolvedAlbums.length) {
        if (
          guaranteedAlbums >= safeLimit &&
          guaranteedArtistIds.size >= safeLimit
        ) {
          break;
        }
        const remainingNeed = Math.max(
          safeLimit - guaranteedAlbums,
          safeLimit - guaranteedArtistIds.size
        );
        const candidate = resolvedAlbums[albumIndex];
        if (isBlockedGenre(candidate.primaryGenreName)) {
          albumIndex += 1;
          continue;
        }
        if (!candidate.artistId || !candidate.card.artist) {
          wave.push({ candidate, knownVerdict: { kind: "vocal" } });
          if (guaranteedAlbums < safeLimit) {
            guaranteedAlbums += 1;
          }
          albumIndex += 1;
          continue;
        }
        if (
          guaranteedAlbums >= safeLimit &&
          guaranteedArtistIds.has(candidate.artistId)
        ) {
          albumIndex += 1;
          continue;
        }
        const knownVerdict = resolveKnownArtistVerdict(candidate);
        if (knownVerdict !== null) {
          wave.push({ candidate, knownVerdict });
          if (knownVerdict.kind !== "instrumental") {
            if (guaranteedAlbums < safeLimit) {
              guaranteedAlbums += 1;
            }
            if (guaranteedArtistIds.size < safeLimit) {
              guaranteedArtistIds.add(candidate.artistId);
            }
          }
          albumIndex += 1;
          continue;
        }
        if (
          !toProbe.has(candidate.artistId) &&
          (toProbe.size >= concurrency || toProbe.size >= remainingNeed)
        ) {
          break;
        }
        toProbe.set(candidate.artistId, candidate);
        wave.push({ candidate, knownVerdict: null });
        albumIndex += 1;
      }

      const probedVerdicts = new Map<string, VocalStatus>();
      if (toProbe.size > 0) {
        await Promise.all(
          Array.from(toProbe.entries()).map(async ([artistId, candidate]) => {
            const status = await probe(
              { q: candidate.card.artist },
              (rows) => classifyArtistVocalStatus(rows, candidate.card.artist),
              `artist ${artistId}`
            );
            writeCached(`artist:${artistId}`, status);
            probedVerdicts.set(artistId, status);
          })
        );
      }

      for (const entry of wave) {
        if (keptAlbums.length >= safeLimit && keptArtists.length >= safeLimit) {
          break;
        }
        const { candidate } = entry;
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
        const verdict =
          entry.knownVerdict ??
          probedVerdicts.get(candidate.artistId) ?? { kind: "error" };
        if (verdict.kind === "instrumental") {
          continue;
        }
        pushKeptAlbum(candidate);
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
