export interface CacheNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

/**
 * The slice of the Workers Cache API that `edgeCache` needs. Typed here rather than taken from
 * `@cloudflare/workers-types`, which this repo deliberately avoids depending on.
 */
export interface EdgeCacheStorage {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
}

/** Synthetic host for cache keys. Never fetched, it only namespaces entries in the Cache API. */
const EDGE_CACHE_ORIGIN = "https://mcp-cache.internal/";

/** Options for the in-memory layer `edgeCache` keeps in front of the Cache API. */
export interface MemoryLayerOptions {
  /** Most entries kept. 0 turns the memory layer off. */
  maxEntries?: number;
  /**
   * Most characters kept across all entries (about 4 MB as UTF-16), so a few huge pages cannot
   * crowd the isolate, whose memory every Durable Object in it shares (128 MB in all).
   */
  maxChars?: number;
  /**
   * Longest any entry stays in memory, whatever its Cache API TTL: a fix upstream shows up in every
   * isolate within this time. A copy made from a Cache API hit also never outlives the entry.
   */
  maxHitTtlSeconds?: number;
  /** The clock, for tests. */
  now?: () => number;
}

/**
 * A small least-recently-used map of cache entries with their own expiry, kept in the isolate's
 * memory. A repeat call in the same isolate (an agent paging through results, or retrying) is then
 * answered without the Cache API round trip at all.
 */
function memoryLayer(opts: MemoryLayerOptions) {
  const maxEntries = opts.maxEntries ?? 256;
  const maxChars = opts.maxChars ?? 2_000_000;
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { value: string; expiresAt: number }>();
  let chars = 0;

  function remove(key: string) {
    const entry = entries.get(key);
    if (!entry) return;
    chars -= entry.value.length;
    entries.delete(key);
  }

  return {
    get(key: string): string | null {
      const entry = entries.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= now()) {
        remove(key);
        return null;
      }
      // Re-insert so the Map's order stays least-recently-used first.
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key: string, value: string, ttlSeconds: number) {
      remove(key);
      if (maxEntries <= 0 || value.length > maxChars || ttlSeconds <= 0) return;
      entries.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
      chars += value.length;
      for (const oldest of entries.keys()) {
        if (entries.size <= maxEntries && chars <= maxChars) break;
        remove(oldest);
      }
    },
  };
}

/**
 * A `CacheNamespace` backed by the Workers Cache API (`caches.default`) instead of Workers KV, with
 * a small in-memory layer in front of it.
 *
 * Why not KV: the free plan allows 1,000 KV writes a day for the **whole account**, shared with
 * the gateway's OAUTH_KV. Every cache miss used to be a KV write, so one agent reading ~1,300
 * different Wikipedia pages in an evening (2026-11-30) used the whole allowance and blocked OAuth
 * sign-ins until midnight UTC. The Cache API has no write quota.
 *
 * Trade-off: Cache API entries live in one Cloudflare data centre, not globally, so a lookup
 * served from another location misses and goes upstream. Fine for a cache that only absorbs
 * repeat calls. Entries may also be evicted before their TTL. The memory layer is per isolate and
 * lost whenever the isolate is, so it only ever saves time, never changes an answer: an entry is
 * never served past the expiry it was stored with. Each Cache API entry carries that expiry in an
 * `x-expires-at` header, so a copy made from a hit lives only for the time the entry has left
 * (and at most `maxHitTtlSeconds`, the cap on every memory entry).
 *
 * `storage` is injectable for tests; production passes nothing and gets `caches.default`. Where
 * the runtime has no Cache API at all, every lookup misses (see `cached`).
 */
