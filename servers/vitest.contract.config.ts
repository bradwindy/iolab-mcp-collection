import { defineConfig } from "vitest/config";

// Live upstream contract checks (contract/*.contract.ts). Kept out of vitest.config.ts so the
// normal test run never touches the network. Real requests are slow and can be retried by the
// handlers' own back-off, so each check gets a minute.
export default defineConfig({
  test: {
    name: "servers-contract",
    environment: "node",
    include: ["contract/**/*.contract.ts"],
    testTimeout: 60_000,
    // One request at a time, to stay polite to the public APIs.
    fileParallelism: false,
    maxConcurrency: 1,
  },
});
