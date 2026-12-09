import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import type { McpServerRegistration } from "@iolab/mcp-kit/oauth";
import { createInternetArchiveServer } from "@iolab/servers/ia";
import { createNzCultureServer } from "@iolab/servers/nz-culture";
import { createNzEnvironmentServer } from "@iolab/servers/nz-environment";
import { createNzGeoServer } from "@iolab/servers/nz-geo";
import { createNzGovtServer } from "@iolab/servers/nz-govt";
import { createNzMarketsServer } from "@iolab/servers/nz-markets";
import { createNzStatsServer } from "@iolab/servers/nz-stats";
import { createNzTransportServer } from "@iolab/servers/nz-transport";
import { createWikimediaServer } from "@iolab/servers/wikimedia";

/**
 * Serves one MCP server statelessly at `/{slug}/mcp`: every request gets a fresh `McpServer` from
 * `create`, answers, and is gone. No Durable Object, no session. Before this, each MCP session was
 * its own Durable Object, which cost about 460 DO calls for every tool call (13,355 DO calls for 29
 * tool calls in the week to 2026-12-09), for state no server ever kept.
 *
 * 2025-era clients (Claude Code, claude.ai) are served by the SDK's stateless lane: POST works as
 * before, the response carries no `mcp-session-id`, and GET/DELETE answer 405, which the MCP spec
 * lets a server do. A client still holding an old session id keeps working, because a stateless
 * transport never checks it.
 *
 * `allowedOriginHostnames: "*"`: the Origin check guards servers that trust ambient browser
 * credentials (cookies, a local network). Every request here must carry a bearer or OAuth token in
 * the Authorization header, checked before this handler runs, so a browser page cannot ride one.
 */
function stateless(slug: string, create: (env: Env) => McpServer): McpServerRegistration<Env> {
  const route = `/${slug}/mcp`;
  return {
    slug,
    handler: {
      fetch(request, env, ctx) {
        return createMcpHandler(() => create(env), {
          route,
          allowedOriginHostnames: "*",
          // SSE comment frames while a slow tool runs (Wayback back-off can take tens of seconds),
          // so no client or proxy idle timeout drops the stream. McpAgent used to send these.
          keepAliveMs: 15_000,
          // The handler answers any failure with a bare 500 and logs nothing itself.
          onerror: (error) =>
            console.error(JSON.stringify({ event: "mcp_handler_error", server: slug, error: error.message })),
        })(request, env, ctx);
      },
    },
  };
}

/**
 * The gateway's server registry: URL slug (→ `/{slug}/mcp`) and the function that builds that
 * server's tools. `slug` here must exactly match the corresponding manifest entry's `pathPrefix` in
 * apps/portal/src/manifest.ts — one is what the gateway actually routes, the other is what the
 * portal displays; a mismatch means the Connect page renders a URL the gateway doesn't serve.
 */
export const SERVERS: readonly McpServerRegistration<Env>[] = [
  stateless("ia", createInternetArchiveServer),
  stateless("nz-culture", createNzCultureServer),
  stateless("nz-environment", createNzEnvironmentServer),
  stateless("nz-geo", createNzGeoServer),
  stateless("nz-govt", createNzGovtServer),
  stateless("nz-markets", createNzMarketsServer),
  stateless("nz-stats", createNzStatsServer),
  stateless("nz-transport", createNzTransportServer),
  stateless("wikimedia", createWikimediaServer),
];
