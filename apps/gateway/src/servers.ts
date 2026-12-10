import type { McpServerRegistration } from "@iolab/mcp-kit/oauth";
import { InternetArchiveMcp } from "@iolab/servers/ia";
import { NzCultureMcp } from "@iolab/servers/nz-culture";
import { NzEnvironmentMcp } from "@iolab/servers/nz-environment";
import { NzGeoMcp } from "@iolab/servers/nz-geo";
import { NzGovtMcp } from "@iolab/servers/nz-govt";
import { NzMarketsMcp } from "@iolab/servers/nz-markets";
import { NzStatsMcp } from "@iolab/servers/nz-stats";
import { NzTransportMcp } from "@iolab/servers/nz-transport";
import { WikimediaMcp } from "@iolab/servers/wikimedia";

// Re-exported so src/index.ts can name every Durable Object class as a top-level export — required
// by wrangler.jsonc's durable_objects.bindings[].class_name, which must resolve against the
// Worker's `main` module directly.
export {
  InternetArchiveMcp,
  NzCultureMcp,
  NzEnvironmentMcp,
  NzGeoMcp,
  NzGovtMcp,
  NzMarketsMcp,
  NzStatsMcp,
  NzTransportMcp,
  WikimediaMcp,
};

/**
 * The gateway's server registry: URL slug (→ `/{slug}/mcp`) to agent class and Durable Object
 * binding name. `slug` here must exactly match the corresponding manifest entry's `pathPrefix` in
 * apps/portal/src/manifest.ts — one is what the gateway actually routes, the other is what the
 * portal displays; a mismatch means the Connect page renders a URL the gateway doesn't serve.
 */
export const SERVERS: readonly McpServerRegistration<Env>[] = [
  { slug: "ia", agent: InternetArchiveMcp, binding: "IA_MCP" },
  { slug: "nz-culture", agent: NzCultureMcp, binding: "NZ_CULTURE_MCP" },
  { slug: "nz-environment", agent: NzEnvironmentMcp, binding: "NZ_ENVIRONMENT_MCP" },
  { slug: "nz-geo", agent: NzGeoMcp, binding: "NZ_GEO_MCP" },
  { slug: "nz-govt", agent: NzGovtMcp, binding: "NZ_GOVT_MCP" },
  { slug: "nz-markets", agent: NzMarketsMcp, binding: "NZ_MARKETS_MCP" },
  { slug: "nz-stats", agent: NzStatsMcp, binding: "NZ_STATS_MCP" },
  { slug: "nz-transport", agent: NzTransportMcp, binding: "NZ_TRANSPORT_MCP" },
  { slug: "wikimedia", agent: WikimediaMcp, binding: "WIKIMEDIA_MCP" },
];
