// Bindings (KV, D1, Durable Objects) are generated into worker-configuration.d.ts by
// `wrangler types`. Secrets aren't declared in wrangler.jsonc, so they're typed here by hand —
// this is now the ONE place they're declared, shared by every registered server (via `Env`), the
// mounted portal, and the OAuth machinery in @iolab/mcp-kit.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { AnalyticsEngineLike, CacheNamespace } from "@iolab/mcp-kit";

export {};

declare global {
  interface Env {
    /**
     * Tool-call metrics dataset. Declared here only while the `analytics_engine_datasets` binding
     * is commented out in wrangler.jsonc (Analytics Engine is not yet enabled on the account).
     * Delete this when the binding is turned back on: `wrangler types` then declares it, and two
     * different declarations would clash.
     */
    TOOL_METRICS?: AnalyticsEngineLike;
    /** Shared bearer token every MCP client must present. Set via `wrangler secret put MCP_SHARED_TOKEN`. */
    MCP_SHARED_TOKEN: string;
    /**
     * Base URL of this deployed gateway, used only to build the actionable link in
     * missing-credential error messages. Set via `wrangler secret put PORTAL_URL`.
     */
    PORTAL_URL: string;
    /**
     * Base64-encoded 32-byte AES-256-GCM key used to encrypt/decrypt every credential at rest.
     * Set via `wrangler secret put ENCRYPTION_KEY` (generate with `generateEncryptionKey()` from
     * @iolab/credentials).
     */
    ENCRYPTION_KEY: string;
    /**
     * Bare base domain (no protocol, no subdomain) this gateway is deployed behind, e.g.
     * "example.com" for a gateway at mcp.example.com. Set via `wrangler secret put BASE_DOMAIN`.
     */
    BASE_DOMAIN: string;
    /**
     * Optional home proxy that ia-mcp sends web.archive.org requests through, because Wayback
     * rate-limits Cloudflare's shared egress IPs. nz-govt-mcp also sends data.govt.nz CKAN calls
     * through it (under `/__datagovt/`), because data.govt.nz bot-blocks Cloudflare egress.
     * Unset means direct. Needs WAYBACK_PROXY_KEY too.
     * Set via `wrangler secret put WAYBACK_PROXY_URL`.
     */
    WAYBACK_PROXY_URL?: string;
    /** Shared secret for that proxy (`X-Wayback-Key`). Set via `wrangler secret put WAYBACK_PROXY_KEY`. */
    WAYBACK_PROXY_KEY?: string;
    /**
     * Never bound in production: there is deliberately no MCP_CACHE KV namespace in wrangler.jsonc,
     * so `cached()` in @iolab/mcp-kit uses the Workers Cache API. Declared optional so server code
     * that passes `env.MCP_CACHE` typechecks here; tests inject a fake through it.
     */
    MCP_CACHE?: CacheNamespace;
    /** Set per request for /authorize only; see `buildMultiServerOAuthWorker` in @iolab/mcp-kit. */
    OAUTH_PROVIDER?: OAuthHelpers;
    /**
     * This gateway's Cloudflare Zero Trust team domain, e.g. `myteam.cloudflareaccess.com`, used
     * to verify the Access JWT on /authorize and (via the portal's own check) /admin/*.
     * Set via `wrangler secret put ACCESS_TEAM_DOMAIN`.
     */
    ACCESS_TEAM_DOMAIN: string;
    /**
     * Audience (AUD) tag of the one Access application scoped to /authorize.
     * Set via `wrangler secret put ACCESS_AUD`.
     */
    ACCESS_AUD: string;
    /**
     * The single operator email allowed to complete the OAuth login at /authorize (and, via the
     * portal's own check, to use /admin/*). Set via `wrangler secret put ACCESS_EMAIL`.
     */
    ACCESS_EMAIL: string;
  }
}
