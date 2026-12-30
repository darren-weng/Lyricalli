import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createTtlCache } from "../ttl-cache";

test("createTtlCache enforces TTL expiry, LRU eviction, and single-flight deduplication", async () => {
  let clock = 1_000;
  let loads = 0;
  let release: ((value: string) => void) | null = null;

  const cache = createTtlCache<string>({
    defaultTtlMs: 500,
    maxEntries: 2,
    now: () => clock,
  });

  const p1 = cache.getOrLoad("a", () => {
    loads += 1;
    return new Promise<string>((resolve) => {
      release = resolve;
    });
  });
  const p2 = cache.getOrLoad("a", async () => {
    loads += 1;
    return "wrong";
  });
  assert.equal(loads, 1);
  if (!release) {
    throw new Error("Expected loader promise to start");
  }
  const done: (value: string) => void = release;
  done("alpha");
  assert.deepEqual(await Promise.all([p1, p2]), ["alpha", "alpha"]);

  cache.set("b", "beta");
  assert.equal(cache.get("a"), "alpha");
  cache.set("c", "gamma");
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), "alpha");
  assert.equal(cache.get("c"), "gamma");

  clock = 1_500;
  assert.equal(cache.get("a"), undefined);
});

test("createTtlCache persists valid entries atomically to disk and ignores corrupt payloads", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyricalli-cache-test-"));
  const filePath = path.join(dir, "store.json");
  let clock = 10_000;

  try {
    const first = createTtlCache<{ label: string }>({
      defaultTtlMs: 1_000,
      now: () => clock,
      filePath,
      flushDebounceMs: 0,
      validate: (value): value is { label: string } =>
        typeof value === "object" &&
        value !== null &&
        "label" in value &&
        typeof value.label === "string",
    });
    first.set("fresh", { label: "ok" }, 500);
    first.set("short", { label: "gone" }, 100);

    clock = 10_200;
    const second = createTtlCache<{ label: string }>({
      defaultTtlMs: 1_000,
      now: () => clock,
      filePath,
      validate: (value): value is { label: string } =>
        typeof value === "object" &&
        value !== null &&
        "label" in value &&
        typeof value.label === "string",
    });
    assert.deepEqual(second.get("fresh"), { label: "ok" });
    assert.equal(second.get("short"), undefined);

    fs.writeFileSync(filePath, "{corrupt json", "utf8");
    const recovered = createTtlCache<{ label: string }>({
      defaultTtlMs: 1_000,
      now: () => clock,
      filePath,
    });
    assert.equal(recovered.size(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createTtlCache does not cache loader rejections", async () => {
  let calls = 0;
  const cache = createTtlCache<string>({ defaultTtlMs: 1_000 });

  await assert.rejects(
    cache.getOrLoad("k", async () => {
      calls += 1;
      throw new Error("boom");
    }),
    /boom/
  );
  const value = await cache.getOrLoad("k", async () => {
    calls += 1;
    return "ok";
  });
  assert.equal(value, "ok");
  assert.equal(calls, 2);
});
