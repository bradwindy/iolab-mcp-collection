import { describe, expect, it, vi } from "vitest";
import { cached, edgeCache, type CacheNamespace, type EdgeCacheStorage } from "../src/cache.js";

function memoryCache(): CacheNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key) => store.get(key) ?? null,
    put: async (key, value) => {
      store.set(key, value);
    },
  };
}

describe("cached", () => {
  it("calls the fetcher on a miss and stores the result", async () => {
    const cache = memoryCache();
    const fetcher = vi.fn().mockResolvedValue({ value: 42 });

    const result = await cached(cache, "key", 60, fetcher);

    expect(result).toEqual({ value: 42 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("returns the cached value without calling the fetcher again", async () => {
    const cache = memoryCache();
    const fetcher = vi.fn().mockResolvedValue({ value: 42 });

    await cached(cache, "key", 60, fetcher);
    const second = await cached(cache, "key", 60, fetcher);

    expect(second).toEqual({ value: 42 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("refetches when the cache entry is corrupt", async () => {
    const cache = memoryCache();
    await cache.put("key", "{not json");
    const fetcher = vi.fn().mockResolvedValue({ value: 7 });

    const result = await cached(cache, "key", 60, fetcher);

    expect(result).toEqual({ value: 7 });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("cached when the store fails", () => {
  it("still returns the upstream value when the store's read throws", async () => {
    const cache: CacheNamespace = {
      get: async () => {
        throw new Error("KV GET failed: 429 Too Many Requests");
      },
      put: async () => undefined,
    };
    const fetcher = vi.fn().mockResolvedValue({ value: 1 });

    await expect(cached(cache, "key", 60, fetcher)).resolves.toEqual({ value: 1 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("still returns the upstream value when the store's write throws (e.g. a daily write limit)", async () => {
    const cache: CacheNamespace = {
      get: async () => null,
      put: async () => {
        throw new Error("KV PUT failed: 429 Too Many Requests");
      },
    };

    await expect(cached(cache, "key", 60, async () => ({ value: 2 }))).resolves.toEqual({ value: 2 });
  });

  it("does not swallow an upstream failure", async () => {
    const cache = memoryCache();
    await expect(cached(cache, "key", 60, () => Promise.reject(new Error("upstream 500")))).rejects.toThrow("upstream 500");
  });
});

/** In-memory stand-in for the Workers Cache API that honours Cache-Control max-age. */
function fakeCacheStorage(now: () => number = Date.now) {
  const entries = new Map<string, { body: string; expiresAt: number; cacheControl: string | null }>();
  const storage: EdgeCacheStorage = {
    async match(request) {
      const url = typeof request === "string" ? request : request.url;
      const entry = entries.get(url);
      if (!entry || entry.expiresAt <= now()) return undefined;
      return new Response(entry.body);
    },
    async put(request, response) {
      const url = typeof request === "string" ? request : request.url;
      const cacheControl = response.headers.get("cache-control");
      const maxAge = Number(/max-age=(\d+)/.exec(cacheControl ?? "")?.[1] ?? 0);
      entries.set(url, { body: await response.text(), expiresAt: now() + maxAge * 1000, cacheControl });
    },
  };
  return { storage, entries };
}

describe("edgeCache", () => {
  it("round-trips a value and serves a second cached() call without refetching", async () => {
    const { storage } = fakeCacheStorage();
    const cache = edgeCache(storage);
    const fetcher = vi.fn().mockResolvedValue({ title: "Aotearoa" });

    await cached(cache, "wikimedia:document:en.wikipedia.org:Aotearoa", 1800, fetcher);
    const second = await cached(cache, "wikimedia:document:en.wikipedia.org:Aotearoa", 1800, fetcher);

    expect(second).toEqual({ title: "Aotearoa" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("stores the entry with the requested TTL as Cache-Control max-age", async () => {
    const { storage, entries } = fakeCacheStorage();

    await edgeCache(storage).put("k", "v", { expirationTtl: 60 });

    expect([...entries.values()][0]?.cacheControl).toBe("max-age=60");
  });

  it("falls back to the default TTL when given a non-numeric one", async () => {
    const { storage, entries } = fakeCacheStorage();

    await edgeCache(storage).put("k", "v", { expirationTtl: Number.NaN });

    expect([...entries.values()][0]?.cacheControl).toBe("max-age=1800");
  });

  it("keeps keys that differ only in characters a URL would otherwise merge apart", async () => {
    const { storage } = fakeCacheStorage();
    const cache = edgeCache(storage);

    await cache.put("a/b?c", "one");
    await cache.put("a/b#c", "two");
    await cache.put("Kākā (bird)", "three");

    expect(await cache.get("a/b?c")).toBe("one");
    expect(await cache.get("a/b#c")).toBe("two");
    expect(await cache.get("Kākā (bird)")).toBe("three");
  });

  it("treats a runtime with no Cache API as an always-missing cache", async () => {
    const original = (globalThis as { caches?: unknown }).caches;
    vi.stubGlobal("caches", undefined);
    try {
      const cache = edgeCache();
      await cache.put("k", "v");
      expect(await cache.get("k")).toBeNull();
      const fetcher = vi.fn().mockResolvedValue(3);
      expect(await cached(undefined, "k", 60, fetcher)).toBe(3);
      expect(await cached(undefined, "k", 60, fetcher)).toBe(3);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.stubGlobal("caches", original);
      vi.unstubAllGlobals();
    }
  });
});

describe("edgeCache memory layer", () => {
  function countingStorage() {
    const entries = new Map<string, Response>();
    const storage: EdgeCacheStorage & { matches: number } = {
      matches: 0,
      async match(request) {
        storage.matches += 1;
        return entries.get(String(request))?.clone();
      },
      async put(request, response) {
        entries.set(String(request), response);
      },
    };
    return storage;
  }

  it("answers a repeat read from memory without asking the Cache API again", async () => {
    const storage = countingStorage();
    const cache = edgeCache(storage);

    await cache.put("k", '{"v":1}', { expirationTtl: 60 });
    expect(await cache.get("k")).toBe('{"v":1}');
    expect(await cache.get("k")).toBe('{"v":1}');

    expect(storage.matches).toBe(0);
  });

  it("never serves a memory entry past the TTL it was stored with", async () => {
    let clock = 0;
    const storage = countingStorage();
    const cache = edgeCache(storage, { now: () => clock });

    await cache.put("k", '{"v":1}', { expirationTtl: 10 });
    clock = 10_001;
    await cache.get("k");

    expect(storage.matches).toBe(1);
  });

  it("copies a Cache API hit into memory for at most maxHitTtlSeconds", async () => {
    let clock = 0;
    const storage = countingStorage();
    await edgeCache(storage).put("k", '{"v":1}', { expirationTtl: 3600 });
    const cache = edgeCache(storage, { now: () => clock, maxHitTtlSeconds: 30 });

    await cache.get("k");
    await cache.get("k");
    expect(storage.matches).toBe(1);

    clock = 30_001;
    await cache.get("k");
    expect(storage.matches).toBe(2);
  });

  it("keeps a Cache API hit in memory only for the time its entry has left", async () => {
    let clock = 0;
    const storage = countingStorage();
    await edgeCache(storage, { now: () => clock }).put("k", '{"v":1}', { expirationTtl: 60 });
    const otherIsolate = edgeCache(storage, { now: () => clock });

    clock = 55_000; // 5 s left on the entry
    await otherIsolate.get("k");
    clock = 59_000;
    await otherIsolate.get("k");
    expect(storage.matches).toBe(1);

    clock = 60_001; // past the entry's expiry: memory must not answer
    await otherIsolate.get("k");
    expect(storage.matches).toBe(2);
  });

  it("does not keep a Cache API hit with no known expiry in memory", async () => {
    const storage = countingStorage();
    await storage.put("https://mcp-cache.internal/k", new Response("1", { headers: { "cache-control": "max-age=3600" } }));
    const cache = edgeCache(storage);

    await cache.get("k");
    await cache.get("k");
    expect(storage.matches).toBe(2);
  });

  it("evicts the least recently used entry once full", async () => {
    const storage = countingStorage();
    const cache = edgeCache(storage, { maxEntries: 2 });

    await cache.put("a", "1", { expirationTtl: 60 });
    await cache.put("b", "2", { expirationTtl: 60 });
    await cache.get("a");
    await cache.put("c", "3", { expirationTtl: 60 });
    storage.matches = 0;

    await cache.get("a");
    await cache.get("c");
    expect(storage.matches).toBe(0);
    await cache.get("b");
    expect(storage.matches).toBe(1);
  });

  it("keeps nothing in memory when the runtime has no Cache API", async () => {
    const cache = edgeCache();
    await cache.put("k", "1", { expirationTtl: 60 });
    expect(await cache.get("k")).toBeNull();
  });
});
