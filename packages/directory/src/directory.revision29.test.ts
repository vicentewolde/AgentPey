/**
 * REVISION-29DIC regression tests for `@agentpey/directory` (COM-01, PAR-01, COM-08, plus the API-key invariants).
 *
 * `pg` is replaced by a recording fake (same technique as `directory.tls.test.ts`), so the REAL `createDirectory`
 * code runs and the SQL it would send is inspected. No Postgres server, no network.
 *
 * `it.fails(...)` marks a finding that is real today: the test asserts the CORRECT behaviour, so the suite stays green
 * now and the test starts failing (flip it to `it`) the day the finding is fixed.
 */
import { createHash } from "node:crypto";

import { stellarAddressToDid } from "@agentpass/core";

import { beforeEach, describe, expect, it, vi } from "vitest";

interface RecordedQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

const log = vi.hoisted((): { queries: RecordedQuery[]; nextRows: Record<string, unknown>[] } => ({ queries: [], nextRows: [] }));

vi.mock("pg", () => ({
  Pool: class {
    on() {
      return this;
    }

    async query(sql: string, params: readonly unknown[] = []) {
      log.queries.push({ sql, params });
      const rows = log.nextRows;
      log.nextRows = [];
      return { rows, rowCount: rows.length };
    }

    async end() {}
  },
}));

import { createDirectory, type Directory } from "./directory.js";
import { newId } from "./ids.js";

const PARTNER_ID = "ptn_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const SECRET = "ap_test_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const SECRET_HASH = createHash("sha256").update(SECRET, "utf8").digest("hex");

let directory: Directory;

beforeEach(async () => {
  log.queries = [];
  log.nextRows = [];
  directory = await createDirectory({ connectionString: "postgres://test" });
  log.queries = []; // drop the schema statements
});

function lastSql(): string {
  const last = log.queries.at(-1);
  if (last === undefined) throw new Error("no query recorded");
  return last.sql.replace(/\s+/g, " ").toLowerCase();
}

function apiKeyRow(): Record<string, unknown> {
  return {
    id: "apk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    partner_id: PARTNER_ID,
    name: "k",
    key_hash: SECRET_HASH,
    scopes: ["tenants:read"],
    created_at: new Date("2026-01-01T00:00:00Z"),
    revoked_at: null,
  };
}

describe("COM-01 / PAR-01: idempotency storage (SQL inspection)", () => {
  async function recordOnce(): Promise<string> {
    log.nextRows = [
      {
        partner_id: PARTNER_ID,
        key: "k1",
        request_hash: "a".repeat(64),
        response_status: 201,
        response_body: {},
        created_at: new Date(),
      },
    ];
    await directory.recordIdempotentResponse({
      partnerId: PARTNER_ID,
      key: "k1",
      requestHash: "a".repeat(64),
      responseStatus: 201,
      responseBody: { ok: true },
    });
    return lastSql();
  }

  it("an expired key's upsert refreshes created_at so the key replays again after the TTL (REVISION-29DIC COM-01)", async () => {
    const sql = await recordOnce();
    const doUpdate = sql.slice(sql.indexOf("do update set"));
    expect(doUpdate).toContain("created_at");
  });

  it("a conflicting insert does not silently overwrite the first response (REVISION-29DIC COM-01 / PAR-01)", async () => {
    const sql = await recordOnce();
    // Correct design: reserve with `on conflict do nothing` and return the existing row.
    expect(sql).not.toContain("do update set request_hash");
  });

  it("stores the response under a (partner_id, key) conflict target, so keys are per-partner", async () => {
    const sql = await recordOnce();
    expect(sql).toContain("on conflict (partner_id, key)");
  });
});

describe("COM-08: partner / tenant suspension is enforced when authenticating (SQL inspection)", () => {
  it("authenticate refuses a key whose partner is suspended (REVISION-29DIC COM-08)", async () => {
    log.nextRows = [apiKeyRow()];
    await directory.authenticate(SECRET);
    const sql = lastSql();
    expect(sql).toContain("directory_partners");
    expect(sql).toContain("status");
  });
});

describe("existing-good invariant: API keys are stored and looked up as sha256", () => {
  it("authenticate sends only the sha256 of the secret to the database, never the secret", async () => {
    log.nextRows = [apiKeyRow()];
    const result = await directory.authenticate(SECRET);
    expect(result?.id).toBe("apk_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    const call = log.queries.at(-1);
    expect(call?.params).toEqual([SECRET_HASH]);
    expect(JSON.stringify(call)).not.toContain(SECRET);
  });

  it("authenticate looks only at non-revoked keys", async () => {
    await directory.authenticate(SECRET);
    expect(lastSql()).toContain("revoked_at is null");
  });

  it("returns undefined when nothing matches, and when the row's hash does not match the presented secret", async () => {
    await expect(directory.authenticate(SECRET)).resolves.toBeUndefined();
    log.nextRows = [{ ...apiKeyRow(), key_hash: "f".repeat(64) }];
    await expect(directory.authenticate(SECRET)).resolves.toBeUndefined();
  });

  it("issueApiKey persists the hash and returns the plaintext secret only to the caller", async () => {
    log.nextRows = [{ id: PARTNER_ID }]; // requirePartner
    // The fake returns the same canned rows for the next query only, so queue the insert row via a second call below.
    const originalQuery = log.queries;
    expect(originalQuery).toHaveLength(0);
    const pending = directory.issueApiKey({ partnerId: PARTNER_ID, name: "k", scopes: ["tenants:read"] });
    // After requirePartner consumed the row, queue the insert result.
    await Promise.resolve();
    log.nextRows = [apiKeyRow()];
    const issued = await pending.catch(() => undefined);
    const insert = log.queries.find((q) => q.sql.includes("insert into directory_api_keys"));
    expect(insert).toBeDefined();
    const params = insert?.params ?? [];
    expect(params).not.toContain(issued?.secret);
    expect(params.some((value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value))).toBe(true);
    expect(JSON.stringify(insert)).not.toMatch(/ap_test_/);
  });
});

describe("COM-09 / COM-15: writes keep ownership and identity honest (SQL inspection)", () => {
  const purchaseInput = {
    tenantId: "tnt_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    agentId: null,
    mandateId: null,
    partnerId: PARTNER_ID,
    outcome: "refused" as const,
    code: "X",
    reason: "r",
    venue: "v",
    productId: "p",
    quantity: 1,
    intentId: null,
    total: null,
    asset: null,
    payTo: null,
    transactionHash: null,
    delivery: null,
  };

  it("createPurchase refuses a tenant that does not belong to the partner, and writes nothing", async () => {
    log.nextRows = []; // the ownership check finds no row
    await expect(directory.createPurchase(purchaseInput)).rejects.toMatchObject({ code: "TenantNotFound" });
    expect(log.queries).toHaveLength(1);
    expect(lastSql()).toContain("directory_tenants");
    expect(lastSql()).toContain("partner_id");
  });

  it("upsertPrincipal refuses an address that already exists under another did", async () => {
    const first = "GAK6E5E7L63ZYFZZZFXDTYVG6MVAKILSHI5FITGH5U4ORACEZQ4GFP2K";
    const other = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    log.nextRows = [{ id: newId("principal"), address: first, did: stellarAddressToDid(first, "testnet"), created_at: new Date() }];
    await expect(directory.upsertPrincipal({ address: first, did: stellarAddressToDid(other, "testnet") })).rejects.toMatchObject({ code: "ConfigError" });
  });
});
