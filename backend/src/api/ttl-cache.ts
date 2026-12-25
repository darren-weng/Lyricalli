import fs from "fs";
import path from "path";

export interface TtlCacheOptions<V> {
  defaultTtlMs: number;
  maxEntries?: number;
  now?: () => number;
  filePath?: string | null;
  validate?: (value: unknown) => value is V;
  flushDebounceMs?: number;
}

export interface TtlCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V, ttlMs?: number): void;
  delete(key: string): void;
  getOrLoad(
    key: string,
    loader: () => Promise<V>,
    ttlMs?: number
  ): Promise<V>;
  flushSync(): void;
  size(): number;
}

interface StoredEntry<V> {
  value: V;
  expiresAt: number;
}

interface DiskPayload {
  version: 1;
  entries: Array<[string, StoredEntry<unknown>]>;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_FLUSH_DEBOUNCE_MS = 25;

export function getCacheDir(): string | null {
  const override = process.env.LYRICALLI_CACHE_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.env.NODE_ENV === "test") {
    return null;
  }
  return path.resolve(process.cwd(), ".cache", "lyricalli");
}

export function getDefaultCacheFile(filename: string): string | null {
  const dir = getCacheDir();
  return dir ? path.join(dir, filename) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createTtlCache<V>(options: TtlCacheOptions<V>): TtlCache<V> {
  const defaultTtlMs = Math.max(0, options.defaultTtlMs);
  const maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
  const now = options.now ?? Date.now;
  const filePath = options.filePath ?? null;
  const validate = options.validate;
  const flushDebounceMs = Math.max(0, options.flushDebounceMs ?? DEFAULT_FLUSH_DEBOUNCE_MS);

  const entries = new Map<string, StoredEntry<V>>();
  const inFlight = new Map<string, Promise<V>>();
  let flushTimer: NodeJS.Timeout | null = null;
  let dirty = false;

  function loadFromDisk(): void {
    if (!filePath) return;
    let rawText: string;
    try {
      rawText = fs.readFileSync(filePath, "utf8");
    } catch {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }

    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      return;
    }

    const currentTime = now();
    for (const item of parsed.entries) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [key, entry] = item;
      if (typeof key !== "string" || !isRecord(entry)) continue;
      if (typeof entry.expiresAt !== "number" || !Number.isFinite(entry.expiresAt)) continue;
      if (currentTime >= entry.expiresAt) continue;
      if (validate && !validate(entry.value)) continue;
      entries.set(key, { value: entry.value as V, expiresAt: entry.expiresAt });
    }

    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  function flushSync(): void {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!filePath || !dirty) return;
    dirty = false;

    const currentTime = now();
    const serialized: Array<[string, StoredEntry<V>]> = [];
    for (const [key, entry] of entries) {
      if (currentTime < entry.expiresAt) {
        serialized.push([key, entry]);
      }
    }

    const payload: DiskPayload = {
      version: 1,
      entries: serialized,
    };

    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), "utf8");
      fs.renameSync(tmpPath, filePath);
    } catch (error: unknown) {
      console.warn(`Cache write failed (${filePath}):`, error);
    }
  }

  function scheduleFlush(): void {
    if (!filePath) return;
    dirty = true;
    if (flushDebounceMs === 0) {
      flushSync();
      return;
    }
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushSync();
    }, flushDebounceMs);
    if (typeof flushTimer.unref === "function") {
      flushTimer.unref();
    }
  }

  loadFromDisk();

  function get(key: string): V | undefined {
    const entry = entries.get(key);
    if (entry === undefined) return undefined;
    if (now() >= entry.expiresAt) {
      entries.delete(key);
      scheduleFlush();
      return undefined;
    }
    // Refresh insertion order for simple LRU eviction.
    entries.delete(key);
    entries.set(key, entry);
    return entry.value;
  }

  function set(key: string, value: V, ttlMs = defaultTtlMs): void {
    const safeTtl = Math.max(0, ttlMs);
    if (safeTtl === 0) {
      entries.delete(key);
      scheduleFlush();
      return;
    }
    entries.delete(key);
    entries.set(key, { value, expiresAt: now() + safeTtl });
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
    scheduleFlush();
  }

  function remove(key: string): void {
    if (entries.delete(key)) {
      scheduleFlush();
    }
  }

  function getOrLoad(
    key: string,
    loader: () => Promise<V>,
    ttlMs = defaultTtlMs
  ): Promise<V> {
    const cached = get(key);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const existing = inFlight.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const promise = loader().then(
      (value) => {
        set(key, value, ttlMs);
        inFlight.delete(key);
        return value;
      },
      (error: unknown) => {
        inFlight.delete(key);
        throw error;
      }
    );
    inFlight.set(key, promise);
    return promise;
  }

  return {
    get,
    set,
    delete: remove,
    getOrLoad,
    flushSync,
    size: () => entries.size,
  };
}
