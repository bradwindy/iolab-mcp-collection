// Loaded before every server test file, in both projects (see vitest.config.ts).
import { afterEach, vi } from "vitest";
import { retryClock } from "@iolab/mcp-kit";

// fetchWithBackoff really waits between retries (500 ms, then 1 s, and longer for some clients).
// Dozens of tests make an upstream fail on purpose, so with real waits they spent about 98 of the
// suite's 102 seconds asleep. Here the wait resolves at once. The tests still see every retry,
// because the number of fetch calls is unchanged. packages/mcp-kit/test/retry.test.ts checks the
// delays fetchWithBackoff asks for (Retry-After, caps, jitter), and its older tests still wait for
// real with 1 ms delays.
retryClock.sleep = async () => {};

// No test may reach a real upstream: a test that forgets to stub `fetch` fails here at once, the
// way an unreachable host would, instead of depending on the network. Tests stub it with
// `vi.stubGlobal("fetch", ...)`, and the afterEach below puts this guard back.
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : String(input);
  throw new TypeError(`fetch failed: this test made a real network request to ${url}; stub fetch instead`);
};

// Node test files share one module registry and one global scope (isolate: false), so a stub
// left behind by one test would leak into the next file.
afterEach(() => {
  vi.unstubAllGlobals();
});
