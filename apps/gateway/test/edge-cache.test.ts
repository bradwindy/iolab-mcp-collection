import { env, exports } from "cloudflare:workers";
import { cached } from "@iolab/mcp-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

// These run in workerd against the gateway's real config, which has no MCP_CACHE KV binding, so
// they exercise the production path: `cached()` falling back to the Workers Cache API.
const ORIGIN = "https://mcp.example.com";

describe("MCP response cache in the gateway runtime", () => {
  afterEach(() => vi.restoreAllMocks());

  it("has no MCP_CACHE KV binding, so nothing in the MCP servers can write to KV", () => {
    expect((env as unknown as Record<string, unknown>).MCP_CACHE).toBeUndefined();
  });

  it("caches through the Cache API in the Worker, where every tool now runs (no Durable Object)", async () => {
    const key = `edge-cache-test:worker:${crypto.randomUUID()}`;
    const fetcher = vi.fn().mockResolvedValue({ ok: true });

    await cached(undefined, key, 60, fetcher);
    const second = await cached(undefined, key, 60, fetcher);

    expect(second).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  function toolCallRequest(headers: Record<string, string>) {
    return new Request(`${ORIGIN}/wikimedia/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "wikimedia_get_page", arguments: { title: "Kākāpō" } },
      }),
    });
  }

  function toolCallLines(log: { mock: { calls: unknown[][] } }) {
    return log.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.includes('"event":"tool_call"'))
      .map((line) => JSON.parse(line));
  }

  it("logs an authenticated tools/call with its tool name and arguments", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const response = await exports.default.fetch(toolCallRequest({ authorization: "Bearer test-shared-token" }));
    await response.body?.cancel();

    expect(toolCallLines(log)).toEqual([
      { event: "tool_call", server: "/wikimedia/mcp", tool: "wikimedia_get_page", args: '{"title":"Kākāpō"}' },
    ]);
  });

  it("does not log a tools/call that fails authentication", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const response = await exports.default.fetch(toolCallRequest({}));

    expect(response.status).toBe(401);
    expect(toolCallLines(log)).toEqual([]);
  });
});
