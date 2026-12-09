/**
 * Live contract checks: one real call per server to an upstream API that needs no key, through the
 * same tool handler a client reaches. Unit tests stub `fetch`, so they cannot notice an upstream
 * that changed its response shape, moved, or started blocking us. These do.
 *
 * Not part of `pnpm run test`. Run with `pnpm --filter @iolab/servers run test:contract`, or let
 * the nightly workflow (.github/workflows/contract.yml) run them. They hit real services, so keep
 * each one to a single cheap request.
 *
 * Tools that need an upstream key (Te Papa, LINZ, NIWA, Stats NZ, Auckland Transport and others)
 * are left out: their keys live only in the encrypted credentials store, never in GitHub.
 */
import { describe, expect, it } from "vitest";
import type { ToolTextResult } from "@iolab/mcp-kit";
import { createFakeCredentialsDb } from "../test-support/fakeCredentialsDb.js";
import { searchItemsHandler } from "../ia-mcp/src/tools/searchItems.js";
import { searchDigitalnzHandler } from "../nz-culture-mcp/src/tools/searchDigitalnz.js";
import { searchQuakesHandler } from "../nz-environment-mcp/src/tools/searchQuakes.js";
import { getVolcanoAlertLevelsHandler } from "../nz-environment-mcp/src/tools/getVolcanoAlertLevels.js";
import { searchCanterburyAddressesHandler } from "../nz-geo-mcp/src/tools/searchCanterburyAddresses.js";
import { searchSchoolsHandler } from "../nz-govt-mcp/src/tools/searchSchools.js";
import { getMortgageRatesHandler } from "../nz-markets-mcp/src/tools/getMortgageRates.js";
import { searchHighwayIncidentsHandler } from "../nz-transport-mcp/src/tools/searchHighwayIncidents.js";
import { getEntityHandler } from "../wikimedia-mcp/src/tools/getEntity.js";

// No cache binding and no Cache API in Node, so every call goes to the upstream.
const env = {
  CREDENTIALS_DB: createFakeCredentialsDb(),
  ENCRYPTION_KEY: "contract-tests-have-no-real-key-000000000000",
  PORTAL_URL: "https://portal.invalid",
} as Env;

type Check = { server: string; tool: string; run: () => Promise<ToolTextResult>; expectText: RegExp };

const checks: Check[] = [
  { server: "ia", tool: "ia_search_items", run: () => searchItemsHandler({ query: "apollo 11", limit: 2 }, env), expectText: /identifier/i },
  { server: "nz-culture", tool: "nz_culture_search_digitalnz", run: () => searchDigitalnzHandler({ query: "kauri" }), expectText: /title/i },
  { server: "nz-environment", tool: "nz_env_search_quakes", run: () => searchQuakesHandler({ limit: 2 }, env), expectText: /magnitude/i },
  { server: "nz-environment", tool: "nz_env_get_volcano_alert_levels", run: () => getVolcanoAlertLevelsHandler({ volcano: "ruapehu" }, env), expectText: /ruapehu/i },
  { server: "nz-geo", tool: "nz_geo_search_canterbury_addresses", run: () => searchCanterburyAddressesHandler({ query: "53 Hereford Street, Christchurch" }), expectText: /hereford/i },
  { server: "nz-govt", tool: "nz_govt_search_schools", run: () => searchSchoolsHandler({ query: "Burnside", limit: 2 }, env), expectText: /burnside/i },
  { server: "nz-markets", tool: "nz_markets_get_mortgage_rates", run: () => getMortgageRatesHandler({ limit: 2 }), expectText: /rate/i },
  { server: "nz-transport", tool: "nz_transport_search_highway_incidents", run: () => searchHighwayIncidentsHandler({ limit: 2 }, env), expectText: /total_count|items/i },
  { server: "wikimedia", tool: "wikimedia_get_entity", run: () => getEntityHandler({ entity_id: "Q664" }, env), expectText: /new zealand/i },
];

describe("live upstream contracts", () => {
  it.each(checks)("$server: $tool answers with real data", async ({ run, expectText }) => {
    const result = await run();
    const text = result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
    expect(result.isError, text.slice(0, 500)).not.toBe(true);
    expect(text).toMatch(expectText);
  });
});
