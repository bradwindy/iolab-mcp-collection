import { createFakeCredentialsDb } from "../../../test-support/fakeCredentialsDb.js";
import { createFakeKv } from "../../../test-support/fakeKv.js";

/**
 * The `Env` this server's tests pass to tool handlers: an in-memory cache and credentials table,
 * so the tests run in plain Node. Call it once at the top of each test file, so each file starts
 * with an empty cache and no credentials (test files share one module registry, see
 * ../../../vitest.config.ts). `clearCache` empties the cache between tests in a file.
 */
export function createTestEnv() {
  return {
    MCP_CACHE: createFakeKv(),
    CREDENTIALS_DB: { ...createFakeCredentialsDb(), exec: async (_query: string) => ({}) },
    PORTAL_URL: "https://mcp.example.com",
    // Test-only 32-byte AES-256-GCM key (base64), generated with generateEncryptionKey().
    // Never use this value outside of tests.
    ENCRYPTION_KEY: "I8nrTRRjuNtTIMGe1j5pyd5B1BekIrej5XbMrmSFFEI=",
  };
}

export type StatsTestEnv = ReturnType<typeof createTestEnv>;
