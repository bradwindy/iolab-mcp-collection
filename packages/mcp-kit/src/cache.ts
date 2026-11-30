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

/**
 * A `CacheNamespace` backed by the Workers Cache API (`caches.default`) instead of Workers KV.
 *
 * Why not KV: the free plan allows 1,000 KV writes a day for the **whole account**, shared with
 * the gateway's OAUTH_KV. Every cache miss used to be a KV write, so one agent reading ~1,300
 * different Wikipedia pages in an evening (2026-11-30) used the whole allowance and blocked OAuth
 * sign-ins until midnight UTC. The Cache API has no write quota.
 *
 * Trade-off: Cache API entries live in one Cloudflare data centre, not globally, so a lookup
 * served from another location misses and goes upstream. Fine for a cache that only absorbs
 * repeat calls. Entries may also be evicted before their TTL.
 *
 * `storage` is injectable for tests; production passes nothing and gets `caches.default`. Where
 * the runtime has no Cache API at all, every lookup misses (see `cached`).
 */
export function edgeCache(storage?: EdgeCacheStorage): CacheNamespace {
  const store = (): EdgeCacheStorage | undefined =>
    storage ?? (globalThis as { caches?: { default?: EdgeCacheStorage } }).caches?.default;
  const keyUrl = (key: string) => EDGE_CACHE_ORIGIN + encodeURIComponent(key);
  return {
    async get(key) {
      const cache = store();
      if (!cache) return null;
      const hit = await cache.match(keyUrl(key));
      return hit ? hit.text() : null;
    },
    async put(key, value, opts) {
      const cache = store();
      if (!cache) return;
      const requested = Math.floor(opts?.expirationTtl ?? CACHE_TTL.SLOW_MOVING);
      const ttl = Number.isFinite(requested) ? Math.max(1, requested) : CACHE_TTL.SLOW_MOVING;
      await cache.put(
        keyUrl(key),
        new Response(value, {
          headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` },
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
