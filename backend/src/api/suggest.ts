import {
  INSTRUMENTAL_EDITION_TITLE_RE,
  SINGLE_OR_EP_TITLE_RE,
  VIDEO_VERSION_SUFFIX_RE,
  normalizeBaseTitleKey,
  normalizeYear,
  parseReleaseTimestamp,
  readNumericId,
  readTrackCount,
  shouldReplaceAlbum,
  type AlbumCandidate,
} from "./artist";
import {
  defaultPortraitCache,
  type ArtistPhotoPortrait,
} from "./artist-portrait";
import { upstreamFetch } from "./http-client";
import {
  isRecord,
  isValidAppleId,
  readOptionalString,
  readRequiredString,
  upgradeThumbnailUrl,
} from "./search";
import { createTtlCache, getDefaultCacheFile, type TtlCache } from "./ttl-cache";

export type ArtistSuggestion = {
  kind: "artist";
  browseId: string;
  name: string;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
};

export type AlbumSuggestion = {
  kind: "album";
  browseId: string;
  title: string;
  artist: string;
  year: string;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
};

export type SongSuggestion = {
  kind: "song";
  id: string;
  title: string;
  artist: string;
  album: string;
  albumId: string;
  songName: string;
  thumbnailUrl: string;
  fallbackThumbnailUrl: string;
};

export type SearchSuggestion =
  | ArtistSuggestion
  | AlbumSuggestion
  | SongSuggestion;

export interface SuggestResponse {
  query: string;
  artists: ArtistSuggestion[];
  albums: AlbumSuggestion[];
  songs: SongSuggestion[];
  degraded: boolean;
}

export interface SuggestDeps {
  fetchImpl?: typeof fetch;
  cache?: TtlCache<SuggestResponse>;
  portraitCache?: Pick<TtlCache<ArtistPhotoPortrait>, "get">;
  now?: () => number;
  timeoutMs?: number;
}

const MIN_SUGGEST_QUERY_LENGTH = 2;
const MAX_SUGGEST_QUERY_LENGTH = 80;
const SUGGEST_CACHE_TTL_MS = 60 * 60 * 1000;
const SUGGEST_CACHE_MAX_ENTRIES = 500;
const SUGGEST_CACHE_FLUSH_DEBOUNCE_MS = 50;
const SUGGEST_TIMEOUT_MS = 4_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 15_000;
const MIN_RETRY_AFTER_SEC = 1;
const MAX_RETRY_AFTER_SEC = 60;

const MAX_ARTISTS = 3;
const MAX_ALBUMS = 3;
const MAX_SONGS = 5;

const ARTIST_FETCH_LIMIT = 6;
const ALBUM_FETCH_LIMIT = 8;
const SONG_FETCH_LIMIT = 10;

const SINGLE_ALBUM_SUFFIX_RE = /\s-\sSingle$/i;
const ALBUM_DEMOTE_RE =
  /\b(?:piano\s+(?:version|instrumental|covers?)|violin\s+covers?|lullaby|karaoke|tribute)\b/i;
const QUERY_ALLOW_ALBUM_DEMOTED_RE =
  /\b(?:piano|violin|lullaby|karaoke|tribute|covers?|instrumental)\b/i;
