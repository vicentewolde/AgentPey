import { createHash } from "node:crypto";

import { AgentPassError, stellarAddressToDid } from "@agentpass/core";
import {
  newId,
  newTenantId,
  type AgentInstance,
  type ApiKey,
  type ConsentSessionRecord,
  type IdempotencyRecord,
  type MandateRecord,
  type Tenant,
  type PurchaseRecord,
} from "@agentpey/directory";
import { Keypair } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it } from "vitest";

import {
  routePartnerRequest,
  statusForError,
  type ExecutePurchase,
  type PartnerRoutesDirectory,
  type PreviewPurchase,
} from "./partner-routes.js";
import type { RateLimiter } from "@agentpey/partner-api";

const PARTNER_A = newId("partner");
const PARTNER_B = newId("partner");
const SECRET_A = "ap_test_partner-a-secret";
const SECRET_B = "ap_test_partner-b-secret";

interface FakeDirectory extends PartnerRoutesDirectory {
  seedTenant(overrides?: Partial<Tenant>): Tenant;
  seedAgent(tenantId: string, overrides?: Partial<AgentInstance>): AgentInstance;
  seedMandate(tenantId: string, overrides?: Partial<MandateRecord>): MandateRecord;
  seedConsentSession(tenantId: string, overrides?: Partial<ConsentSessionRecord>): ConsentSessionRecord;
  revoke(secret: string): void;
  createTenantCalls: number;
  createConsentSessionCalls: number;
  /** T81: what this partner is allowed to redirect back to. */
  setReturnOrigins(origins: readonly string[]): void;
  /** T93: how many purchase rows exist, so a test can prove a preview wrote none. */
  purchaseCount(): number;
  /** T94: every endpoint ever registered, deleted ones included. */
  webhookEndpointCount(): number;
  /** T93: narrows a key's permissions, to prove a route really requires its own scope. */
  setScopes(secret: string, scopes: readonly string[]): void;
}

function fakeApiKeyRecord(partnerId: string, scopes: readonly string[]): ApiKey {
  return {
    id: newId("apiKey"),
    partnerId,
    name: "test key",
    keyHash: "0".repeat(64),
    scopes: [...scopes],
    createdAt: new Date(),
    revokedAt: null,
  };
}

