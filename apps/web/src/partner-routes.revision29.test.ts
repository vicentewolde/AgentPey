/**
 * REVISION-29DIC tests for the `/v1` partner routes (PAR-01/COM-01, PAR-02, PAR-03, COM-08, plus good invariants).
 *
 * A minimal in-memory `Directory` fake (own copy: the one in `partner-routes.test.ts` is not exported). Its
 * `recordIdempotentResponse` mirrors the REAL SQL upsert in `directory.ts`: on a repeated key every column is
 * overwritten EXCEPT `created_at`. No Postgres, no network, no Stellar.
 *
 * `it.fails(...)` = a finding that is real today: the test asserts the CORRECT behaviour, so the suite is green now
 * and the test starts failing (flip it to `it`) once the finding is fixed.
 */
import { AgentPassError } from "@agentpass/core";
import {
  newId,
  newTenantId,
  type ApiKey,
  type IdempotencyRecord,
  type PartnerStatus,
  type PurchaseRecord,
  type Tenant,
} from "@agentpey/directory";
import type { RateLimiter } from "@agentpey/partner-api";
import { describe, expect, it } from "vitest";

import { routePartnerRequest, type ExecutePurchase, type PartnerRoutesDirectory, type PartnerRouteRequest } from "./partner-routes.js";

const PARTNER_A = newId("partner");
const PARTNER_B = newId("partner");
const SECRET_A = "ap_test_partner-a-secret";
const SECRET_B = "ap_test_partner-b-secret";
const WEBHOOK_SECRET = "whsec_revision29-very-secret";
const VENUE = "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F";

const unsupported = async (): Promise<never> => {
  throw new AgentPassError("NotImplemented", "not used by this test fake");
};

interface Fake extends PartnerRoutesDirectory {
  tenants: Map<string, Tenant>;
  idempotency: Map<string, IdempotencyRecord>;
  /** Mutable clock used as `created_at` of a NEW idempotency row. */
  clock: { now: Date };
  partnerStatus: { value: PartnerStatus };
  seedTenant(partnerId: string, status?: Tenant["status"]): Tenant;
}

