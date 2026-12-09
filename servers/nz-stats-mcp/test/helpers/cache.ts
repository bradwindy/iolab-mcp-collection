import type { StatsTestEnv } from "./env.js";

/**
 * Empties the test cache. Tools in this server cache upstream responses in MCP_CACHE keyed on
 * request params, and the cache lives for the whole test file, so without clearing it between
 * tests an earlier test's cached response silently satisfies a later test's request and its fetch
 * mock is never called. Call this in `afterEach` in any test file that stubs `fetch` and exercises
 * a tool that calls `cached()`.
 */
export async function clearCache(env: StatsTestEnv): Promise<void> {
  const { keys } = await env.MCP_CACHE.list();
  await Promise.all(keys.map((key) => env.MCP_CACHE.delete(key.name)));
}