function createFakeDirectory(): FakeDirectory {
  const apiKeys = new Map<string, { partnerId: string; scopes: readonly string[]; revoked: boolean }>();
  apiKeys.set(SECRET_A, { partnerId: PARTNER_A, scopes: ["tenants:read", "tenants:write", "agents:read", "mandates:read", "consent_sessions:read", "consent_sessions:write", "payments:authorize", "payments:preview", "payments:read", "vault:read", "webhooks:read", "webhooks:write"], revoked: false });
  apiKeys.set(SECRET_B, { partnerId: PARTNER_B, scopes: ["tenants:read", "tenants:write", "agents:read", "mandates:read", "consent_sessions:read", "consent_sessions:write"], revoked: false });

  const tenants = new Map<string, Tenant>();
  const agentsByTenant = new Map<string, AgentInstance[]>();
  const mandatesById = new Map<string, MandateRecord>();
  const mandatesByTenant = new Map<string, MandateRecord[]>();
  const idempotency = new Map<string, IdempotencyRecord>();
  const consentSessions = new Map<string, ConsentSessionRecord>();
  const purchases = new Map<string, PurchaseRecord>();
  const webhookEndpoints = new Map<
    string,
    { id: string; partnerId: string; url: string; secret: string; events: string[]; createdAt: Date; deletedAt: Date | null }
  >();
  let createTenantCalls = 0;
  let createConsentSessionCalls = 0;
  let returnOrigins: readonly string[] = [];
  let purchaseSeq = 0;

  return {
    get createTenantCalls() {
      return createTenantCalls;
    },

    get createConsentSessionCalls() {
      return createConsentSessionCalls;
    },

    setReturnOrigins(origins) {
      returnOrigins = origins;
    },

    async findPartner(id) {
      return {
        id,
        name: "test partner",
        status: "active",
        returnOrigins: [...returnOrigins],
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    },

    async createPurchase(input) {
      purchaseSeq += 1;
      const record: PurchaseRecord = {
        id: `pur_0000000000000000000000000${purchaseSeq}`.slice(0, 30),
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
        createdAt: new Date("2026-09-12T00:00:00.000Z"),
      };
      purchases.set(record.id, record);
      return record;
    },

    async findPurchase(id) {
      return purchases.get(id);
    },

    revoke(secret) {
      const key = apiKeys.get(secret);
      if (key !== undefined) key.revoked = true;
    },

    purchaseCount() {
      return purchases.size;
    },

    webhookEndpointCount() {
      return webhookEndpoints.size;
    },

    async createWebhookEndpoint(input) {
      const endpoint = {
        id: `whe_${String(webhookEndpoints.size + 1).padStart(26, "0")}`,
        partnerId: input.partnerId,
        url: input.url,
        secret: input.secret,
        events: [...input.events],
        createdAt: new Date("2026-09-20T00:00:00.000Z"),
        deletedAt: null as Date | null,
      };
      webhookEndpoints.set(endpoint.id, endpoint);
      return endpoint;
    },

    async listWebhookEndpoints(partnerId) {
      return [...webhookEndpoints.values()].filter(
        (endpoint) => endpoint.partnerId === partnerId && endpoint.deletedAt === null,
      );
    },

    async deleteWebhookEndpoint(id, partnerId, at) {
      const endpoint = webhookEndpoints.get(id);
      if (endpoint === undefined || endpoint.partnerId !== partnerId || endpoint.deletedAt !== null) return false;
      endpoint.deletedAt = at ?? new Date();
      return true;
    },

    setScopes(secret, scopes) {
      const key = apiKeys.get(secret);
      if (key !== undefined) key.scopes = [...scopes];
    },

    seedTenant(overrides = {}) {
      const tenant: Tenant = {
        id: newTenantId(overrides.partnerId ?? PARTNER_A),
        partnerId: PARTNER_A,
        externalRef: `usr_${tenants.size}`,
        label: null,
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      };
      tenants.set(tenant.id, tenant);
      return tenant;
    },

    seedAgent(tenantId, overrides = {}) {
      const keypair = Keypair.random();
      const agent: AgentInstance = {
        id: newId("agent"),
        tenantId,
        keyIndex: agentsByTenant.get(tenantId)?.length ?? 0,
        address: keypair.publicKey(),
        did: stellarAddressToDid(keypair.publicKey(), "testnet"),
        label: null,
        status: "active",
        onchainState: "derived",
        policyRailContractId: null,
        policyRailFundedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      };
      agentsByTenant.set(tenantId, [...(agentsByTenant.get(tenantId) ?? []), agent]);
      return agent;
    },

    seedMandate(tenantId, overrides = {}) {
      const mandate: MandateRecord = {
        id: newId("mandate"),
        tenantId,
        agentId: newId("agent"),
        principalId: newId("principal"),
        mandateHash: createHash("sha256").update(newId("mandate")).digest("hex"),
        signatureKind: "wallet-sep53",
        document: {},
        signature: "sig",
        jws: null,
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
        validUntil: new Date("2026-12-01T00:00:00.000Z"),
        anchorTx: "tx-1",
        supersedesId: null,
        revokedAt: null,
        revokeTx: null,
        createdAt: new Date(),
        ...overrides,
      };
      mandatesById.set(mandate.id, mandate);
      mandatesByTenant.set(tenantId, [...(mandatesByTenant.get(tenantId) ?? []), mandate]);
      return mandate;
    },

    seedConsentSession(tenantId, overrides = {}) {
      const now = new Date();
      const session: ConsentSessionRecord = {
        id: newId("consentSession"),
        tenantId,
        status: "pending",
        grant: { actions: ["catalog:read"], venues: [], assets: [], limits: { perTx: "1", perDay: "1", currency: "USDC" } },
        validFrom: now,
        validUntil: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
        returnUrl: null,
        mandateId: null,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        ...overrides,
      };
      consentSessions.set(session.id, session);
      return session;
    },

    async authenticate(secret) {
      const key = apiKeys.get(secret);
      if (key === undefined || key.revoked) return undefined;
      return fakeApiKeyRecord(key.partnerId, key.scopes);
    },

    async createTenant(input) {
      createTenantCalls += 1;
      const existing = [...tenants.values()].find((t) => t.partnerId === input.partnerId && t.externalRef === input.externalRef);
      if (existing !== undefined) {
        throw new AgentPassError("TenantAlreadyExists", "this partner already has a tenant for that external reference");
      }
      const tenant: Tenant = {
        id: newTenantId(input.partnerId),
        partnerId: input.partnerId,
        externalRef: input.externalRef,
        label: input.label ?? null,
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      tenants.set(tenant.id, tenant);
      return tenant;
    },

    async findTenant(id) {
      return tenants.get(id);
    },

    async findTenantByExternalRef(partnerId, externalRef) {
      return [...tenants.values()].find((t) => t.partnerId === partnerId && t.externalRef === externalRef);
    },

    async listAgents(tenantId) {
      return agentsByTenant.get(tenantId) ?? [];
    },

    async findMandateById(id) {
      return mandatesById.get(id);
    },

    async listMandates(tenantId) {
      return mandatesByTenant.get(tenantId) ?? [];
    },

    async findIdempotentResponse(partnerId, key) {
      return idempotency.get(`${partnerId}:${key}`);
    },

    async recordIdempotentResponse(input) {
      const record: IdempotencyRecord = {
        partnerId: input.partnerId,
        key: input.key,
        requestHash: input.requestHash,
        responseStatus: input.responseStatus,
        responseBody: input.responseBody,
        createdAt: new Date(),
      };
      idempotency.set(`${input.partnerId}:${input.key}`, record);
      return record;
    },

    async createConsentSession(input) {
      createConsentSessionCalls += 1;
      const session: ConsentSessionRecord = {
        id: newId("consentSession"),
        tenantId: input.tenantId,
        status: "pending",
        grant: input.grant,
        validFrom: input.validFrom,
        validUntil: input.validUntil,
        returnUrl: input.returnUrl ?? null,
        mandateId: null,
        createdAt: new Date(),
        expiresAt: input.expiresAt,
      };
      consentSessions.set(session.id, session);
      return session;
    },

    async findConsentSession(id) {
      return consentSessions.get(id);
    },
  };
}

let directory: FakeDirectory;

beforeEach(() => {
  directory = createFakeDirectory();
});

/** A purchase port that settles — the default for tests not about refusals. */
const settlingPurchase: ExecutePurchase = async (request) => ({
  kind: "settled",
  agentId: "agt_00000000000000000000000001",
  mandateId: request.mandateId ?? "mdt_00000000000000000000000001",
  intentId: "8b0851b3-94e9-45b0-ba36-d6e9e32541d2",
  total: "0.2500000",
  asset: "USDC:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  payTo: "GAK6E5E7L63ZYFZZZFXDTYVG6MVAKILSHI5FITGH5U4ORACEZQ4GFP2K",
  transactionHash: "b".repeat(64),
  resourceUrl: "https://signaldesk.example/api/x402/market-brief",
  // Shaped like the body SignalDesk releases: the delivery facts live inside it.
  resource: {
    ok: true,
    delivery_id: "01M2E2WZBRT9TVVWNRFX3D6Y2A",
    artifact_url: "https://signaldesk.example/deliveries/01M2E2WZBRT9TVVWNRFX3D6Y2A",
    receipt_hash: "c".repeat(64),
  },
});

/** A limiter that counts nothing and refuses nothing — the default for tests not about T95. */
const unlimited: RateLimiter = { count: async () => 1 };

/** The default preview port: every layer would allow it. */
const allowingPreview: PreviewPurchase = async () => ({
  kind: "preview",
  wouldSettle: true,
  agentId: "agt_00000000000000000000000001",
  mandateId: "mdt_00000000000000000000000001",
  code: null,
  reason: null,
  total: "0.3500000",
  asset: "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  spentToday: "0.3500000",
  perDayLimit: "1.0000000",
});

function baseRequest(overrides: Partial<Parameters<typeof routePartnerRequest>[0]> = {}) {
  return {
    method: "GET",
    pathname: "/v1/tenants",
    searchParams: new URLSearchParams(),
    authorizationHeader: `Bearer ${SECRET_A}`,
    idempotencyKeyHeader: undefined,
    body: undefined,
    directory,
    baseUrl: "https://agentpay.example",
    // The default port settles. Tests that care about a refusal override it.
    executePurchase: settlingPurchase,
    // The default preview says yes, for the same reason.
    previewPurchase: allowingPreview,
    // Deterministic, so a test can assert the secret is returned exactly once.
    newWebhookSecret: () => "whsec_test-secret",
    // Never over the limit by default; the T95 tests below supply their own.
    rateLimiter: unlimited,
    readActivity: async (tenantId: string) => ({ tenant_id: tenantId, mandate: null, per_day: null, rail: null, purchases: [], refusals: [] }),
    ...overrides,
  };
}

describe("statusForError", () => {
  it("maps every code this route layer produces or passes through", () => {
    expect(statusForError(new AgentPassError("MissingApiKey", "x"))).toBe(401);
    expect(statusForError(new AgentPassError("InvalidApiKey", "x"))).toBe(401);
    expect(statusForError(new AgentPassError("ScopeNotGranted", "x"))).toBe(403);
    expect(statusForError(new AgentPassError("IdempotencyKeyRequired", "x"))).toBe(400);
    expect(statusForError(new AgentPassError("IdempotencyKeyConflict", "x"))).toBe(409);
    expect(statusForError(new AgentPassError("TenantNotFound", "x"))).toBe(404);
    expect(statusForError(new AgentPassError("NotImplemented", "x"))).toBe(501);
    expect(statusForError(new AgentPassError("PurchaseNotFound", "x"))).toBe(404);
    // T94: a URL this platform will not send to is the partner's mistake to
    // fix, not an outage — and a 500 would tell them to retry it.
    expect(statusForError(new AgentPassError("WebhookUrlNotAllowed", "x"))).toBe(400);
    expect(statusForError(new AgentPassError("WebhookEndpointNotFound", "x"))).toBe(404);
    // A code this layer never anticipated must not masquerade as a client mistake.
    expect(statusForError(new AgentPassError("VaultCorrupted", "x"))).toBe(500);
    expect(statusForError(new Error("plain"))).toBe(500);
  });
});

describe("routePartnerRequest — auth", () => {
  it("401s with no Authorization header", async () => {
    const result = await routePartnerRequest(
      baseRequest({ pathname: `/v1/tenants/${newTenantId(PARTNER_A)}`, authorizationHeader: undefined }),
    );
    expect(result.status).toBe(401);
  });

  it("401s once the api key is revoked", async () => {
    directory.revoke(SECRET_A);
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/tenants/${newTenantId(PARTNER_A)}` }));
    expect(result.status).toBe(401);
  });

  it("404s for an unknown /v1 route", async () => {
    const result = await routePartnerRequest(baseRequest({ pathname: "/v1/nope" }));
    expect(result.status).toBe(404);
  });
});

describe("routePartnerRequest — POST /v1/tenants", () => {
  function createRequest(body: unknown, idempotencyKeyHeader?: string) {
    return baseRequest({ method: "POST", pathname: "/v1/tenants", body, idempotencyKeyHeader });
  }

  it("requires an Idempotency-Key", async () => {
    const result = await routePartnerRequest(createRequest({ external_ref: "usr_1" }));
    expect(result.status).toBe(400);
    expect(directory.createTenantCalls).toBe(0);
  });

  it("creates a tenant and returns 201", async () => {
    const result = await routePartnerRequest(createRequest({ external_ref: "usr_1" }, "key-1"));
    expect(result.status).toBe(201);
    expect((result.body as { data: { external_ref: string } }).data.external_ref).toBe("usr_1");
    expect(directory.createTenantCalls).toBe(1);
  });

  it("replays the same response for a repeated Idempotency-Key with the same body, without creating twice", async () => {
    const first = await routePartnerRequest(createRequest({ external_ref: "usr_2" }, "key-2"));
    const second = await routePartnerRequest(createRequest({ external_ref: "usr_2" }, "key-2"));
    expect(second).toEqual(first);
    expect(directory.createTenantCalls).toBe(1);
  });

  it("conflicts when the same Idempotency-Key repeats with a different body", async () => {
    await routePartnerRequest(createRequest({ external_ref: "usr_3" }, "key-3"));
    const result = await routePartnerRequest(createRequest({ external_ref: "usr_different" }, "key-3"));
    expect(result.status).toBe(409);
    expect(directory.createTenantCalls).toBe(1);
  });

  it("is idempotent on (partner, external_ref) at the business level too — a fresh Idempotency-Key still finds the existing tenant", async () => {
    const first = await routePartnerRequest(createRequest({ external_ref: "usr_4" }, "key-4a"));
    const second = await routePartnerRequest(createRequest({ external_ref: "usr_4" }, "key-4b"));
    expect(second.status).toBe(200);
    expect((second.body as { data: { id: string } }).data.id).toBe((first.body as { data: { id: string } }).data.id);
    expect(directory.createTenantCalls).toBe(2);
  });

  it("400s a malformed body without ever calling createTenant", async () => {
    const result = await routePartnerRequest(createRequest({}, "key-5"));
    expect(result.status).toBe(400);
    expect(directory.createTenantCalls).toBe(0);
  });

  it("403s a key that lacks tenants:write, without creating anything", async () => {
    const restricted = "ap_test_readonly-secret-key";
    const scopedDirectory = createFakeDirectory();
    // Reach into the fake to add a read-only key by authenticating through the normal seam.
    const original = scopedDirectory.authenticate.bind(scopedDirectory);
    scopedDirectory.authenticate = async (secret) => (secret === restricted ? fakeApiKeyRecord(PARTNER_A, ["tenants:read"]) : original(secret));

    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/tenants", body: { external_ref: "usr_x" }, idempotencyKeyHeader: "key-x", authorizationHeader: `Bearer ${restricted}`, directory: scopedDirectory }),
    );
    expect(result.status).toBe(403);
  });
});

describe("routePartnerRequest — GET /v1/tenants/{id}", () => {
  it("returns the tenant when it belongs to this partner", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A, externalRef: "usr_owned" });
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/tenants/${tenant.id}` }));
    expect(result.status).toBe(200);
    expect((result.body as { data: { id: string } }).data.id).toBe(tenant.id);
  });

  it("404s a tenant that belongs to a different partner, instead of 403 — never confirms it exists", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B, externalRef: "usr_not_mine" });
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/tenants/${tenant.id}` }));
    expect(result.status).toBe(404);
  });

  it("404s a tenant id that does not exist at all", async () => {
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/tenants/${newTenantId(PARTNER_A)}` }));
    expect(result.status).toBe(404);
  });
});

