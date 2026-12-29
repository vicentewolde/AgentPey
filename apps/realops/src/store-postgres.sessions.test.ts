import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { createPostgresStore, type SqlClient } from "./store-postgres.js";

describe("realops sessions are stored hashed (REVISION-29DIC WEB-16)", () => {
  it("never sends the cookie value to the database, and returns the caller's id on read", async () => {
    const seen: unknown[][] = [];
    const client = {
      async query(_text: string, values?: readonly unknown[]) {
        seen.push([...(values ?? [])]);
        return { rows: [{ id: "stored-hash", account_id: "acc_1", expires_at: new Date("2027-01-01T00:00:00Z") }] };
      },
    } as unknown as SqlClient;
    const store = createPostgresStore(client);
    const cookie = "cookie-value-123";

    await store.saveSession({ id: cookie, accountId: "acc_1", expiresAt: new Date("2027-01-01T00:00:00Z") });
    const found = await store.findSession(cookie);
    await store.deleteSession(cookie);

    const hashed = createHash("sha256").update(cookie).digest("hex");
    expect(seen.flat()).not.toContain(cookie);
    expect(seen[0]![0]).toBe(hashed);
    expect(seen[1]![0]).toBe(hashed);
    expect(seen[2]![0]).toBe(hashed);
    expect(found?.id).toBe(cookie);
  });
});