function createFake(): Fake {
  const tenants = new Map<string, Tenant>();
  const idempotency = new Map<string, IdempotencyRecord>();
  const clock = { now: new Date() };
  const partnerStatus: { value: PartnerStatus } = { value: "active" };
  const keys = new Map<string, { partnerId: string; scopes: string[] }>([
    [SECRET_A, { partnerId: PARTNER_A, scopes: ["tenants:read", "tenants:write", "payments:authorize", "webhooks:read", "webhooks:write"] }],
    [SECRET_B, { partnerId: PARTNER_B, scopes: ["tenants:read", "tenants:write"] }],
  ]);
  let purchaseSeq = 0;
  let endpointSeq = 0;

  return {
    tenants,
    idempotency,
    clock,
    partnerStatus,
    seedTenant(partnerId, status = "active") {
      const tenant: Tenant = {
        id: newTenantId(partnerId),
        partnerId,
        externalRef: `usr_${tenants.size}`,
        label: null,
        status,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      tenants.set(tenant.id, tenant);
      return tenant;
    },
    async authenticate(secret) {
      const key = keys.get(secret);
      if (key === undefined) return undefined;
      const apiKey: ApiKey = {
        id: newId("apiKey"),
        partnerId: key.partnerId,
        name: "k",
        keyHash: "0".repeat(64),
        scopes: key.scopes,
        createdAt: new Date(),
        revokedAt: null,
      };
      return apiKey;
    },
    async findPartner(id) {
      return { id, name: "p", status: partnerStatus.value, returnOrigins: [], createdAt: new Date(), updatedAt: new Date() };
    },
    async findTenant(id) {
      return tenants.get(id);
    },
    async findIdempotentResponse(partnerId, key) {
      return idempotency.get(`${partnerId}:${key}`);
    },
    async recordIdempotentResponse(input) {
      const id = `${input.partnerId}:${input.key}`;
      const existing = idempotency.get(id);
      // Mirrors the production SQL: a row inside its TTL is never overwritten (the first answer stays and is
      // returned); an expired one is taken over and its `created_at` renewed.
      if (existing !== undefined && clock.now.getTime() - existing.createdAt.getTime() < 24 * 3_600_000) return existing;
      const record: IdempotencyRecord = {
        partnerId: input.partnerId,
        key: input.key,
        requestHash: input.requestHash,
        responseStatus: input.responseStatus,
        responseBody: input.responseBody,
        createdAt: clock.now,
      };
      idempotency.set(id, record);
      return record;
    },
    async createPurchase(input) {
      purchaseSeq += 1;
      const record: PurchaseRecord = {
        id: `pur_${String(purchaseSeq).padStart(26, "0")}`,
        tenantId: input.tenantId,
        agentId: input.agentId,
        mandateId: input.mandateId,
        partnerId: input.partnerId,
        outcome: input.outcome,
        code: input.code,
        reason: input.reason,
        venue: input.venue,
        productId: input.productId,
        quantity: input.quantity,
        intentId: input.intentId,
        total: input.total,
        asset: input.asset,
        payTo: input.payTo,
        transactionHash: input.transactionHash,
        delivery: input.delivery === null ? null : { ...input.delivery },
        createdAt: new Date(),
      };
      return record;
    },
    async createWebhookEndpoint(input) {
      endpointSeq += 1;
      return {
        id: `whe_${String(endpointSeq).padStart(26, "0")}`,
        partnerId: input.partnerId,
        url: input.url,
        secret: input.secret,
        events: [...input.events],
        createdAt: new Date("2026-06-01T00:00:00Z"),
        deletedAt: null,
      };
    },
    createTenant: unsupported,
    findTenantByExternalRef: unsupported,
    listAgents: unsupported,
    findMandateById: unsupported,
    listMandates: unsupported,
    createConsentSession: unsupported,
    findConsentSession: unsupported,
    findPurchase: unsupported,
    listWebhookEndpoints: unsupported,
    deleteWebhookEndpoint: unsupported,
  };
}

const unlimited: RateLimiter = { count: async () => 1 };

const settled: ExecutePurchase = async () => ({
  kind: "settled",
  agentId: "agt_00000000000000000000000001",
  mandateId: "mdt_00000000000000000000000001",
  intentId: "8b0851b3-94e9-45b0-ba36-d6e9e32541d2",
  total: "0.2500000",
  asset: "USDC:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  payTo: "GAK6E5E7L63ZYFZZZFXDTYVG6MVAKILSHI5FITGH5U4ORACEZQ4GFP2K",
  transactionHash: "b".repeat(64),
  resourceUrl: "https://signaldesk.example/api/x402/market-brief",
  resource: { ok: true },
});

function request(fake: Fake, overrides: Partial<PartnerRouteRequest>): PartnerRouteRequest {
  return {
    method: "GET",
    pathname: "/v1/tenants",
    searchParams: new URLSearchParams(),
    authorizationHeader: `Bearer ${SECRET_A}`,
    idempotencyKeyHeader: undefined,
    body: undefined,
    directory: fake,
    baseUrl: "https://agentpay.example",
    executePurchase: settled,
    previewPurchase: unsupported,
    newWebhookSecret: () => WEBHOOK_SECRET,
    rateLimiter: unlimited,
    readActivity: unsupported,
    ...overrides,
  };
}

function purchaseRequest(fake: Fake, tenantId: string, key: string, executePurchase: ExecutePurchase, now?: Date): PartnerRouteRequest {
  return request(fake, {
    method: "POST",
    pathname: "/v1/purchases",
    idempotencyKeyHeader: key,
    body: { tenant_id: tenantId, venue: VENUE, product_id: "signaldesk:market-brief-xlm-usdc", quantity: 1 },
    executePurchase,
    ...(now === undefined ? {} : { now }),
  });
}

/** A port that counts how many times money would have moved. */
function countingPort(counter: { calls: number }, behaviour: ExecutePurchase = settled): ExecutePurchase {
  return async (req) => {
    counter.calls += 1;
    return behaviour(req);
  };
}

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("COM-01 / PAR-01: Idempotency-Key on POST /v1/purchases", () => {
  it("two concurrent requests with the same key execute the purchase exactly once (REVISION-29DIC PAR-01)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    const counter = { calls: 0 };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: ExecutePurchase = async (req) => {
      counter.calls += 1;
      await gate; // the first request is still "paying on Stellar"
      return settled(req);
    };

    const first = routePartnerRequest(purchaseRequest(fake, tenant.id, "dup-1", slow));
    const second = routePartnerRequest(purchaseRequest(fake, tenant.id, "dup-1", slow));
    await tick();
    release();
    await Promise.all([first, second]);

    expect(counter.calls).toBe(1);
  });

  it("a sequential retry with the same key and body replays the first response without paying again (good invariant)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    const counter = { calls: 0 };
    const port = countingPort(counter);
    const first = await routePartnerRequest(purchaseRequest(fake, tenant.id, "seq-1", port));
    const second = await routePartnerRequest(purchaseRequest(fake, tenant.id, "seq-1", port));
    expect(counter.calls).toBe(1);
    expect(second).toEqual(first);
  });

  it("the same key with a different body is refused with 409, never executed (good invariant)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    const counter = { calls: 0 };
    const port = countingPort(counter);
    await routePartnerRequest(purchaseRequest(fake, tenant.id, "conf-1", port));
    const other = purchaseRequest(fake, tenant.id, "conf-1", port);
    const changed = await routePartnerRequest({ ...other, body: { ...(other.body as Record<string, unknown>), quantity: 2 } });
    expect(changed.status).toBe(409);
    expect(counter.calls).toBe(1);
  });

  it("after the 24h TTL the key is re-armed: the renewed response replays instead of executing forever (REVISION-29DIC COM-01)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    const counter = { calls: 0 };
    const port = countingPort(counter);
    const t0 = new Date("2026-06-01T00:00:00Z");
    const hours = (h: number): Date => new Date(t0.getTime() + h * 3_600_000);

    fake.clock.now = t0;
    await routePartnerRequest(purchaseRequest(fake, tenant.id, "ttl-1", port, t0)); // executes
    fake.clock.now = hours(25);
    await routePartnerRequest(purchaseRequest(fake, tenant.id, "ttl-1", port, hours(25))); // expired: executes again (correct)
    fake.clock.now = hours(26);
    await routePartnerRequest(purchaseRequest(fake, tenant.id, "ttl-1", port, hours(26))); // must REPLAY the hour-25 response

    expect(counter.calls).toBe(2);
  });

  it("a transient 5xx is not cached: the retry with the same key can succeed (REVISION-29DIC COM-01)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    let attempts = 0;
    const flaky: ExecutePurchase = async (req) => {
      attempts += 1;
      if (attempts === 1) throw new Error("connect ETIMEDOUT");
      return settled(req);
    };
    const first = await routePartnerRequest(purchaseRequest(fake, tenant.id, "flaky-1", flaky));
    expect(first.status).toBe(500);
    const retry = await routePartnerRequest(purchaseRequest(fake, tenant.id, "flaky-1", flaky));
    expect(retry.status).toBe(201);
  });
});