describe("routePartnerRequest — GET /v1/agents", () => {
  it("requires tenant_id", async () => {
    const result = await routePartnerRequest(baseRequest({ pathname: "/v1/agents" }));
    expect(result.status).toBe(400);
  });

  it("lists a tenant's agents, mapped to the public resource shape", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const agent = directory.seedAgent(tenant.id);
    const result = await routePartnerRequest(
      baseRequest({ pathname: "/v1/agents", searchParams: new URLSearchParams({ tenant_id: tenant.id }) }),
    );
    expect(result.status).toBe(200);
    expect((result.body as { data: Array<{ id: string }> }).data).toEqual([expect.objectContaining({ id: agent.id })]);
  });

  it("404s when the tenant belongs to a different partner", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    const result = await routePartnerRequest(
      baseRequest({ pathname: "/v1/agents", searchParams: new URLSearchParams({ tenant_id: tenant.id }) }),
    );
    expect(result.status).toBe(404);
  });
});

describe("routePartnerRequest — GET /v1/mandates/{id} and /v1/mandates", () => {
  it("computes status from validity/revocation the same way toMandateResource does", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const mandate = directory.seedMandate(tenant.id);
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/mandates/${mandate.id}`, now: new Date("2026-06-01T00:00:00.000Z") }));
    expect(result.status).toBe(200);
    expect((result.body as { data: { status: string } }).data.status).toBe("active");
  });

  it("404s a mandate whose tenant belongs to a different partner", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    const mandate = directory.seedMandate(tenant.id);
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/mandates/${mandate.id}` }));
    expect(result.status).toBe(404);
  });

  it("404s an unknown mandate id", async () => {
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/mandates/${newId("mandate")}` }));
    expect(result.status).toBe(404);
  });

  it("lists every mandate of a tenant regardless of status, not only active ones", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const active = directory.seedMandate(tenant.id);
    const revoked = directory.seedMandate(tenant.id, { revokedAt: new Date("2026-02-01T00:00:00.000Z") });
    const result = await routePartnerRequest(
      baseRequest({ pathname: "/v1/mandates", searchParams: new URLSearchParams({ tenant_id: tenant.id }) }),
    );
    expect(result.status).toBe(200);
    const ids = (result.body as { data: Array<{ id: string }> }).data.map((m) => m.id).sort();
    expect(ids).toEqual([active.id, revoked.id].sort());
  });
});

describe("routePartnerRequest — POST /v1/consent_sessions", () => {
  const validBody = {
    tenant_id: "",
    grant: {
      actions: ["catalog:read"],
      venues: [],
      assets: [],
      limits: { perTx: "1", perDay: "1", currency: "USDC" },
      payTo: ["GDVR2KDK5DSMNYZJKNISUIOBDC6FZK3XZOIQWSS7KL4BRMD5BMW6RMCQ"],
    },
    valid_until: "2026-12-01T00:00:00.000Z",
  };

  it("requires an Idempotency-Key", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/consent_sessions", body: { ...validBody, tenant_id: tenant.id } }),
    );
    expect(result.status).toBe(400);
    expect(directory.createConsentSessionCalls).toBe(0);
  });

  it("creates a pending consent session with a consent_url built from baseUrl", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/consent_sessions",
        body: { ...validBody, tenant_id: tenant.id },
        idempotencyKeyHeader: "cs-key-1",
        baseUrl: "https://agentpay.example",
      }),
    );
    expect(result.status).toBe(201);
    const data = (result.body as { data: { id: string; status: string; consent_url: string; tenant_id: string } }).data;
    expect(data.status).toBe("pending");
    expect(data.tenant_id).toBe(tenant.id);
    expect(data.consent_url).toBe(`https://agentpay.example/consent/${data.id}`);
    expect(directory.createConsentSessionCalls).toBe(1);
  });

  it("404s when the tenant belongs to a different partner, and never creates a session", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/consent_sessions",
        body: { ...validBody, tenant_id: tenant.id },
        idempotencyKeyHeader: "cs-key-2",
      }),
    );
    expect(result.status).toBe(404);
    expect(directory.createConsentSessionCalls).toBe(0);
  });

  it("400s a malformed grant without creating anything", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/consent_sessions",
        body: { tenant_id: tenant.id, grant: { actions: [] }, valid_until: "2026-12-01T00:00:00.000Z" },
        idempotencyKeyHeader: "cs-key-3",
      }),
    );
    expect(result.status).toBe(400);
    expect(directory.createConsentSessionCalls).toBe(0);
  });

  // C-123: a Mandate without payTo lets the agent pay any account a 402 names.
  it("400s a grant that names no payee, without creating anything", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const { payTo: _payTo, ...grant } = validBody.grant;
    const missing = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/consent_sessions",
        body: { ...validBody, tenant_id: tenant.id, grant },
        idempotencyKeyHeader: "cs-key-4",
      }),
    );
    const empty = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/consent_sessions",
        body: { ...validBody, tenant_id: tenant.id, grant: { ...grant, payTo: [] } },
        idempotencyKeyHeader: "cs-key-5",
      }),
    );
    expect(missing.status).toBe(400);
    expect(empty.status).toBe(400);
    expect(directory.createConsentSessionCalls).toBe(0);
  });
});

