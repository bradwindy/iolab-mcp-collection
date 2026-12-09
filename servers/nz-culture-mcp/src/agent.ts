import { McpServer } from "@modelcontextprotocol/server";
import { instrumentTools, READ_ONLY_OPEN_WORLD_ANNOTATIONS } from "@iolab/mcp-kit";
import {
  searchDigitalnzHandler,
  searchDigitalnzInputShape,
  searchDigitalnzOutputShape,
} from "./tools/searchDigitalnz.js";
import {
  getDigitalnzRecordHandler,
  getDigitalnzRecordInputShape,
  getDigitalnzRecordOutputShape,
} from "./tools/getDigitalnzRecord.js";
import { searchTePapaHandler, searchTePapaInputShape, searchTePapaOutputShape } from "./tools/searchTePapa.js";
import { getTePapaItemHandler, getTePapaItemInputShape, getTePapaItemOutputShape } from "./tools/getTePapaItem.js";

/**
 * Builds this server's tools on a fresh SDK v2 `McpServer`. The gateway calls it once per request
 * (stateless serving, no Durable Object), so it must stay cheap and keep no state between calls.
 */
export function createNzCultureServer(env: Env): McpServer {
  const server = new McpServer({ name: "nz-culture-mcp", version: "0.1.0" });
  instrumentTools(server, "nz-culture", () => env);
  server.registerTool(
    "nz_culture_search_digitalnz",
    {
      description:
        "Free-text search across DigitalNZ's 30M+ metadata records aggregated from NZ libraries, museums, " +
        "archives, and universities. No API key required.",
      inputSchema: searchDigitalnzInputShape,
      outputSchema: searchDigitalnzOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Search DigitalNZ" },
    },
    searchDigitalnzHandler,
  );

  server.registerTool(
    "nz_culture_get_digitalnz_record",
    {
      description: "Fetch full metadata for a single DigitalNZ record by its numeric id. No API key required.",
      inputSchema: getDigitalnzRecordInputShape,
      outputSchema: getDigitalnzRecordOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get DigitalNZ Record" },
    },
    (rawInput) => getDigitalnzRecordHandler(rawInput, env),
  );

  server.registerTool(
    "nz_culture_search_te_papa",
    {
      description:
        "Search the Museum of New Zealand Te Papa Tongarewa's collections (objects, specimens, people, " +
        "places, taxa, publications) by keyword. Requires a Te Papa API key configured via the portal.",
      inputSchema: searchTePapaInputShape,
      outputSchema: searchTePapaOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Search Te Papa Collections" },
    },
    (rawInput) => searchTePapaHandler(rawInput, env),
  );

  server.registerTool(
    "nz_culture_get_te_papa_item",
    {
      description:
        "Fetch full metadata for a single Te Papa collection item by resource type and id. Requires a Te Papa " +
        "API key configured via the portal.",
      inputSchema: getTePapaItemInputShape,
      outputSchema: getTePapaItemOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get Te Papa Item" },
    },
    (rawInput) => getTePapaItemHandler(rawInput, env),
  );

  return server;
}
