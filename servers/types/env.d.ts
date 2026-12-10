// The `Env` fields any server's own tool or client code reads. One file for all servers, since they
// are one package and one TypeScript program: a global `interface Env` declared once per server
// would merge, and any field typed differently in two of them would fail to compile.
//
// Only the fields server code touches belong here. MCP_SHARED_TOKEN, OAUTH_KV, OAUTH_PROVIDER and
// the ACCESS_* fields are the gateway's concern (apps/gateway/src/env.d.ts), never a server's.
import type { AnalyticsEngineLike, CacheNamespace } from "@iolab/mcp-kit";
import type { D1LikeDatabase } from "@iolab/credentials";

export {};

declare global {
  interface Env {
    /**
     * Unbound in production on purpose: `cached()` then uses the Workers Cache API, never KV (see
     * apps/gateway/wrangler.jsonc). Tests inject an in-memory fake through it.
     */
    MCP_CACHE?: CacheNamespace;
    /**
     * Per-tool-call metrics (Analytics Engine dataset `iolab_mcp_tool_calls`). Bound in
     * apps/gateway/wrangler.jsonc, unbound in tests, where `instrumentTools` writes nothing.
     */
    TOOL_METRICS?: AnalyticsEngineLike;
    /** The shared credentials database (packages/credentials). nz-govt-mcp never reads it. */
    CREDENTIALS_DB: D1LikeDatabase;
    /** Decrypts CREDENTIALS_DB values. A `wrangler secret put` secret on the gateway. */
    ENCRYPTION_KEY: string;
    /** Where the credential portal lives, for "set this key at …" error messages. */
    PORTAL_URL: string;
    /** ia-mcp and nz-govt-mcp: the home proxy in front of web.archive.org and data.govt.nz. */
    WAYBACK_PROXY_URL?: string;
    WAYBACK_PROXY_KEY?: string;
  }
}