/**
 * T81. A consent session ends with a redirect, so an unchecked `return_url`
 * would make the consent page an open redirect hosted on AgentPey's own
 * domain — the most credible possible place for one, since it is exactly
 * where the person was told to go and sign.
 */
describe("routePartnerRequest — POST /v1/consent_sessions return_url allowlist", () => {
  const validBody = {
    tenant_id: "",
    grant: {
      actions: ["catalog:read"],
      venues: [],
      assets: [],
      limits: { perTx: "1", perDay: "1", currency: "USDC" },
      payTo: ["GDVR2KDK5DSMNYZJKNISUIOBDC6FZK3XZOIQWSS7KL4BRMD5BMW6RMCQ"],
    },
    valid_until: "2026-12-01T00:00:00.000Z",
  };

  async function create(returnUrl: string | undefined, key: string) {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    return routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/consent_sessions",
        body: { ...validBody, tenant_id: tenant.id, ...(returnUrl === undefined ? {} : { return_url: returnUrl }) },
        idempotencyKeyHeader: key,
        baseUrl: "https://agentpay.example",
      }),
    );
  }

  it("accepts a return_url whose origin the partner registered", async () => {
    directory.setReturnOrigins(["https://realops.example"]);
    const result = await create("https://realops.example/agentes/rag_1", "ru-1");

    expect(result.status).toBe(201);
    expect((result.body as { data: { return_url: string } }).data.return_url).toBe("https://realops.example/agentes/rag_1");
  });

  it("refuses an origin the partner never registered, without creating a session", async () => {
    directory.setReturnOrigins(["https://realops.example"]);
    const before = directory.createConsentSessionCalls;
    const result = await create("https://attacker.test/volver", "ru-2");

    expect(result.status).toBe(400);
    expect((result.body as { code: string }).code).toBe("ReturnUrlNotAllowed");
    expect(directory.createConsentSessionCalls).toBe(before);
  });

  it("refuses a lookalike host", async () => {
    directory.setReturnOrigins(["https://realops.example"]);
    const result = await create("https://realops.example.attacker.test/volver", "ru-3");

    expect(result.status).toBe(400);
  });

  it("refuses every return_url for a partner that registered none", async () => {
    directory.setReturnOrigins([]);
    const result = await create("https://realops.example/volver", "ru-4");

    expect(result.status).toBe(400);
  });

  it("still creates a session with no return_url at all — the redirect is optional", async () => {
    directory.setReturnOrigins([]);
    const result = await create(undefined, "ru-5");

    expect(result.status).toBe(201);
    expect((result.body as { data: { return_url: string | null } }).data.return_url).toBeNull();
  });
});

