// Runs in the workerd project (see WORKERD_TESTS in servers/vitest.config.ts) against miniflare's
// real D1, because every other server test uses the in-memory fake in test-support/, which only
// reads the first two bind values and ignores the SQL. This is the one check that the credentials
// SQL actually works against the production table shape.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { deleteCredential, getCredential, setCredential } from "@iolab/credentials";
import { CREDENTIAL_SERVER_SLUG, SUBSCRIPTION_KEY_NAME } from "../src/constants.js";
import { resolveSubscriptionKey } from "../src/credentialHelper.js";

const CREATE_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS credentials (server TEXT NOT NULL, key_name TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (server, key_name))";
const ENCRYPTION_KEY = "I8nrTRRjuNtTIMGe1j5pyd5B1BekIrej5XbMrmSFFEI=";

describe("credentials store against real D1", () => {
  it("writes, overwrites, reads back and deletes a key", async () => {
    // Env types the binding as the minimal D1LikeDatabase. The real D1 binding also has exec().
    const db = env.CREDENTIALS_DB as typeof env.CREDENTIALS_DB & { exec(sql: string): Promise<unknown> };
    await db.exec(CREATE_TABLE_SQL);

    await setCredential(db, CREDENTIAL_SERVER_SLUG, SUBSCRIPTION_KEY_NAME, "first", ENCRYPTION_KEY);
    await setCredential(db, CREDENTIAL_SERVER_SLUG, SUBSCRIPTION_KEY_NAME, "second", ENCRYPTION_KEY);
    await setCredential(db, "other-server", SUBSCRIPTION_KEY_NAME, "not-mine", ENCRYPTION_KEY);

    expect(await getCredential(db, CREDENTIAL_SERVER_SLUG, SUBSCRIPTION_KEY_NAME, ENCRYPTION_KEY)).toBe("second");
    const testEnv = { ...env, ENCRYPTION_KEY } as Env;
    expect(await resolveSubscriptionKey(testEnv)).toEqual({ ok: true, subscriptionKey: "second" });

    await deleteCredential(db, CREDENTIAL_SERVER_SLUG, SUBSCRIPTION_KEY_NAME);
    expect(await getCredential(db, CREDENTIAL_SERVER_SLUG, SUBSCRIPTION_KEY_NAME, ENCRYPTION_KEY)).toBeNull();
    expect(await getCredential(db, "other-server", SUBSCRIPTION_KEY_NAME, ENCRYPTION_KEY)).toBe("not-mine");
  });
});
