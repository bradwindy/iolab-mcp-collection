import { buildMultiServerOAuthWorker } from "@iolab/mcp-kit/oauth";
import { app as portal } from "@iolab/portal";
import { SERVERS } from "./servers.js";

// wrangler.jsonc's durable_objects.bindings[].class_name must resolve against a top-level export of
// this module. The classes are unused now; see retired-durable-objects.ts.
export * from "./retired-durable-objects.js";

export default buildMultiServerOAuthWorker<Env>(SERVERS, portal);
