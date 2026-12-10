/**
 * Per-tool-call metrics, written to Workers Analytics Engine (dataset `iolab_mcp_tool_calls`, the
 * `TOOL_METRICS` binding in apps/gateway/wrangler.jsonc). One data point per call:
 *
 * - index1: tool name
 * - blob1: server name, blob2: tool name, blob3: outcome (`ok`, `tool_error` or `exception`)
 * - double1: time from the call arriving to its result, in ms
 * - double2: characters of text in the result
 *
 * Query it with SQL, e.g. p50/p95 per tool over a week:
 *
 *   SELECT blob2 AS tool, SUM(_sample_interval) AS calls,
 *          quantileExactWeighted(0.5)(double1, _sample_interval) AS p50_ms,
 *          quantileExactWeighted(0.95)(double1, _sample_interval) AS p95_ms,
 *          sumIf(_sample_interval, blob3 != 'ok') AS failures
 *   FROM iolab_mcp_tool_calls WHERE timestamp > NOW() - INTERVAL '7' DAY
 *   GROUP BY tool ORDER BY p95_ms DESC
 *
 * The binding is optional: without it (tests, local dev) nothing is written. A failed write never
 * affects the tool call.
 */

/** The one method of a Workers Analytics Engine dataset binding used here, typed structurally. */
export interface AnalyticsEngineLike {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}

export interface ToolMetricsEnv {
  TOOL_METRICS?: AnalyticsEngineLike;
}

/** The slice of an MCP SDK `McpServer` this wraps. */
interface ToolRegistrar {
  registerTool(name: string, config: unknown, callback: (...args: never[]) => unknown): unknown;
}

/**
 * Makes every tool registered on `server` after this call record a metrics data point per call.
 * Call it first thing in a server's `create…Server(env)`, before any `registerTool`. `getEnv` is
 * read at call time.
 */
export function instrumentTools(server: ToolRegistrar, serverName: string, getEnv: () => ToolMetricsEnv): void {
  const register = server.registerTool.bind(server);
  server.registerTool = (name, config, callback) => {
    const timed = async (...args: never[]) => {
      const started = Date.now();
      let outcome = "exception";
      let chars = 0;
      try {
        const result = await callback(...args);
        outcome = isToolError(result) ? "tool_error" : "ok";
        chars = textLength(result);
        return result;
      } finally {
        record(getEnv().TOOL_METRICS, serverName, name, outcome, Date.now() - started, chars);
      }
    };
    return register(name, config, timed);
  };
}

function record(dataset: AnalyticsEngineLike | undefined, server: string, tool: string, outcome: string, ms: number, chars: number) {
  if (!dataset) return;
  try {
    dataset.writeDataPoint({ indexes: [tool], blobs: [server, tool, outcome], doubles: [ms, chars] });
  } catch (err) {
    console.warn(JSON.stringify({ event: "metrics_error", tool, error: err instanceof Error ? err.message : String(err) }));
  }
}

function isToolError(result: unknown): boolean {
  return typeof result === "object" && result !== null && (result as { isError?: unknown }).isError === true;
}

function textLength(result: unknown): number {
  const content = typeof result === "object" && result !== null ? (result as { content?: unknown }).content : undefined;
  if (!Array.isArray(content)) return 0;
  return content.reduce((sum: number, part: unknown) => {
    const text = typeof part === "object" && part !== null ? (part as { text?: unknown }).text : undefined;
    return sum + (typeof text === "string" ? text.length : 0);
  }, 0);
}