describe("routePartnerRequest — GET /v1/consent_sessions/{id}", () => {
  it("returns a pending session with its consent_url", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const session = directory.seedConsentSession(tenant.id);
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/consent_sessions/${session.id}` }));
    expect(result.status).toBe(200);
    const data = (result.body as { data: { status: string; consent_url: string | null } }).data;
    expect(data.status).toBe("pending");
    expect(data.consent_url).toBe(`https://agentpay.example/consent/${session.id}`);
  });

  it("hides consent_url and shows the mandate_id once completed", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const mandateId = newId("mandate");
    const session = directory.seedConsentSession(tenant.id, { status: "completed", mandateId });
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/consent_sessions/${session.id}` }));
    const data = (result.body as { data: { consent_url: string | null; mandate_id: string | null } }).data;
    expect(data.consent_url).toBeNull();
    expect(data.mandate_id).toBe(mandateId);
  });

  it("shows status 'expired' once the invitation window passes, purely computed", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const past = new Date("2026-01-01T00:00:00.000Z");
    const session = directory.seedConsentSession(tenant.id, { expiresAt: past });
    const result = await routePartnerRequest(
      baseRequest({ pathname: `/v1/consent_sessions/${session.id}`, now: new Date("2026-06-01T00:00:00.000Z") }),
    );
    expect((result.body as { data: { status: string } }).data.status).toBe("expired");
  });

  it("404s a consent session belonging to a different partner", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    const session = directory.seedConsentSession(tenant.id);
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/consent_sessions/${session.id}` }));
    expect(result.status).toBe(404);
  });

  it("404s an id that does not exist", async () => {
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/consent_sessions/${newId("consentSession")}` }));
    expect(result.status).toBe(404);
  });
});

describe("routePartnerRequest — POST /v1/purchases", () => {
  const VENUE = "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F";

  function purchaseBody(tenantId: string, overrides: Record<string, unknown> = {}) {
    return { tenant_id: tenantId, venue: VENUE, product_id: "signaldesk:market-brief-xlm-usdc", quantity: 1, ...overrides };
  }

  const refusingPurchase: ExecutePurchase = async (request) => ({
    kind: "refused",
    agentId: "agt_00000000000000000000000001",
    mandateId: request.mandateId ?? "mdt_00000000000000000000000001",
    code: "MandateProductNotAllowed",
    reason: "tu Mandato no permite este producto",
    details: { productId: "otro" },
    intentId: "8b0851b3-94e9-45b0-ba36-d6e9e32541d2",
  });

  it("settles, and hands back the transaction plus a link the buyer can check themselves", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases", body: purchaseBody(tenant.id), idempotencyKeyHeader: "pur-1" }),
    );
    expect(result.status).toBe(201);
    const data = (result.body as { data: { outcome: string; transaction_hash: string; explorer_url: string; delivery: unknown } }).data;
    expect(data.outcome).toBe("settled");
    expect(data.explorer_url).toBe(`https://stellar.expert/explorer/testnet/tx/${"b".repeat(64)}`);
    // T84: the link is the merchant's delivery, not the paid route — which
    // answers 402 and is what this assertion used to (wrongly) pin.
    expect(data.delivery).toMatchObject({
      delivery_id: "01M2E2WZBRT9TVVWNRFX3D6Y2A",
      artifact_url: "https://signaldesk.example/deliveries/01M2E2WZBRT9TVVWNRFX3D6Y2A",
      receipt_hash: "c".repeat(64),
    });
  });

  it("answers 201 for a refusal too — a Mandate saying no is this system working", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: purchaseBody(tenant.id),
        idempotencyKeyHeader: "pur-2",
        executePurchase: refusingPurchase,
      }),
    );
    expect(result.status).toBe(201);
    const data = (result.body as { data: { outcome: string; code: string; reason: string; total: string | null } }).data;
    expect(data.outcome).toBe("refused");
    expect(data.code).toBe("MandateProductNotAllowed");
    expect(data.reason).toContain("no permite este producto");
    expect(data.total).toBeNull();
  });

  it("records the refusal, so a rejected attempt is readable afterwards", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const created = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: purchaseBody(tenant.id),
        idempotencyKeyHeader: "pur-3",
        executePurchase: refusingPurchase,
      }),
    );
    const id = (created.body as { data: { id: string } }).data.id;
    const read = await routePartnerRequest(baseRequest({ pathname: `/v1/purchases/${id}` }));
    expect(read.status).toBe(200);
    expect((read.body as { data: { code: string } }).data.code).toBe("MandateProductNotAllowed");
  });

  it("replays the stored response for a repeated Idempotency-Key, without buying twice", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    let calls = 0;
    const counting: ExecutePurchase = async (request) => {
      calls += 1;
      return settlingPurchase(request);
    };
    const body = purchaseBody(tenant.id);
    const first = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases", body, idempotencyKeyHeader: "pur-4", executePurchase: counting }),
    );
    const second = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases", body, idempotencyKeyHeader: "pur-4", executePurchase: counting }),
    );
    expect(calls).toBe(1);
    expect(second.status).toBe(first.status);
    expect((second.body as { data: { id: string } }).data.id).toBe((first.body as { data: { id: string } }).data.id);
  });

  it("409s the same key with a different body, rather than answering for the wrong purchase", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases", body: purchaseBody(tenant.id), idempotencyKeyHeader: "pur-5" }),
    );
    const second = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: purchaseBody(tenant.id, { quantity: 9 }),
        idempotencyKeyHeader: "pur-5",
      }),
    );
    expect(second.status).toBe(409);
  });

  it("refuses a key without payments:authorize before the purchase port is ever called", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    let called = false;
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        authorizationHeader: `Bearer ${SECRET_B}`,
        body: purchaseBody(tenant.id),
        idempotencyKeyHeader: "pur-6",
        executePurchase: async (request) => {
          called = true;
          return settlingPurchase(request);
        },
      }),
    );
    expect(result.status).toBe(403);
    expect(called).toBe(false);
  });

  it("still requires an Idempotency-Key — a purchase is never safe to replay blindly", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases", body: purchaseBody(tenant.id) }),
    );
    expect(result.status).toBe(400);
    expect((result.body as { code: string }).code).toBe("IdempotencyKeyRequired");
  });

  it("404s another partner's tenant, and never reaches the purchase port", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    let called = false;
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: purchaseBody(tenant.id),
        idempotencyKeyHeader: "pur-7",
        executePurchase: async (request) => {
          called = true;
          return settlingPurchase(request);
        },
      }),
    );
    expect(result.status).toBe(404);
    expect(called).toBe(false);
  });

  it("400s a body carrying a field this route does not know", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: purchaseBody(tenant.id, { pay_to: "GAK6E5E7L63ZYFZZZFXDTYVG6MVAKILSHI5FITGH5U4ORACEZQ4GFP2K" }),
        idempotencyKeyHeader: "pur-8",
      }),
    );
    expect(result.status).toBe(400);
  });

  it("passes route params through to the purchase port, verbatim", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    let seen: unknown;
    await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: purchaseBody(tenant.id, { route_params: { pair: "XLM/USDC", amount: 100 } }),
        idempotencyKeyHeader: "pur-9",
        executePurchase: async (request) => {
          seen = request.routeParams;
          return settlingPurchase(request);
        },
      }),
    );
    expect(seen).toEqual({ pair: "XLM/USDC", amount: 100 });
  });

  /**
   * T90: `mandate_id` chooses which of the tenant's Mandates a purchase goes
   * through. The route's whole job with it is to make sure it is this tenant's,
   * and to say nothing else about it when it is not.
   */
  describe("naming the Mandate to go through (T90)", () => {
    function post(body: unknown, key: string, executePurchase: ExecutePurchase = settlingPurchase) {
      return routePartnerRequest(
        baseRequest({ method: "POST", pathname: "/v1/purchases", body, idempotencyKeyHeader: key, executePurchase }),
      );
    }

    function spy() {
      const calls: Parameters<ExecutePurchase>[0][] = [];
      const port: ExecutePurchase = async (request) => {
        calls.push(request);
        return settlingPurchase(request);
      };
      return { calls, port };
    }

    it("passes one of this tenant's own Mandates to the purchase port, and records it on the purchase", async () => {
      const tenant = directory.seedTenant({ partnerId: PARTNER_A });
      const mandate = directory.seedMandate(tenant.id);
      const { calls, port } = spy();

      const result = await post(purchaseBody(tenant.id, { mandate_id: mandate.id }), "pur-t90-1", port);

      expect(result.status).toBe(201);
      expect(calls.map((call) => call.mandateId)).toEqual([mandate.id]);
      expect((result.body as { data: { mandate_id: string } }).data.mandate_id).toBe(mandate.id);
    });

    it("records the Mandate a refusal went through, too", async () => {
      const tenant = directory.seedTenant({ partnerId: PARTNER_A });
      const mandate = directory.seedMandate(tenant.id);

      const result = await post(purchaseBody(tenant.id, { mandate_id: mandate.id }), "pur-t90-2", refusingPurchase);

      expect((result.body as { data: { outcome: string; mandate_id: string } }).data).toMatchObject({
        outcome: "refused",
        mandate_id: mandate.id,
      });
    });

    it("leaves the choice to the platform when no Mandate is named, as before T90", async () => {
      const tenant = directory.seedTenant({ partnerId: PARTNER_A });
      const { calls, port } = spy();

      await post(purchaseBody(tenant.id), "pur-t90-3", port);

      expect(calls).toHaveLength(1);
      expect("mandateId" in calls[0]!).toBe(false);
    });

    it("404s another partner's Mandate with the same body as one that does not exist, and never reaches the port", async () => {
      const tenant = directory.seedTenant({ partnerId: PARTNER_A });
      const foreignTenant = directory.seedTenant({ partnerId: PARTNER_B });
      const foreign = directory.seedMandate(foreignTenant.id);
      const missing = newId("mandate");
      const { calls, port } = spy();

      const toForeign = await post(purchaseBody(tenant.id, { mandate_id: foreign.id }), "pur-t90-4", port);
      const toMissing = await post(purchaseBody(tenant.id, { mandate_id: missing }), "pur-t90-5", port);

      expect(toForeign.status).toBe(404);
      expect(toMissing.status).toBe(404);
      expect(toForeign.body).toMatchObject({ code: "MandateNotFound", details: { mandateId: foreign.id } });
      // Identical apart from the id the caller sent: nothing says the foreign one exists.
      expect(JSON.stringify(toForeign.body).replace(foreign.id, "ID")).toBe(JSON.stringify(toMissing.body).replace(missing, "ID"));
      expect(calls).toHaveLength(0);
    });

    it("404s a Mandate of another tenant of the same partner, since it is not consent for this one", async () => {
      const tenant = directory.seedTenant({ partnerId: PARTNER_A });
      const sibling = directory.seedTenant({ partnerId: PARTNER_A });
      const siblings = directory.seedMandate(sibling.id);
      const { calls, port } = spy();

      const result = await post(purchaseBody(tenant.id, { mandate_id: siblings.id }), "pur-t90-6", port);

      expect(result.status).toBe(404);
      expect((result.body as { code: string }).code).toBe("MandateNotFound");
      expect(calls).toHaveLength(0);
    });

    it("still answers TenantNotFound for another partner's tenant, before looking at the Mandate at all", async () => {
      const foreignTenant = directory.seedTenant({ partnerId: PARTNER_B });
      const foreign = directory.seedMandate(foreignTenant.id);

      const result = await post(purchaseBody(foreignTenant.id, { mandate_id: foreign.id }), "pur-t90-7");

      expect(result.status).toBe(404);
      expect((result.body as { code: string }).code).toBe("TenantNotFound");
    });

    it("400s a mandate_id that is null or not a Mandate id, without reaching the port", async () => {
      const tenant = directory.seedTenant({ partnerId: PARTNER_A });
      const { calls, port } = spy();

      const asNull = await post(purchaseBody(tenant.id, { mandate_id: null }), "pur-t90-8", port);
      const asTenant = await post(purchaseBody(tenant.id, { mandate_id: tenant.id }), "pur-t90-9", port);

      expect(asNull.status).toBe(400);
      expect(asTenant.status).toBe(400);
      expect(calls).toHaveLength(0);
    });

    it("409s the same Idempotency-Key sent again with another Mandate, instead of buying through the second", async () => {
      const tenant = directory.seedTenant({ partnerId: PARTNER_A });
      const first = directory.seedMandate(tenant.id);
      const second = directory.seedMandate(tenant.id);
      const { calls, port } = spy();

      await post(purchaseBody(tenant.id, { mandate_id: first.id }), "pur-t90-10", port);
      const again = await post(purchaseBody(tenant.id, { mandate_id: second.id }), "pur-t90-10", port);

      expect(again.status).toBe(409);
      expect(calls.map((call) => call.mandateId)).toEqual([first.id]);
    });
  });
});