export function edgeCache(storage?: EdgeCacheStorage, memoryOptions: MemoryLayerOptions = {}): CacheNamespace {
  const store = (): EdgeCacheStorage | undefined =>
    storage ?? (globalThis as { caches?: { default?: EdgeCacheStorage } }).caches?.default;
  const keyUrl = (key: string) => EDGE_CACHE_ORIGIN + encodeURIComponent(key);
  const memory = memoryLayer(memoryOptions);
  const maxHitTtl = memoryOptions.maxHitTtlSeconds ?? 60;
  const now = memoryOptions.now ?? Date.now;
  return {
    async get(key) {
      // No Cache API means no caching at all, memory included (see `cached`), so tests that run
      // outside workerd never see an answer cached by an earlier test.
      const cache = store();
      if (!cache) return null;
      const remembered = memory.get(key);
      if (remembered !== null) return remembered;
      const hit = await cache.match(keyUrl(key));
      if (!hit) return null;
      const value = await hit.text();
      // Entries written before x-expires-at existed have no known expiry: not kept in memory.
      const expiresAt = Number(hit.headers.get("x-expires-at"));
      if (Number.isFinite(expiresAt) && expiresAt > 0) {
        memory.set(key, value, Math.min(Math.floor((expiresAt - now()) / 1000), maxHitTtl));
      }
      return value;
    },
    async put(key, value, opts) {
      const requested = Math.floor(opts?.expirationTtl ?? CACHE_TTL.SLOW_MOVING);
      const ttl = Number.isFinite(requested) ? Math.max(1, requested) : CACHE_TTL.SLOW_MOVING;
      const cache = store();
      if (!cache) return;
      memory.set(key, value, Math.min(ttl, maxHitTtl));
      await cache.put(
        keyUrl(key),
        new Response(value, {
          headers: {
            "content-type": "application/json",
            "cache-control": `max-age=${ttl}`,
            "x-expires-at": String(now() + ttl * 1000),
          },
        }),
      );
    },
  };
}

const defaultEdgeCache = edgeCache();

/**
 * The store to use for an optional `env.MCP_CACHE`: the injected one if a test supplied it,
 * otherwise the shared Cache API store. For code that reads and writes keys directly instead of
 * through `cached` (e.g. ia-mcp's Wayback cooldown).
 */
export function cacheStore(cache: CacheNamespace | undefined): CacheNamespace {
  return cache ?? defaultEdgeCache;
}

/**
 * Cache-aside an upstream call behind the Workers Cache API.
 *
 * `cache` is normally `env.MCP_CACHE`, which production leaves **unbound** (there is deliberately
 * no MCP_CACHE KV namespace in apps/gateway/wrangler.jsonc any more), so it falls back to
 * `edgeCache()`. Tests pass an in-memory fake through the same field.
 *
 * A cache that fails to read or write never fails the tool call: the read counts as a miss and a
 * failed write is logged and ignored. Corrupt entries refetch.
 *
 * Concurrent calls for the same key are deliberately not joined into one upstream call: each MCP
 * session is its own Durable Object, several can share an isolate, and workerd ties I/O to the
 * request that started it. A call waiting on another session's fetch would fail or hang when that
 * session's request ends first.
 */
export async function cached<T>(
  cache: CacheNamespace | undefined,
  key: string,
  ttlSeconds: number,
  fetcher: () => Promise<T>,
): Promise<T> {
  const store = cacheStore(cache);
  let existing: string | null = null;
  try {
    existing = await store.get(key);
  } catch (err) {
    console.warn(JSON.stringify({ event: "cache_error", op: "get", key: logKey(key), error: errorMessage(err) }));
  }
  if (existing !== null) {
    try {
      const value = JSON.parse(existing) as T;
      console.log(JSON.stringify({ event: "cache_hit", key: logKey(key) }));
      return value;
    } catch {
      // Corrupt cache entry: fall through and refetch.
    }
  }
  console.log(JSON.stringify({ event: "cache_miss", key: logKey(key) }));
  return fetchAndStore(store, key, ttlSeconds, fetcher);
}

async function fetchAndStore<T>(store: CacheNamespace, key: string, ttlSeconds: number, fetcher: () => Promise<T>): Promise<T> {
  const value = await fetcher();
  try {
    await store.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds });
  } catch (err) {
    console.warn(JSON.stringify({ event: "cache_error", op: "put", key: logKey(key), error: errorMessage(err) }));
  }
  return value;
}

/** Cache keys can embed long query text; keep log lines short. */
function logKey(key: string): string {
  return key.length > 120 ? `${key.slice(0, 120)}…` : key;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const CACHE_TTL = {
  /** Reference data that changes rarely: area codes, dataset schemas, station lists. */
  METADATA: 60 * 60 * 24,
  /** Data that refreshes hourly or so: daily counts, aggregate snapshots. */
  SLOW_MOVING: 60 * 30,
  /**
   * Near-real-time feeds: quakes, traffic, vehicle positions. Cache only to absorb bursts.
   * 60 was originally KV's `expirationTtl` floor. The Cache API has no such floor, but 60 still
   * suits feeds that upstream refreshes about once a minute.
   */
  NEAR_REALTIME: 60,
} as const;