const SONG_DEMOTE_RE =
  /(?:\b(?:remix(?:ed|es)?|covers?|acoustic|karaoke|instrumental|country\s+version|piano\s+version|sped[\s-]up|slowed|reverb|kidz\s+bop)\b|\(\s*live\b|\[\s*live\b|\s-\s*live\b|\blive\s+(?:at|from|in|on|version|session)\b)/i;
const QUERY_ALLOW_SONG_DEMOTED_RE =
  /\b(?:remix(?:ed|es)?|covers?|live|acoustic|karaoke|instrumental|country|piano|sped[\s-]up|slowed|reverb|kidz\s+bop)\b/i;
const WORD_SPLIT_RE = /[\s\-_/()[\]:;,."'!]+/;

function isArtistSuggestion(value: unknown): value is ArtistSuggestion {
  return (
    isRecord(value) &&
    value.kind === "artist" &&
    typeof value.browseId === "string" &&
    isValidAppleId(value.browseId) &&
    typeof value.name === "string" &&
    typeof value.thumbnailUrl === "string" &&
    typeof value.fallbackThumbnailUrl === "string"
  );
}

function isAlbumSuggestion(value: unknown): value is AlbumSuggestion {
  return (
    isRecord(value) &&
    value.kind === "album" &&
    typeof value.browseId === "string" &&
    isValidAppleId(value.browseId) &&
    typeof value.title === "string" &&
    typeof value.artist === "string" &&
    typeof value.year === "string" &&
    typeof value.thumbnailUrl === "string" &&
    typeof value.fallbackThumbnailUrl === "string"
  );
}

function isSongSuggestion(value: unknown): value is SongSuggestion {
  return (
    isRecord(value) &&
    value.kind === "song" &&
    typeof value.id === "string" &&
    isValidAppleId(value.id) &&
    typeof value.title === "string" &&
    typeof value.artist === "string" &&
    typeof value.album === "string" &&
    typeof value.albumId === "string" &&
    (value.albumId === "" || isValidAppleId(value.albumId)) &&
    typeof value.songName === "string" &&
    typeof value.thumbnailUrl === "string" &&
    typeof value.fallbackThumbnailUrl === "string"
  );
}

function isSuggestResponse(value: unknown): value is SuggestResponse {
  return (
    isRecord(value) &&
    typeof value.query === "string" &&
    value.degraded === false &&
    Array.isArray(value.artists) &&
    value.artists.every(isArtistSuggestion) &&
    Array.isArray(value.albums) &&
    value.albums.every(isAlbumSuggestion) &&
    Array.isArray(value.songs) &&
    value.songs.every(isSongSuggestion)
  );
}

export const defaultSuggestCache = createTtlCache<SuggestResponse>({
  defaultTtlMs: SUGGEST_CACHE_TTL_MS,
  maxEntries: SUGGEST_CACHE_MAX_ENTRIES,
  filePath: getDefaultCacheFile("suggestions.json"),
  validate: isSuggestResponse,
  flushDebounceMs: SUGGEST_CACHE_FLUSH_DEBOUNCE_MS,
});

export function normalizeSuggestQuery(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, MAX_SUGGEST_QUERY_LENGTH)
    .trimEnd();
}

function normalizeMatchKey(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase();
}

function hasWordPrefix(textKey: string, queryKey: string): boolean {
  const words = textKey.split(WORD_SPLIT_RE);
  return words.some((word) => word !== "" && word.startsWith(queryKey));
}

// Keep exact and prefix matches in the same tier so Apple's popularity order prevents obscure short names like "Tay" from beating "Taylor Swift".
function matchTier(textKey: string, queryKey: string): 0 | 1 | 2 {
  if (textKey.startsWith(queryKey)) return 0;
  if (textKey.includes(` ${queryKey}`) || hasWordPrefix(textKey, queryKey)) {
    return 1;
  }
  return 2;
}

function parseRetryAfterMs(headerValue: string | null): number {
  if (headerValue === null) return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  const trimmed = headerValue.trim();
  if (!/^\d+$/.test(trimmed)) return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  const seconds = Number(trimmed);
  if (!Number.isSafeInteger(seconds)) return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  const clamped = Math.min(
    MAX_RETRY_AFTER_SEC,
    Math.max(MIN_RETRY_AFTER_SEC, seconds)
  );
  return clamped * 1000;
}

function collectEvidenceArtistIds(
  albumResults: readonly unknown[],
  songResults: readonly unknown[]
): Set<string> {
  const ids = new Set<string>();
  for (const item of albumResults) {
    if (!isRecord(item) || item.wrapperType !== "collection") continue;
    const artistId = readNumericId(item.artistId);
    if (artistId) ids.add(artistId);
  }
  for (const item of songResults) {
    if (
      !isRecord(item) ||
      item.wrapperType !== "track" ||
      item.kind !== "song" ||
      item.isStreamable === false
    ) {
      continue;
    }
    const artistId = readNumericId(item.artistId);
    if (artistId) ids.add(artistId);
  }
  return ids;
}

function rankArtistSuggestions(
  results: readonly unknown[],
  queryKey: string,
  evidenceArtistIds: ReadonlySet<string> | null
): ArtistSuggestion[] {
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const ranked: Array<{
    artist: ArtistSuggestion;
    tier: number;
    index: number;
  }> = [];

  for (let index = 0; index < results.length; index += 1) {
    const item = results[index];
    if (!isRecord(item) || item.wrapperType !== "artist") continue;

    const browseId = readNumericId(item.artistId);
    const name = readRequiredString(item, "artistName");
    if (!browseId || !name) continue;
    if (evidenceArtistIds !== null && !evidenceArtistIds.has(browseId)) {
      continue;
    }

    const nameKey = normalizeMatchKey(name);
    if (seenIds.has(browseId) || seenNames.has(nameKey)) continue;
    seenIds.add(browseId);
    seenNames.add(nameKey);

    ranked.push({
      artist: {
        kind: "artist",
        browseId,
        name,
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
      tier: matchTier(nameKey, queryKey),
      index,
    });
  }

  ranked.sort((a, b) => a.tier - b.tier || a.index - b.index);
  return ranked.slice(0, MAX_ARTISTS).map((entry) => entry.artist);
}

interface RankedAlbumGroup {
  candidate: AlbumCandidate;
  artist: string;
  artistKey: string;
  titleKey: string;
  baseTitleKey: string;
  firstIndex: number;
}

function rankAlbumSuggestions(
  results: readonly unknown[],
  queryKey: string
): AlbumSuggestion[] {
  const allowDemoted = QUERY_ALLOW_ALBUM_DEMOTED_RE.test(queryKey);
  const groups = new Map<string, RankedAlbumGroup>();

  for (let index = 0; index < results.length; index += 1) {
    const item = results[index];
    if (!isRecord(item)) continue;
    if (item.wrapperType !== "collection" || item.collectionType !== "Album") {
      continue;
    }

    const browseId = readNumericId(item.collectionId);
    const title = readRequiredString(item, "collectionName");
    if (
      !browseId ||
      !title ||
      SINGLE_OR_EP_TITLE_RE.test(title) ||
      INSTRUMENTAL_EDITION_TITLE_RE.test(title)
    ) {
      continue;
    }

    const artistField = readOptionalString(item, "artistName");
    const releaseField = readOptionalString(item, "releaseDate");
    const artworkField = readOptionalString(item, "artworkUrl100");
    if (!artistField.ok || !releaseField.ok || !artworkField.ok) continue;

    const artist = artistField.value;
    const rawThumb = artworkField.value;
    const candidate: AlbumCandidate = {
      album: {
        browseId,
        title,
        year: normalizeYear(releaseField.value),
        thumbnailUrl: upgradeThumbnailUrl(rawThumb),
        fallbackThumbnailUrl: rawThumb,
      },
      isVideoVersion: VIDEO_VERSION_SUFFIX_RE.test(title.trim()),
      isExplicit: item.collectionExplicitness === "explicit",
      trackCount: readTrackCount(item.trackCount),
      releaseTimestamp: parseReleaseTimestamp(releaseField.value),
    };

    const artistKey = normalizeMatchKey(artist);
    const titleKey = normalizeMatchKey(title);
    const baseTitleKey = normalizeBaseTitleKey(title);
    const groupKey = `${artistKey}::${baseTitleKey}`;
    const existing = groups.get(groupKey);
    if (!existing) {
      groups.set(groupKey, {
        candidate,
        artist,
        artistKey,
        titleKey,
        baseTitleKey,
        firstIndex: index,
      });
    } else if (shouldReplaceAlbum(existing.candidate, candidate)) {
      existing.candidate = candidate;
      existing.artist = artist;
      existing.titleKey = titleKey;
    }
  }

  const ranked = Array.from(groups.values()).map((entry) => {
    const isDemoted =
      !allowDemoted &&
      ALBUM_DEMOTE_RE.test(`${entry.candidate.album.title} ${entry.artist}`);
    const matchRank =
      entry.baseTitleKey === queryKey ||
      entry.titleKey === queryKey ||
      entry.artistKey === queryKey
        ? 0
        : entry.titleKey.startsWith(queryKey) ||
            entry.baseTitleKey.startsWith(queryKey) ||
            entry.artistKey.startsWith(queryKey)
          ? 1
          : 2;
    return {
      entry,
      demoteRank: isDemoted ? 1 : 0,
      matchRank,
    };
  });

  ranked.sort(
    (a, b) =>
      a.demoteRank - b.demoteRank ||
      a.matchRank - b.matchRank ||
      a.entry.firstIndex - b.entry.firstIndex
  );

  return ranked.slice(0, MAX_ALBUMS).map(({ entry }) => ({
    kind: "album",
    browseId: entry.candidate.album.browseId,
    title: entry.candidate.album.title,
    artist: entry.artist,
    year: entry.candidate.album.year ?? "",
    thumbnailUrl: entry.candidate.album.thumbnailUrl,
    fallbackThumbnailUrl: entry.candidate.album.fallbackThumbnailUrl,
  }));
}

interface RankedSongGroup {
  song: SongSuggestion;
  titleKey: string;
  isSingleAlbum: boolean;
  isExplicit: boolean;
  firstIndex: number;
}

function shouldReplaceSong(
  existing: RankedSongGroup,
  nextSingle: boolean,
  nextExplicit: boolean
): boolean {
  if (nextSingle !== existing.isSingleAlbum) {
    return !nextSingle;
  }
  if (nextExplicit !== existing.isExplicit) {
    return nextExplicit;
  }
  return false;
}

function rankSongSuggestions(
  results: readonly unknown[],
  queryKey: string
): SongSuggestion[] {
  const allowDemoted = QUERY_ALLOW_SONG_DEMOTED_RE.test(queryKey);
  const groups = new Map<string, RankedSongGroup>();

  for (let index = 0; index < results.length; index += 1) {
    const item = results[index];
    if (!isRecord(item)) continue;
    if (
      item.wrapperType !== "track" ||
      item.kind !== "song" ||
      item.isStreamable === false
    ) {
      continue;
    }

    const id = readNumericId(item.trackId);
    const title = readRequiredString(item, "trackName");
    if (!id || !title) continue;

    const artistField = readOptionalString(item, "artistName");
    const albumField = readOptionalString(item, "collectionName");
    const artworkField = readOptionalString(item, "artworkUrl100");
    if (!artistField.ok || !albumField.ok || !artworkField.ok) continue;

    const artist = artistField.value;
    const album = albumField.value;
    const albumId = readNumericId(item.collectionId) ?? "";
    const rawThumb = artworkField.value;
    const song: SongSuggestion = {
      kind: "song",
      id,
      title,
      artist,
      album,
      albumId,
      songName: artist ? `${title} ${artist}` : title,
      thumbnailUrl: upgradeThumbnailUrl(rawThumb),
      fallbackThumbnailUrl: rawThumb,
    };

    const isSingleAlbum = SINGLE_ALBUM_SUFFIX_RE.test(album);
    const isExplicit = item.trackExplicitness === "explicit";
    const artistKey = normalizeMatchKey(artist);
    const titleKey = normalizeMatchKey(title);
    const groupKey = `${artistKey}::${titleKey}`;
    const existing = groups.get(groupKey);
    if (!existing) {
      groups.set(groupKey, {
        song,
        titleKey,
        isSingleAlbum,
        isExplicit,
        firstIndex: index,
      });
    } else if (shouldReplaceSong(existing, isSingleAlbum, isExplicit)) {
      existing.song = song;
      existing.isSingleAlbum = isSingleAlbum;
      existing.isExplicit = isExplicit;
    }
  }

  const ranked = Array.from(groups.values()).map((entry) => {
    const isDemoted =
      !allowDemoted &&
      SONG_DEMOTE_RE.test(
        `${entry.song.title} ${entry.song.album} ${entry.song.artist}`
      );
    const matchRank =
      entry.titleKey === queryKey
        ? 0
        : entry.titleKey.startsWith(queryKey)
          ? 1
          : 2;
    return {
      entry,
      demoteRank: isDemoted ? 1 : 0,
      matchRank,
      singleRank: entry.isSingleAlbum ? 1 : 0,
    };
  });

  ranked.sort(
    (a, b) =>
      a.demoteRank - b.demoteRank ||
      a.matchRank - b.matchRank ||
      a.singleRank - b.singleRank ||
      a.entry.firstIndex - b.entry.firstIndex
  );

  return ranked.slice(0, MAX_SONGS).map(({ entry }) => entry.song);
}

type EntityFetchResult =
  | { ok: true; results: unknown[] }
  | { ok: false; retryAfterMs?: number };

async function fetchEntity(
  fetchImpl: typeof fetch,
  query: string,
  entity: "musicArtist" | "album" | "song",
  limit: number,
  timeoutMs: number
): Promise<EntityFetchResult> {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&country=us&media=music&entity=${entity}&limit=${limit}`;
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    if (response.status === 429) {
      return {
        ok: false,
        retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after")),
      };
    }
    return { ok: false };
  }
  const parsed: unknown = await response.json();
  if (!isRecord(parsed) || !Array.isArray(parsed.results)) {
    return { ok: false };
  }
  return { ok: true, results: parsed.results };
}

function hydrateArtistPortraits(
  response: SuggestResponse,
  query: string,
  portraitCache: Pick<TtlCache<ArtistPhotoPortrait>, "get">
): SuggestResponse {
  // Always re-read portraits so newly fetched photos show up without invalidating suggestions.json.
  const artists = response.artists.map((artist) => {
    const portrait = portraitCache.get(artist.browseId);
    if (portrait) {
      return {
        ...artist,
        thumbnailUrl: portrait.url,
        fallbackThumbnailUrl: portrait.fallbackUrl,
      };
    }
    return {
      ...artist,
      thumbnailUrl: "",
      fallbackThumbnailUrl: "",
    };
  });
  return { ...response, query, artists };
}

export function createSuggester(
  deps?: SuggestDeps
): (rawQuery: string) => Promise<SuggestResponse> {
  const fetchImpl = deps?.fetchImpl ?? upstreamFetch;
  const cache = deps?.cache ?? defaultSuggestCache;
  const portraitCache = deps?.portraitCache ?? defaultPortraitCache;
  const now = deps?.now ?? Date.now;
  const timeoutMs = deps?.timeoutMs ?? SUGGEST_TIMEOUT_MS;

  const inFlight = new Map<string, Promise<SuggestResponse>>();
  let rateLimitedUntil = 0;

  return async (rawQuery: string): Promise<SuggestResponse> => {
    const query = normalizeSuggestQuery(rawQuery);
    if (query.length < MIN_SUGGEST_QUERY_LENGTH) {
      return {
        query,
        artists: [],
        albums: [],
        songs: [],
        degraded: false,
      };
    }

    const cacheKey = query.toLowerCase();
    const cached = cache.get(cacheKey);
    if (cached !== undefined) {
      return hydrateArtistPortraits(cached, query, portraitCache);
    }

    const existing = inFlight.get(cacheKey);
    if (existing !== undefined) {
      const shared = await existing;
      return hydrateArtistPortraits(shared, query, portraitCache);
    }

    if (now() < rateLimitedUntil) {
      return {
        query,
        artists: [],
        albums: [],
        songs: [],
        degraded: true,
      };
    }

    const loadPromise = (async (): Promise<SuggestResponse> => {
      const [artistSettled, albumSettled, songSettled] =
        await Promise.allSettled([
          fetchEntity(
            fetchImpl,
            query,
            "musicArtist",
            ARTIST_FETCH_LIMIT,
            timeoutMs
          ),
          fetchEntity(fetchImpl, query, "album", ALBUM_FETCH_LIMIT, timeoutMs),
          fetchEntity(fetchImpl, query, "song", SONG_FETCH_LIMIT, timeoutMs),
        ]);

      let degraded = false;
      const readBucket = (
        settled: PromiseSettledResult<EntityFetchResult>
      ): { ok: boolean; results: unknown[] } => {
        if (settled.status !== "fulfilled") {
          degraded = true;
          return { ok: false, results: [] };
        }
        if (!settled.value.ok) {
          degraded = true;
          if (settled.value.retryAfterMs !== undefined) {
            rateLimitedUntil = Math.max(
              rateLimitedUntil,
              now() + settled.value.retryAfterMs
            );
          }
          return { ok: false, results: [] };
        }
        return { ok: true, results: settled.value.results };
      };

      const artistBucket = readBucket(artistSettled);
      const albumBucket = readBucket(albumSettled);
      const songBucket = readBucket(songSettled);
      // Skip the cross-check if album or song fetches failed so partial outages do not wipe valid artists.
      const evidenceArtistIds =
        albumBucket.ok && songBucket.ok
          ? collectEvidenceArtistIds(albumBucket.results, songBucket.results)
          : null;

      const response: SuggestResponse = {
        query,
        artists: rankArtistSuggestions(
          artistBucket.results,
          cacheKey,
          evidenceArtistIds
        ),
        albums: rankAlbumSuggestions(albumBucket.results, cacheKey),
        songs: rankSongSuggestions(songBucket.results, cacheKey),
        degraded,
      };

      if (!degraded) {
        cache.set(cacheKey, response);
      }
      return response;
    })();

    inFlight.set(cacheKey, loadPromise);
    try {
      const fresh = await loadPromise;
      return hydrateArtistPortraits(fresh, query, portraitCache);
    } finally {
      inFlight.delete(cacheKey);
    }
  };
}

export const getSuggestions = createSuggester();