describe("routePartnerRequest — GET /v1/purchases/{id}", () => {
  it("404s a purchase belonging to another partner, never 403", async () => {
    const tenantB = directory.seedTenant({ partnerId: PARTNER_B });
    const record = await directory.createPurchase({
      tenantId: tenantB.id,
      agentId: null,
      mandateId: null,
      partnerId: PARTNER_B,
      outcome: "refused",
      code: "VenueNotRegistered",
      reason: "no",
      venue: "x:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F",
      productId: "p",
      quantity: 1,
      intentId: null,
      total: null,
      asset: null,
      payTo: null,
      transactionHash: null,
      delivery: null,
    });
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/purchases/${record.id}` }));
    expect(result.status).toBe(404);
    expect((result.body as { code: string }).code).toBe("PurchaseNotFound");
  });

  it("404s an id that does not exist", async () => {
    const result = await routePartnerRequest(baseRequest({ pathname: "/v1/purchases/pur_01JB0000000000000000000003" }));
    expect(result.status).toBe(404);
  });
});

describe("routePartnerRequest — GET /v1/tenants/{id}/activity", () => {
  it("returns the tenant's activity behind vault:read", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/tenants/${tenant.id}/activity` }));
    expect(result.status).toBe(200);
    expect((result.body as { data: { tenant_id: string } }).data.tenant_id).toBe(tenant.id);
  });

  it("refuses a key without vault:read", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    const result = await routePartnerRequest(
      baseRequest({ pathname: `/v1/tenants/${tenant.id}/activity`, authorizationHeader: `Bearer ${SECRET_B}` }),
    );
    expect(result.status).toBe(403);
  });

  it("404s another partner's tenant, and never reads a figure about it", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    let called = false;
    const result = await routePartnerRequest(
      baseRequest({
        pathname: `/v1/tenants/${tenant.id}/activity`,
        readActivity: async (id: string) => {
          called = true;
          return { tenant_id: id, mandate: null, per_day: null, rail: null, purchases: [], refusals: [] };
        },
      }),
    );
    expect(result.status).toBe(404);
    expect(called).toBe(false);
  });

  it("rejects every write method on it — this route only ever reads", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const result = await routePartnerRequest(
        baseRequest({ method, pathname: `/v1/tenants/${tenant.id}/activity`, body: {} }),
      );
      expect(result.status).toBe(404);
    }
  });

  it("does not shadow GET /v1/tenants/{id}, which still returns the tenant", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(baseRequest({ pathname: `/v1/tenants/${tenant.id}` }));
    expect(result.status).toBe(200);
  });
});

describe("routePartnerRequest — never throws", () => {
  it("turns even an unexpected directory failure into a response, not a rejection", async () => {
    const explodingDirectory: PartnerRoutesDirectory = {
      ...directory,
      findTenant: async () => {
        throw new Error("connection reset (simulated)");
      },
    };
    const result = await routePartnerRequest(
      baseRequest({ pathname: `/v1/tenants/${newTenantId(PARTNER_A)}`, directory: explodingDirectory }),
    );
    expect(result.status).toBe(500);
  });
});

/**
 * T93. The route that answers "would this be allowed?" — and, above all, the
 * things it must not be able to do.
 */