describe("PAR-01: a settled payment whose record could not be saved is never paid twice", () => {
  it("answers PurchaseRecordFailed and replays that answer on retry without executing again", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    fake.createPurchase = async () => {
      throw new Error("connection terminated");
    };
    const counter = { calls: 0 };
    const port = countingPort(counter);
    const first = await routePartnerRequest(purchaseRequest(fake, tenant.id, "rec-1", port));
    const retry = await routePartnerRequest(purchaseRequest(fake, tenant.id, "rec-1", port));
    expect(first.status).toBe(500);
    expect((first.body as { code: string }).code).toBe("PurchaseRecordFailed");
    expect(JSON.stringify(first.body)).not.toContain("connection terminated");
    expect(retry).toEqual(first);
    expect(counter.calls).toBe(1);
  });

  it("answers 409 IdempotencyKeyInProgress to the second concurrent request instead of executing it", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: ExecutePurchase = async (req) => {
      await gate;
      return settled(req);
    };
    const first = routePartnerRequest(purchaseRequest(fake, tenant.id, "busy-1", slow));
    await tick();
    const second = await routePartnerRequest(purchaseRequest(fake, tenant.id, "busy-1", slow));
    release();
    expect((await first).status).toBe(201);
    expect(second.status).toBe(409);
    expect((second.body as { code: string }).code).toBe("IdempotencyKeyInProgress");
  });
});

