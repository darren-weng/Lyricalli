import type { AlbumCard, ArtistCard, SearchResults, SongCard } from "./search";
import {
  LrclibRateLimitError,
  probeSongVocalViaGet,
  searchLrclib,
  type LrclibSearchResult,
} from "./lrclib";
import { createTtlCache } from "./ttl-cache";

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
  artistUrl?: string;
  primaryGenreName: string;
}

export interface VocalFilterDeps {
  search?: typeof searchLrclib;
  probeSongFast?: typeof probeSongVocalViaGet;
  now?: () => number;
  verdictTtlMs?: number;
  missingTtlMs?: number;
  sleep?: (ms: number) => Promise<void>;
  spacingMs?: number;
  concurrency?: number;
  persistPath?: string | null;
}

export interface BrowseCatalogInput {
  songs: readonly SongCandidate[];
  albums: readonly AlbumCandidate[];
  limit: number;
  resolveAlbumGenres?: () => Promise<ReadonlyMap<string, string>>;
  onGuaranteedArtists?: (artistIds: readonly string[]) => void;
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

type CacheableVocalStatus = Exclude<VocalStatus, { kind: "error" }>;

function isCacheableVocalStatus(value: unknown): value is CacheableVocalStatus {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return false;
  }
  return (
    value.kind === "vocal" ||
    value.kind === "instrumental" ||
    value.kind === "missing"
  );
}

function songIdentityKey(candidate: SongCandidate): string {
  const title = normalizeText(candidate.card.title);
  const artist = normalizeText(candidate.card.artist);
  return `songkey:${artist}::${title}`;
}