describe("POST /v1/purchases/preview", () => {
  const VENUE = "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F";

  function previewBody(tenantId: string, overrides: Record<string, unknown> = {}) {
    return { tenant_id: tenantId, venue: VENUE, product_id: "signaldesk:market-brief-xlm-usdc", quantity: 1, ...overrides };
  }

  const refusingPreview: PreviewPurchase = async (request) => ({
    kind: "preview",
    wouldSettle: false,
    agentId: "agt_00000000000000000000000001",
    mandateId: request.mandateId ?? "mdt_00000000000000000000000001",
    code: "MandateDailyLimitExceeded",
    reason: "hoy ya se gastó el límite diario de este permiso",
    total: "0.3500000",
    asset: "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    spentToday: "1.0000000",
    perDayLimit: "1.0000000",
  });

  it("answers 200 with the verdict, and creates nothing", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const before = directory.purchaseCount();

    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases/preview", body: previewBody(tenant.id) }),
    );

    expect(result.status).toBe(200);
    const data = (result.body as { data: Record<string, unknown> }).data;
    expect(data.would_settle).toBe(true);
    expect(data.total).toBe("0.3500000");
    expect(data.spent_today).toBe("0.3500000");
    expect(data.per_day_limit).toBe("1.0000000");
    // A preview is a question. Recording it would make "what did this agent
    // actually try to buy?" unanswerable.
    expect(directory.purchaseCount()).toBe(before);
  });

  it("says reconciled: false, because no merchant invoice was ever fetched", async () => {
    // The one promise a preview cannot make (`M-14`): price, asset and payee
    // are still compared against the signed Mandate by the real purchase, and
    // it can refuse there after this said yes.
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases/preview", body: previewBody(tenant.id) }),
    );
    expect((result.body as { data: { reconciled: boolean } }).data.reconciled).toBe(false);
  });

  it("answers 200 for a refusal too, with the typed code of the layer that would say no", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases/preview",
        body: previewBody(tenant.id),
        previewPurchase: refusingPreview,
      }),
    );
    expect(result.status).toBe(200);
    const data = (result.body as { data: { would_settle: boolean; code: string; reason: string } }).data;
    expect(data.would_settle).toBe(false);
    expect(data.code).toBe("MandateDailyLimitExceeded");
    expect(data.reason).toContain("límite diario");
  });

  it("never reaches the paying port — a preview cannot become a purchase", async () => {
    // The reason this is a route of its own rather than a flag: whatever the
    // body says, there is no code path from here to a payment.
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    let paid = 0;
    await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases/preview",
        body: previewBody(tenant.id),
        executePurchase: (async () => {
          paid += 1;
          throw new Error("the preview route must never execute a purchase");
        }) as ExecutePurchase,
      }),
    );
    expect(paid).toBe(0);
  });

  it("needs payments:preview, and payments:authorize alone is not enough", async () => {
    // Damage separation, the other way round from the usual: a key that may
    // spend is not thereby a key that may ask. The list is flat on purpose.
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    directory.setScopes(SECRET_A, ["tenants:read", "payments:authorize"]);
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases/preview", body: previewBody(tenant.id) }),
    );
    expect(result.status).toBe(403);
    expect((result.body as { code: string }).code).toBe("ScopeNotGranted");
  });

  it("needs no Idempotency-Key — nothing is created, so nothing could be duplicated", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases/preview", body: previewBody(tenant.id), idempotencyKeyHeader: undefined }),
    );
    expect(result.status).toBe(200);
  });

  it("answers 404 for another partner's tenant, saying nothing about the body", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_B });
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases/preview", body: previewBody(tenant.id) }),
    );
    expect(result.status).toBe(404);
    expect((result.body as { code: string }).code).toBe("TenantNotFound");
  });

  it("answers 404 for a mandate_id that is not this tenant's, exactly as the paying route does", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases/preview",
        body: previewBody(tenant.id, { mandate_id: "mdt_00000000000000000000000009" }),
      }),
    );
    expect(result.status).toBe(404);
    expect((result.body as { code: string }).code).toBe("MandateNotFound");
  });

  it("refuses a body with an unknown field rather than silently dropping it", async () => {
    // Notably `dry_run`: an integrator who believes they are constraining a
    // request with a field we ignore has to find out loudly.
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/purchases/preview", body: previewBody(tenant.id, { dry_run: true }) }),
    );
    expect(result.status).toBe(400);
  });
});

/** T94: where a partner says where to send events. */
describe("/v1/webhook_endpoints", () => {
  const endpointBody = { url: "https://partner.example/hooks/agentpey", events: ["payment.settled"] };

  it("registers an endpoint and returns the signing secret exactly once", async () => {
    const created = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/webhook_endpoints", body: endpointBody, idempotencyKeyHeader: "whe-1" }),
    );
    expect(created.status).toBe(201);
    const data = (created.body as { data: { id: string; url: string; secret: string | null } }).data;
    expect(data.url).toBe("https://partner.example/hooks/agentpey");
    expect(data.secret).toBe("whsec_test-secret");

    // Every later read: the secret is gone, like an API key's.
    const listed = await routePartnerRequest(baseRequest({ method: "GET", pathname: "/v1/webhook_endpoints" }));
    expect(listed.status).toBe(200);
    const rows = (listed.body as { data: Array<{ id: string; secret: string | null }> }).data;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.secret).toBeNull();
    expect(JSON.stringify(listed.body)).not.toContain("whsec_test-secret");
  });

  it("refuses a URL the policy will not send to, and registers nothing", async () => {
    // This route is the only one in `/v1` whose effect is to make this process
    // open a connection to an address the caller chose.
    for (const url of [
      "http://partner.example/hooks",
      "https://169.254.169.254/latest/meta-data/",
      "https://partner.example:5432/hooks",
      "https://user:pass@partner.example/hooks",
      "https://localhost/hooks",
    ]) {
      const before = directory.webhookEndpointCount();
      const result = await routePartnerRequest(
        baseRequest({
          method: "POST",
          pathname: "/v1/webhook_endpoints",
          body: { ...endpointBody, url },
          idempotencyKeyHeader: `whe-bad-${url}`,
        }),
      );
      expect((result.body as { code: string }).code, url).toBe("WebhookUrlNotAllowed");
      expect(directory.webhookEndpointCount(), url).toBe(before);
    }
  });

  it("refuses an event name nothing ever emits, rather than looking wired", async () => {
    // `mandate.expiring` is in the frozen list and has no code that fires it.
    // A partner building a renewal reminder on it would wait forever.
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/webhook_endpoints",
        body: { ...endpointBody, events: ["mandate.expiring"] },
        idempotencyKeyHeader: "whe-2",
      }),
    );
    expect(result.status).toBe(400);
  });

  it("refuses an endpoint subscribed to nothing", async () => {
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/webhook_endpoints",
        body: { ...endpointBody, events: [] },
        idempotencyKeyHeader: "whe-3",
      }),
    );
    expect(result.status).toBe(400);
  });

  it("needs webhooks:write to register, and reading is not enough", async () => {
    // The split exists because registering points this process's network
    // somewhere, and listing does not.
    directory.setScopes(SECRET_A, ["webhooks:read"]);
    const result = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/webhook_endpoints", body: endpointBody, idempotencyKeyHeader: "whe-4" }),
    );
    expect(result.status).toBe(403);
    expect((result.body as { code: string }).code).toBe("ScopeNotGranted");
  });

  it("needs webhooks:read to list", async () => {
    directory.setScopes(SECRET_A, ["webhooks:write"]);
    const result = await routePartnerRequest(baseRequest({ method: "GET", pathname: "/v1/webhook_endpoints" }));
    expect(result.status).toBe(403);
  });

  it("never lists another partner's endpoints", async () => {
    await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/webhook_endpoints", body: endpointBody, idempotencyKeyHeader: "whe-5" }),
    );
    const other = await routePartnerRequest(
      baseRequest({ method: "GET", pathname: "/v1/webhook_endpoints", authorizationHeader: `Bearer ${SECRET_B}` }),
    );
    expect(other.status).toBe(403); // partner B holds no webhook scopes at all
  });

  it("deletes one, and a second delete is a 404", async () => {
    const created = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/webhook_endpoints", body: endpointBody, idempotencyKeyHeader: "whe-6" }),
    );
    const id = (created.body as { data: { id: string } }).data.id;

    const deleted = await routePartnerRequest(
      baseRequest({ method: "DELETE", pathname: `/v1/webhook_endpoints/${id}` }),
    );
    expect(deleted.status).toBe(204);

    const again = await routePartnerRequest(
      baseRequest({ method: "DELETE", pathname: `/v1/webhook_endpoints/${id}` }),
    );
    expect(again.status).toBe(404);
    expect((again.body as { code: string }).code).toBe("WebhookEndpointNotFound");
  });

  it("answers 404, never 403, for an id that is not this partner's", async () => {
    const result = await routePartnerRequest(
      baseRequest({ method: "DELETE", pathname: "/v1/webhook_endpoints/whe_00000000000000000000000009" }),
    );
    expect(result.status).toBe(404);
  });

  it("replays a repeated registration instead of minting a second endpoint", async () => {
    const body = { ...endpointBody };
    const first = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/webhook_endpoints", body, idempotencyKeyHeader: "whe-7" }),
    );
    const second = await routePartnerRequest(
      baseRequest({ method: "POST", pathname: "/v1/webhook_endpoints", body, idempotencyKeyHeader: "whe-7" }),
    );
    // The replay is the same resource, minus the one-time secret (PAR-02: it is never kept in the idempotency table).
    const withoutSecret = (response: { body: unknown }): unknown => {
      const envelope = response.body as { data: Record<string, unknown> };
      return { ...envelope, data: { ...envelope.data, secret: null } };
    };
    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(withoutSecret(first));
    expect(directory.webhookEndpointCount()).toBe(1);
  });
});