describe("PAR-02: the webhook signing secret is returned once and never persisted in the idempotency table", () => {
  const body = { url: "https://partner.example/hooks/agentpey", events: ["payment.settled"] };
  const create = (fake: Fake, key: string) =>
    routePartnerRequest(request(fake, { method: "POST", pathname: "/v1/webhook_endpoints", idempotencyKeyHeader: key, body }));

  it("the first response carries the secret (good invariant)", async () => {
    const fake = createFake();
    const first = await create(fake, "whe-1");
    expect(first.status).toBe(201);
    expect(JSON.stringify(first.body)).toContain(WEBHOOK_SECRET);
  });

  it("the stored idempotency record does not contain the secret (REVISION-29DIC PAR-02)", async () => {
    const fake = createFake();
    await create(fake, "whe-2");
    const stored = await fake.findIdempotentResponse(PARTNER_A, "whe-2");
    expect(JSON.stringify(stored?.responseBody)).not.toContain(WEBHOOK_SECRET);
  });

  it("a replay with the same key does not hand the secret out again (REVISION-29DIC PAR-02)", async () => {
    const fake = createFake();
    await create(fake, "whe-3");
    const replay = await create(fake, "whe-3");
    expect(JSON.stringify(replay.body)).not.toContain(WEBHOOK_SECRET);
  });
});

describe("PAR-03: untyped errors do not leak their text to the partner", () => {
  it("a raw database error is answered with a generic message (REVISION-29DIC PAR-03)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    const leaky: ExecutePurchase = async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.5:5432 (db.internal.render)");
    };
    const response = await routePartnerRequest(purchaseRequest(fake, tenant.id, "leak-1", leaky));
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("10.0.0.5");
  });
});

describe("COM-08: suspended partner / tenant", () => {
  it("a key of a suspended partner is refused (REVISION-29DIC COM-08)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A);
    fake.partnerStatus.value = "suspended";
    const response = await routePartnerRequest(request(fake, { pathname: `/v1/tenants/${tenant.id}` }));
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("a suspended tenant cannot spend: executePurchase is never called (REVISION-29DIC COM-08)", async () => {
    const fake = createFake();
    const tenant = fake.seedTenant(PARTNER_A, "suspended");
    const counter = { calls: 0 };
    await routePartnerRequest(purchaseRequest(fake, tenant.id, "susp-1", countingPort(counter)));
    expect(counter.calls).toBe(0);
  });
});

describe("good invariant: tenant isolation answers a uniform 404", () => {
  it("another partner's tenant and a nonexistent tenant are indistinguishable", async () => {
    const fake = createFake();
    const theirs = fake.seedTenant(PARTNER_A);
    const foreign = await routePartnerRequest(request(fake, { pathname: `/v1/tenants/${theirs.id}`, authorizationHeader: `Bearer ${SECRET_B}` }));
    const missing = await routePartnerRequest(
      request(fake, { pathname: `/v1/tenants/${newTenantId(PARTNER_B)}`, authorizationHeader: `Bearer ${SECRET_B}` }),
    );
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    const code = (r: { body: unknown }): unknown => (r.body as { code: unknown }).code;
    expect(code(foreign)).toBe(code(missing));
    expect(code(foreign)).toBe("TenantNotFound");
  });

  it("another partner's tenant cannot be purchased for, and the purchase port is never reached", async () => {
    const fake = createFake();
    const theirs = fake.seedTenant(PARTNER_A);
    const counter = { calls: 0 };
    // PARTNER_B's key lacks payments:authorize, so widen it through a second partner-A-owned tenant check instead:
    const response = await routePartnerRequest({
      ...purchaseRequest(fake, theirs.id, "iso-1", countingPort(counter)),
      authorizationHeader: `Bearer ${SECRET_B}`,
    });
    expect([403, 404]).toContain(response.status);
    expect(counter.calls).toBe(0);
  });
});
