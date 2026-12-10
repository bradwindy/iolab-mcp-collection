import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/**
 * Test files that need the real Workers runtime: they run code that uses `HTMLRewriter`, which
 * only workerd has, or a real binding such as D1. Everything else is a tool handler called with a stubbed `fetch` and a fake
 * `Env`, and runs in plain Node, which starts in a few milliseconds instead of booting workerd
 * (about 0.7 s a file) and transforming the whole gateway for every file.
 *
 * A new test file runs in Node unless it is listed here. Add it here only when it fails in Node
 * for a runtime reason (a Workers-only global or binding), never to hide a real failure.
 */
const WORKERD_TESTS = [
  "ia-mcp/test/waybackDiffCaptures.test.ts",
  "ia-mcp/test/waybackRateLimit.test.ts",
  "ia-mcp/test/waybackReadPage.test.ts",
  // Not HTMLRewriter: the one test of the credentials SQL against real D1 (see its top comment).
  "nz-stats-mcp/test/credentialsD1.test.ts",
  "wikimedia-mcp/test/getPage.test.ts",
  "wikimedia-mcp/test/reviewRegressions.test.ts",
  "wikimedia-mcp/test/support.test.ts",
];

// Loaded before every test file in both projects. It makes fetchWithBackoff's retry waits resolve
// at once (see test-setup.ts).
const setupFiles = ["./test-setup.ts"];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "servers-node",
          environment: "node",
          include: ["*/test/**/*.test.ts"],
          exclude: WORKERD_TESTS,
          setupFiles,
          // One module registry for all Node test files: about 1 s for the whole project instead
          // of 6 s spent re-importing zod and the MCP SDK for every file. Test files must not keep
          // state at module scope that another file could see (nz-stats-mcp's createTestEnv makes
          // a fresh Env per file for this reason), and test-setup.ts unstubs globals after each test.
          isolate: false,
        },
      },
      {
        // These run against the shared gateway's wrangler config (servers have none of their own).
        // Its module scope constructs every registered agent plus the shared OAuth wrapper, which
        // under heavy concurrent load has been seen to trip the default 5 s timeout.
        plugins: [cloudflareTest({ wrangler: { configPath: "../apps/gateway/wrangler.jsonc" } })],
        test: {
          name: "servers-workerd",
          include: WORKERD_TESTS,
          setupFiles,
          testTimeout: 15000,
        },
      },
    ],
  },
});
