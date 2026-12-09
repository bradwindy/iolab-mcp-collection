import { describe, expect, it, vi } from "vitest";
import { instrumentTools, type AnalyticsEngineLike } from "../src/metrics.js";

/** A stand-in McpServer that keeps the callbacks it was given, so a test can call them. */
function fakeServer() {
  const tools = new Map<string, (...args: never[]) => unknown>();
  return {
    tools,
    registerTool(name: string, _config: unknown, callback: (...args: never[]) => unknown) {
      tools.set(name, callback);
      return { name };
    },
  };
}

function recordingDataset() {
  const points: Parameters<AnalyticsEngineLike["writeDataPoint"]>[0][] = [];
  return { points, writeDataPoint: (point: (typeof points)[number]) => void points.push(point) };
}

describe("instrumentTools", () => {
  it("records one data point per call with server, tool, outcome, time and result size", async () => {
    const server = fakeServer();
    const dataset = recordingDataset();
    instrumentTools(server, "nz-govt", () => ({ TOOL_METRICS: dataset }));
    server.registerTool("search", {}, async () => ({ content: [{ type: "text", text: "hello" }] }));

    const result = await server.tools.get("search")!();

    expect(result).toEqual({ content: [{ type: "text", text: "hello" }] });
    expect(dataset.points).toHaveLength(1);
    expect(dataset.points[0]).toMatchObject({ indexes: ["search"], blobs: ["nz-govt", "search", "ok"] });
    expect(dataset.points[0]!.doubles![0]).toBeGreaterThanOrEqual(0);
    expect(dataset.points[0]!.doubles![1]).toBe(5);
  });

  it("marks a tool error result and a thrown exception differently", async () => {
    const server = fakeServer();
    const dataset = recordingDataset();
    instrumentTools(server, "ia", () => ({ TOOL_METRICS: dataset }));
    server.registerTool("soft", {}, async () => ({ isError: true, content: [] }));
    server.registerTool("hard", {}, async () => {
      throw new Error("boom");
    });

    await server.tools.get("soft")!();
    await expect(server.tools.get("hard")!()).rejects.toThrow("boom");

    expect(dataset.points.map((p) => p.blobs![2])).toEqual(["tool_error", "exception"]);
  });

  it("does nothing without a binding, and a failing write never fails the call", async () => {
    const server = fakeServer();
    let env: { TOOL_METRICS?: AnalyticsEngineLike } = {};
    instrumentTools(server, "ia", () => env);
    server.registerTool("t", {}, async () => ({ content: [] }));

    await expect(server.tools.get("t")!()).resolves.toEqual({ content: [] });

    env = { TOOL_METRICS: { writeDataPoint: vi.fn(() => { throw new Error("quota"); }) } };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(server.tools.get("t")!()).resolves.toEqual({ content: [] });
  });
});