export function createVocalFilter(deps?: VocalFilterDeps) {
  const search = deps?.search ?? searchLrclib;
  const probeSongFast = deps?.probeSongFast;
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

  const cache = createTtlCache<CacheableVocalStatus>({
    defaultTtlMs: verdictTtlMs,
    maxEntries: 2_000,
    now,
    filePath: deps?.persistPath ?? null,
    validate: isCacheableVocalStatus,
    flushDebounceMs: 50,
  });

  function readCached(key: string): VocalStatus | null {
    return cache.get(key) ?? null;
  }

  function readSongCached(candidate: SongCandidate): VocalStatus | null {
    return (
      cache.get(`song:${candidate.card.id}`) ??
      cache.get(songIdentityKey(candidate)) ??
      null
    );
  }

  function writeCached(key: string, status: VocalStatus): void {
    switch (status.kind) {
      case "vocal":
      case "instrumental":
        cache.set(key, status, verdictTtlMs);
        return;
      case "missing":
        cache.set(key, status, missingTtlMs);
        return;
      case "error":
        return;
      default: {
        const _exhaustive: never = status;
        return _exhaustive;
      }
    }
  }

  function writeSongCached(candidate: SongCandidate, status: VocalStatus): void {
    writeCached(`song:${candidate.card.id}`, status);
    writeCached(songIdentityKey(candidate), status);
  }

  async function filterBrowseCatalog({
    songs,
    albums,
    limit,
    resolveAlbumGenres,
    onGuaranteedArtists,
  }: BrowseCatalogInput): Promise<SearchResults> {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(0, Math.trunc(limit))
      : 0;
    const genreMapPromise = resolveAlbumGenres ? resolveAlbumGenres() : null;
    let rateLimited = false;
    let madeLiveCall = false;
    const provenVocalArtistIds = new Set<string>();

    function collectGuaranteedArtistIds(
      candidates: readonly AlbumCandidate[]
    ): string[] {
      const guaranteed: string[] = [];
      const slotArtistIds = new Set<string>();
      let slotAlbums = 0;

      for (const candidate of candidates) {
        if (slotAlbums >= safeLimit && slotArtistIds.size >= safeLimit) {
          break;
        }
        if (isBlockedGenre(candidate.primaryGenreName)) {
          continue;
        }
        if (!candidate.artistId || !candidate.card.artist) {
          if (slotAlbums < safeLimit) {
            slotAlbums += 1;
          }
          continue;
        }
        const alreadySeen = slotArtistIds.has(candidate.artistId);
        if (slotAlbums >= safeLimit && alreadySeen) {
          continue;
        }
        if (slotAlbums < safeLimit) {
          slotAlbums += 1;
        }
        if (!alreadySeen && slotArtistIds.size < safeLimit) {
          slotArtistIds.add(candidate.artistId);
          const cached = readCached(`artist:${candidate.artistId}`);
          const knownVocal =
            provenVocalArtistIds.has(candidate.artistId) ||
            (cached !== null && cached.kind === "vocal") ||
            (cached === null && isObviousVocalGenre(candidate.primaryGenreName));
          if (knownVocal && cached?.kind !== "instrumental") {
            guaranteed.push(candidate.artistId);
          }
        }
      }

      return guaranteed;
    }

    let resolvedAlbumsReady: readonly AlbumCandidate[] | null = null;
    const emittedGuaranteed = new Set<string>();

    function emitGuaranteedArtists(candidates: readonly AlbumCandidate[]): void {
      if (!onGuaranteedArtists) {
        return;
      }
      const fresh: string[] = [];
      for (const id of collectGuaranteedArtistIds(candidates)) {
        if (!emittedGuaranteed.has(id)) {
          emittedGuaranteed.add(id);
          fresh.push(id);
        }
      }
      if (fresh.length > 0) {
        onGuaranteedArtists(fresh);
      }
    }

    const resolvedAlbumsPromise: Promise<readonly AlbumCandidate[]> = genreMapPromise
      ? genreMapPromise.then((genreMap) => {
          const resolved = albums.map((entry) => ({
            ...entry,
            primaryGenreName:
              genreMap.get(entry.card.browseId) ?? entry.primaryGenreName,
          }));
          resolvedAlbumsReady = resolved;
          emitGuaranteedArtists(resolved);
          return resolved;
        })
      : Promise.resolve(albums);

    if (!genreMapPromise) {
      resolvedAlbumsReady = albums;
      emitGuaranteedArtists(albums);
    }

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
    if (safeLimit > 0 && songs.length > 0) {
      const songStatuses: Array<VocalStatus | null> = new Array(songs.length).fill(null);
      let nextDispatch = 0;
      let commitIdx = 0;
      let inFlight = 0;
      let pendingKept = 0;
      let pendingResolutions: Array<() => void> = [];

      const waitForCompletion = () =>
        new Promise<void>((resolve) => {
          pendingResolutions.push(resolve);
        });

      const notifyCompletion = () => {
        const resolvers = pendingResolutions;
        pendingResolutions = [];
        for (const resolve of resolvers) {
          resolve();
        }
      };

      const commitReadySongs = () => {
        while (commitIdx < songs.length && keptSongs.length < safeLimit) {
          const status = songStatuses[commitIdx];
          if (status === null) {
            break;
          }
          const candidate = songs[commitIdx];
          commitIdx += 1;
          if (status.kind === "vocal") {
            pendingKept -= 1;
            keptSongs.push(candidate.card);
            if (candidate.artistId !== "") {
              const wasNew = !provenVocalArtistIds.has(candidate.artistId);
              provenVocalArtistIds.add(candidate.artistId);
              if (wasNew && resolvedAlbumsReady !== null) {
                emitGuaranteedArtists(resolvedAlbumsReady);
              }
            }
          } else if (status.kind === "error") {
            pendingKept -= 1;
            keptSongs.push(candidate.card);
          }
        }
      };

      while (keptSongs.length < safeLimit) {
        commitReadySongs();
        if (keptSongs.length >= safeLimit) {
          break;
        }

        while (
          nextDispatch < songs.length &&
          keptSongs.length + pendingKept < safeLimit
        ) {
          const cached = readSongCached(songs[nextDispatch]);
          if (cached === null) {
            break;
          }
          songStatuses[nextDispatch] = cached;
          if (cached.kind === "vocal" || cached.kind === "error") {
            pendingKept += 1;
          }
          nextDispatch += 1;
        }
        commitReadySongs();
        if (keptSongs.length >= safeLimit) {
          break;
        }

        if (rateLimited) {
          while (inFlight > 0) {
            await waitForCompletion();
          }
          commitReadySongs();
          while (nextDispatch < songs.length && keptSongs.length < safeLimit) {
            songStatuses[nextDispatch] = { kind: "error" };
            pendingKept += 1;
            nextDispatch += 1;
            commitReadySongs();
          }
          break;
        }

        while (
          nextDispatch < songs.length &&
          inFlight < concurrency &&
          keptSongs.length + pendingKept + inFlight < safeLimit
        ) {
          const idx = nextDispatch;
          const candidate = songs[idx];
          const cached = readSongCached(candidate);
          if (cached !== null) {
            songStatuses[idx] = cached;
            if (cached.kind === "vocal" || cached.kind === "error") {
              pendingKept += 1;
            }
            nextDispatch += 1;
            continue;
          }

          nextDispatch += 1;
          inFlight += 1;
          void (async (): Promise<VocalStatus> => {
            if (probeSongFast && !rateLimited) {
              try {
                const fastVerdict = await probeSongFast({
                  trackName: candidate.card.title,
                  artistName: candidate.card.artist,
                });
                if (fastVerdict === "vocal") {
                  return { kind: "vocal" };
                }
              } catch (error: unknown) {
                if (error instanceof LrclibRateLimitError) {
                  rateLimited = true;
                  console.warn(
                    `LRCLIB rate limit hit during browse filter (song ${candidate.card.id}):`,
                    error.message
                  );
                  return { kind: "error" };
                }
                console.warn(
                  `LRCLIB fast probe failed (song ${candidate.card.id}); falling back to search:`,
                  error
                );
              }
            }
            return probe(
              {
                trackName: candidate.card.title,
                artistName: candidate.card.artist,
              },
              classifySongVocalStatus,
              `song ${candidate.card.id}`
            );
          })().then((status) => {
            writeSongCached(candidate, status);
            songStatuses[idx] = status;
            if (status.kind === "vocal" || status.kind === "error") {
              pendingKept += 1;
            }
            inFlight -= 1;
            notifyCompletion();
          });
        }

        commitReadySongs();
        if (keptSongs.length >= safeLimit) {
          break;
        }
        if (inFlight === 0 && nextDispatch >= songs.length) {
          break;
        }
        if (inFlight > 0) {
          await waitForCompletion();
        }
      }
    }

    const resolvedAlbums = await resolvedAlbumsPromise;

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

    cache.flushSync();
    return {
      songs: keptSongs,
      albums: keptAlbums,
      artists: keptArtists,
    };
  }

  return { filterBrowseCatalog };
}
