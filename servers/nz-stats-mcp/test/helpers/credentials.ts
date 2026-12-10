import { setCredential } from "@iolab/credentials";
import type { StatsTestEnv } from "./env.js";

const CREATE_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS credentials (server TEXT NOT NULL, key_name TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (server, key_name))";

/**
 * Mirrors the production `credentials` table schema (see the nz-mcp-collection shared D1
 * database). The in-memory test database (helpers/env.ts) needs no table, so this is a no-op
 * there, but it keeps each test's setup honest about what a real database needs first. The table
 * lives for the whole test file, so CREDENTIALS_DB is NOT guaranteed empty here.
 */
export async function ensureCredentialsTable(env: StatsTestEnv): Promise<void> {
  await env.CREDENTIALS_DB.exec(CREATE_TABLE_SQL);
}

/** Ensures the table exists, then seeds a subscription key value for this server. */
export async function seedSubscriptionKey(env: StatsTestEnv, key = "test-subscription-key"): Promise<void> {
  await ensureCredentialsTable(env);
  await setCredential(env.CREDENTIALS_DB, "nz-stats-mcp", "STATS_NZ_SUBSCRIPTION_KEY", key, env.ENCRYPTION_KEY);
}
