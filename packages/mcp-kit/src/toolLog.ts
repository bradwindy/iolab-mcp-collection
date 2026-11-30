/** Longest argument JSON kept in a log line. Enough to see what was looked up. */
export const TOOL_LOG_ARGS_MAX = 300;
/** Bodies larger than this are not parsed for logging (a tools/call body is normally tiny). */
const MAX_LOGGED_BODY_BYTES = 64 * 1024;

/**
 * Logs one JSON line per MCP `tools/call` in a request to `/{slug}/mcp`: the server path, tool
 * name and arguments (truncated to TOOL_LOG_ARGS_MAX characters). Workers Observability indexes
 * the fields, so "which tool, with what, how often" can be answered from the dashboard. Before
 * this, the logs only had the tool name from the `mcp-name` header, and the 2026-11-30 KV spike
 * could not be traced to the pages that were read.
 *
 * Reads a clone, so the original request body is untouched. Never throws: anything it cannot
 * parse is simply not logged.
 */
export async function logToolCalls(request: Request, mcpPath: string): Promise<void> {
  if (request.method !== "POST" || !request.body) return;
  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_LOGGED_BODY_BYTES) return;
  try {
    const text = await readCapped(request.clone(), MAX_LOGGED_BODY_BYTES);
    if (text === null) return;
    const body: unknown = JSON.parse(text);
    for (const message of Array.isArray(body) ? body : [body]) {
      if (!isToolCall(message)) continue;
      const args = JSON.stringify(message.params.arguments ?? {});
      console.log(
        JSON.stringify({
          event: "tool_call",
          server: mcpPath,
          tool: message.params.name,
          args: args.length > TOOL_LOG_ARGS_MAX ? `${args.slice(0, TOOL_LOG_ARGS_MAX)}…` : args,
        }),
      );
    }
  } catch {
    // Not JSON (or not readable): nothing to log.
  }
}

/**
 * Reads at most `maxBytes` of the body, so a large or chunked upload with no Content-Length is
 * never buffered in full just for logging. Returns null (and cancels the read) past the cap.
 */
async function readCapped(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // Not awaited: on a tee'd clone, cancel() only settles once the other branch (the request
      // the MCP handler still has to read) is finished too, so awaiting it here would deadlock.
      reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function isToolCall(message: unknown): message is { params: { name: string; arguments?: unknown } } {
  if (typeof message !== "object" || message === null) return false;
  const { method, params } = message as { method?: unknown; params?: unknown };
  return (
    method === "tools/call" &&
    typeof params === "object" &&
    params !== null &&
    typeof (params as { name?: unknown }).name === "string"
  );
}
