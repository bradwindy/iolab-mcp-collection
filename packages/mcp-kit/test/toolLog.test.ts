import { afterEach, describe, expect, it, vi } from "vitest";
import { logToolCalls, TOOL_LOG_ARGS_MAX } from "../src/toolLog.js";

function post(body: string): Request {
  return new Request("https://mcp.example.com/wikimedia/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

function loggedLines(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);
}

describe("logToolCalls", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs the server, tool and arguments of a tools/call", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "wikimedia_get_page", arguments: { title: "Kākāpō" } },
    });

    await logToolCalls(post(body), "/wikimedia/mcp");

    expect(loggedLines(log)).toEqual([
      { event: "tool_call", server: "/wikimedia/mcp", tool: "wikimedia_get_page", args: '{"title":"Kākāpō"}' },
    ]);
  });

  it("leaves the original request body readable", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "t", arguments: {} } });
    const request = post(body);

    await logToolCalls(request, "/x/mcp");

    expect(await request.text()).toBe(body);
  });

  it("truncates long arguments", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "t", arguments: { q: "x".repeat(1000) } },
    });

    await logToolCalls(post(body), "/x/mcp");

    const args = String(loggedLines(log)[0]?.args);
    expect(args.length).toBe(TOOL_LOG_ARGS_MAX + 1);
    expect(args.endsWith("…")).toBe(true);
  });

  it("logs each tools/call in a JSON-RPC batch and skips other methods", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const body = JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "a", arguments: { n: 1 } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "b" } },
    ]);

    await logToolCalls(post(body), "/x/mcp");

    expect(loggedLines(log).map((line) => [line.tool, line.args])).toEqual([
      ["a", '{"n":1}'],
      ["b", "{}"],
    ]);
  });

  it("logs nothing for non-JSON bodies, other methods or GET requests", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await logToolCalls(post("not json"), "/x/mcp");
    await logToolCalls(post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })), "/x/mcp");
    await logToolCalls(new Request("https://mcp.example.com/x/mcp"), "/x/mcp");

    expect(log).not.toHaveBeenCalled();
  });
});

describe("logToolCalls on large bodies", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not log, or buffer in full, a chunked body over the size cap that has no Content-Length", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    let pulled = 0;
    const chunk = new TextEncoder().encode("x".repeat(16 * 1024));
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 1000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const request = new Request("https://mcp.example.com/x/mcp", { method: "POST", body: stream, duplex: "half" } as RequestInit);

    await logToolCalls(request, "/x/mcp");

    expect(log).not.toHaveBeenCalled();
    expect(pulled).toBeLessThan(20);
  });
});