/** T95. */
describe("rate limiting on /v1", () => {
  /** A limiter that records what it counted and answers a fixed count. */
  function recordingLimiter(answer: number) {
    const counted: Array<{ apiKeyId: string; tier: string }> = [];
    const limiter: RateLimiter = {
      count: async (input) => {
        counted.push({ apiKeyId: input.apiKeyId, tier: input.tier });
        return answer;
      },
      now: () => new Date("2026-09-20T12:00:30.000Z"),
    };
    return { limiter, counted };
  }

  it("answers 429 with Retry-After and the RateLimit headers, and buys nothing", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    let purchases = 0;
    const { limiter } = recordingLimiter(11);

    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: { tenant_id: tenant.id, venue: "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F", product_id: "x", quantity: 1 },
        idempotencyKeyHeader: "rl-1",
        rateLimiter: limiter,
        executePurchase: (async () => {
          purchases += 1;
          throw new Error("a rate-limited request must never reach the purchase");
        }) as ExecutePurchase,
      }),
    );

    expect(result.status).toBe(429);
    expect((result.body as { code: string }).code).toBe("RateLimited");
    expect(result.headers).toMatchObject({ "retry-after": "30", "ratelimit-limit": "10", "ratelimit-remaining": "0" });
    expect(purchases).toBe(0);
  });

  it("counts every authenticated route — there is no route that skips it", async () => {
    // Every handler authenticates through one helper that always passes the
    // limiter. This walks one representative request per route and checks
    // each was counted, so a handler that went back to calling
    // `authorizeRequest` directly would fail here.
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const { limiter, counted } = recordingLimiter(1);
    const requests: Array<Partial<Parameters<typeof routePartnerRequest>[0]>> = [
      { method: "POST", pathname: "/v1/tenants", body: { external_ref: "usr_rl" }, idempotencyKeyHeader: "rl-t" },
      { method: "GET", pathname: `/v1/tenants/${encodeURIComponent(tenant.id)}` },
      { method: "GET", pathname: "/v1/agents", searchParams: new URLSearchParams({ tenant_id: tenant.id }) },
      { method: "GET", pathname: "/v1/mandates", searchParams: new URLSearchParams({ tenant_id: tenant.id }) },
      { method: "GET", pathname: "/v1/mandates/mdt_00000000000000000000000009" },
      { method: "GET", pathname: "/v1/consent_sessions/cns_00000000000000000000000009" },
      { method: "GET", pathname: "/v1/purchases/pur_00000000000000000000000009" },
      { method: "GET", pathname: `/v1/tenants/${encodeURIComponent(tenant.id)}/activity` },
      { method: "GET", pathname: "/v1/webhook_endpoints" },
      { method: "DELETE", pathname: "/v1/webhook_endpoints/whe_00000000000000000000000009" },
      {
        method: "POST",
        pathname: "/v1/webhook_endpoints",
        body: { url: "https://partner.example/hooks", events: ["payment.settled"] },
        idempotencyKeyHeader: "rl-w",
      },
      {
        method: "POST",
        pathname: "/v1/consent_sessions",
        body: {
          tenant_id: tenant.id,
          grant: {
            actions: ["catalog:read"],
            venues: [],
            assets: [],
            limits: { perTx: "1", perDay: "1", currency: "USDC" },
            payTo: ["GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"],
          },
          valid_until: "2026-12-01T00:00:00.000Z",
        },
        idempotencyKeyHeader: "rl-c",
      },
      {
        method: "POST",
        pathname: "/v1/purchases",
        body: { tenant_id: tenant.id, venue: "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F", product_id: "x", quantity: 1 },
        idempotencyKeyHeader: "rl-p",
      },
      {
        method: "POST",
        pathname: "/v1/purchases/preview",
        body: { tenant_id: tenant.id, venue: "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F", product_id: "x", quantity: 1 },
      },
    ];

    // All fourteen handlers in `partner-routes.ts`.
    expect(requests).toHaveLength(14);
    for (const request of requests) {
      const before = counted.length;
      await routePartnerRequest(baseRequest({ ...request, rateLimiter: limiter }));
      expect(counted.length, `${request.method} ${request.pathname}`).toBe(before + 1);
    }
  });

  it("puts a purchase in the costly tier and a read in the standard one", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const { limiter, counted } = recordingLimiter(1);

    await routePartnerRequest(
      baseRequest({ method: "GET", pathname: `/v1/tenants/${encodeURIComponent(tenant.id)}`, rateLimiter: limiter }),
    );
    await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: { tenant_id: tenant.id, venue: "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F", product_id: "x", quantity: 1 },
        idempotencyKeyHeader: "rl-2",
        rateLimiter: limiter,
      }),
    );

    expect(counted.map((entry) => entry.tier)).toEqual(["standard", "costly"]);
  });

  it("answers 503, not 500, when a costly route's counter is unavailable", async () => {
    // A temporary condition of ours: a partner's client should retry it, not
    // treat it as a bug in its own request.
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({
        method: "POST",
        pathname: "/v1/purchases",
        body: { tenant_id: tenant.id, venue: "signaldesk:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F", product_id: "x", quantity: 1 },
        idempotencyKeyHeader: "rl-3",
        rateLimiter: {
          count: async () => {
            throw new Error("postgres is down");
          },
        },
      }),
    );
    expect(result.status).toBe(503);
    expect((result.body as { code: string }).code).toBe("RateLimiterUnavailable");
  });

  it("sends no rate-limit headers on an ordinary response", async () => {
    const tenant = directory.seedTenant({ partnerId: PARTNER_A });
    const result = await routePartnerRequest(
      baseRequest({ method: "GET", pathname: `/v1/tenants/${encodeURIComponent(tenant.id)}` }),
    );
    expect(result.status).toBe(200);
    expect(result.headers).toBeUndefined();
  });
});
