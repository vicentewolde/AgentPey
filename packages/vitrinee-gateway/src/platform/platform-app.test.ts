import { request as httpRequest } from "node:http";

import { Keypair } from "@stellar/stellar-sdk";
import { MANIFEST_PATH, UCP_PROFILE_PATH } from "@vitrinee/core";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OrderPersistence, OrderRecord } from "../orders.js";
import { fakeFacilitator } from "../test/fake-facilitator.js";
import { ADMIN_HEADERS, REGISTRY_ID, TEST_ADMIN_TOKEN, fakeRegistry } from "../test/fixtures.js";
import { listen } from "../test/listen.js";
import { MemoryComercioStore, sealComercio, type Comercio } from "./comercios.js";
import { createPlatformApp } from "./platform-app.js";
import { createSecretBox, generateMasterKey } from "./secret-box.js";
import { StorefrontPool } from "./storefronts.js";

const PLATFORM = "vitrinee.test";
const ENV = { RECEIPT_REGISTRY_ID: REGISTRY_ID, FX_RATE_CLP_USD: "950", ORDERS_ADMIN_TOKEN: TEST_ADMIN_TOKEN };

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

/** `fetch` will not set `Host`; the platform routes on nothing else. */
function call(base: string, host: string, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const url = new URL(path, base);
  const payload = init.body === undefined ? undefined : JSON.stringify(init.body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: init.method ?? "GET",
        headers: { host: host, ...(payload === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw === "" ? null : JSON.parse(raw) }));
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function paymentFor(challenge: Reply): Record<string, string> {
  const header = challenge.headers["payment-required"];
  if (typeof header !== "string") throw new Error(`no PAYMENT-REQUIRED header (status ${challenge.status})`);
  const required = decodePaymentRequiredHeader(header);
  return {
    "payment-signature": encodePaymentSignatureHeader({
      x402Version: required.x402Version,
      resource: required.resource,
      accepted: required.accepts[0]!,
      payload: { transaction: Buffer.from(`fake-tx-${Math.random()}`).toString("base64") },
    }),
  };
}

/** Stands in for the `vitrinee.orders` table: rows by comercio id, surviving a pool rebuild. */
class Table {
  readonly rows = new Map<string, { comercioId: string; record: OrderRecord }>();
  for(comercio: Comercio): OrderPersistence {
    return {
      load: async () => [...this.rows.values()].filter((r) => r.comercioId === comercio.id).map((r) => structuredClone(r.record)),
      save: async (order) => {
        const existing = this.rows.get(order.orderId);
        if (existing !== undefined && existing.comercioId !== comercio.id) throw new Error("order of another comercio");
        this.rows.set(order.orderId, { comercioId: comercio.id, record: structuredClone(order) });
      },
    };
  }
}

describe("the multi-merchant platform (T103, C-142)", () => {
  const box = createSecretBox(generateMasterKey());
  const comercios = new MemoryComercioStore();
  const table = new Table();
  const now = new Date("2026-09-24T12:00:00.000Z");
  const a = { payTo: Keypair.random().publicKey(), signer: Keypair.random() };
  const b = { payTo: Keypair.random().publicKey(), signer: Keypair.random() };
  let comercioA: Comercio;

  function pool(): StorefrontPool {
    return new StorefrontPool({
      comercios,
      box,
      env: ENV,
      ordersFor: (c) => table.for(c),
      appDeps: () => {
        const registry = fakeRegistry();
        return { facilitator: fakeFacilitator(), anchorer: registry.anchorer, registry: registry.registry, anchorRetryDelaysMs: [5], now: () => now };
      },
    });
  }

  let base = "";
  let close: () => Promise<void> = async () => {};

  beforeAll(async () => {
    comercioA = sealComercio({ slug: "tienda-a", name: "Tienda A", payTo: a.payTo, signingSecret: a.signer.secret(), credentials: { kind: "mock" } }, box, now);
    await comercios.create(comercioA);
    await comercios.create(sealComercio({ slug: "tienda-b", name: "Tienda B", payTo: b.payTo, signingSecret: b.signer.secret(), credentials: { kind: "mock" } }, box, now));
    ({ url: base, close } = await listen(createPlatformApp({ platformHost: PLATFORM, pool: pool(), comercios, rootComercio: "tienda-a" })));
  });
  afterAll(() => close());

  it("serves each comercio's own manifest at its own subdomain", async () => {
    const ra = await call(base, "tienda-a.vitrinee.test", MANIFEST_PATH);
    const rb = await call(base, "tienda-b.vitrinee.test", MANIFEST_PATH);
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    expect(ra.body).toMatchObject({ merchant: { name: "Tienda A", stellarAccount: a.payTo, did: `did:stellar:testnet:${a.signer.publicKey()}` } });
    expect(rb.body).toMatchObject({ merchant: { name: "Tienda B", stellarAccount: b.payTo, did: `did:stellar:testnet:${b.signer.publicKey()}` } });
  });

  it("serves each comercio's own UCP profile at its own subdomain, paying to its own account (T121)", async () => {
    const ra = await call(base, "tienda-a.vitrinee.test", UCP_PROFILE_PATH);
    const rb = await call(base, "tienda-b.vitrinee.test", UCP_PROFILE_PATH);
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    const handlerOf = (body: unknown) => (body as { ucp: { payment_handlers: Record<string, Array<{ config: { pay_to: string } }>> } }).ucp.payment_handlers["com.agentpey.stellar_x402"]?.[0]?.config.pay_to;
    expect(handlerOf(ra.body)).toBe(a.payTo);
    expect(handlerOf(rb.body)).toBe(b.payTo);
    expect(JSON.stringify(rb.body)).toContain("http://tienda-b.vitrinee.test/ucp/v1");
    expect(JSON.stringify(rb.body)).not.toContain("tienda-a");
    // Like the manifest, the portal host answers as the transitional root comercio (tienda-a here).
    expect(handlerOf((await call(base, PLATFORM, UCP_PROFILE_PATH)).body)).toBe(a.payTo);
  });

  it("builds URLs from the host the request came to", async () => {
    const r = JSON.stringify((await call(base, "tienda-b.vitrinee.test", MANIFEST_PATH)).body);
    expect(r).toContain("http://tienda-b.vitrinee.test/checkout/{productId}");
    expect(r).not.toContain("tienda-a");
  });

  it("answers 404 for a slug with no comercio and for a host that is not the platform's", async () => {
    const unknown = await call(base, "nadie.vitrinee.test", MANIFEST_PATH);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ error: "ComercioNotFound" });
    expect((await call(base, "tienda-a.vitrinee.test.attacker.example", MANIFEST_PATH)).status).toBe(404);
    expect((await call(base, "x.tienda-a.vitrinee.test", MANIFEST_PATH)).status).toBe(404);
  });

  it("with a store host suffix, serves stores in the first level and publishes those URLs (the original form still works)", async () => {
    const first = await listen(createPlatformApp({ platformHost: PLATFORM, storeHostSuffix: "-tienda.vitrinee.test", pool: pool(), comercios, rootComercio: "tienda-a" }));
    try {
      const manifest = JSON.stringify((await call(first.url, "tienda-b-tienda.vitrinee.test", MANIFEST_PATH)).body);
      expect(manifest).toContain("http://tienda-b-tienda.vitrinee.test/checkout/{productId}");
      expect((await call(first.url, "tienda-b.vitrinee.test", MANIFEST_PATH)).status).toBe(200);
      expect((await call(first.url, "tienda-b-tienda.vitrinee.test.attacker.example", MANIFEST_PATH)).status).toBe(404);
      expect((await call(first.url, "nadie-tienda.vitrinee.test", MANIFEST_PATH)).status).toBe(404);
      const directory = await call(first.url, PLATFORM, "/api/comercios");
      expect((directory.body as { comercios: { url: string }[] }).comercios.map((c) => c.url)).toEqual(["http://tienda-a-tienda.vitrinee.test", "http://tienda-b-tienda.vitrinee.test"]);
    } finally {
      await first.close();
    }
  });

  it("publishes the directory of active comercios on the portal, with nothing private in it (C-141)", async () => {
    const r = await call(base, PLATFORM, "/api/comercios");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      platformHost: PLATFORM,
      comercios: [
        { slug: "tienda-a", name: "Tienda A", url: "http://tienda-a.vitrinee.test", payTo: a.payTo, signingDid: `did:stellar:testnet:${a.signer.publicKey()}` },
        { slug: "tienda-b", name: "Tienda B", url: "http://tienda-b.vitrinee.test", payTo: b.payTo, signingDid: `did:stellar:testnet:${b.signer.publicKey()}` },
      ],
    });
    expect(JSON.stringify(r.body)).not.toContain(a.signer.secret());
    expect(JSON.stringify(r.body)).not.toContain("v1:");
    // Only the portal publishes it: a store's host has no such route.
    expect((await call(base, "tienda-a.vitrinee.test", "/api/comercios")).status).toBe(404);
  });

  it("keeps the portal host for the platform, still serving the transitional root comercio", async () => {
    const health = await call(base, PLATFORM, "/health");
    expect(health.body).toMatchObject({ status: "ok", mode: "platform", rootComercio: "tienda-a" });
    const root = await call(base, PLATFORM, MANIFEST_PATH);
    expect(root.body).toMatchObject({ merchant: { stellarAccount: a.payTo } });
  });

  it("charges to the comercio's own payTo and keeps its orders apart from every other comercio's", async () => {
    const path = "/checkout/stickers-cordillera";
    const body = { quantity: 1, buyer: { stellarAccount: Keypair.random().publicKey(), shipping: { name: "Test", address: "Calle 1", city: "Santiago", region: "RM", country: "CL" } } };
    const challenge = await call(base, "tienda-a.vitrinee.test", path, { method: "POST", body });
    expect(challenge.status).toBe(402);
    expect(decodePaymentRequiredHeader(challenge.headers["payment-required"] as string).accepts[0]?.payTo).toBe(a.payTo);
    const paid = await call(base, "tienda-a.vitrinee.test", path, { method: "POST", body, headers: paymentFor(challenge) });
    expect(paid.status).toBe(200);
    const orderId = (paid.body as { orderId: string }).orderId;

    const ordersA = (await call(base, "tienda-a.vitrinee.test", "/orders", { headers: ADMIN_HEADERS })).body as { orders: { orderId: string }[] };
    const ordersB = (await call(base, "tienda-b.vitrinee.test", "/orders", { headers: ADMIN_HEADERS })).body as { orders: unknown[] };
    expect(ordersA.orders.map((o) => o.orderId)).toEqual([orderId]);
    expect(ordersB.orders).toEqual([]);
    expect((await call(base, "tienda-b.vitrinee.test", `/orders/${orderId}`)).status).toBe(404);
    expect(table.rows.get(orderId)?.comercioId).toBe(comercioA.id);
  });

  it("finds the same orders after a restart, because they live in storage, not in the process", async () => {
    const fresh = await listen(createPlatformApp({ platformHost: PLATFORM, pool: pool(), comercios, rootComercio: undefined }));
    try {
      const orders = (await call(fresh.url, "tienda-a.vitrinee.test", "/orders", { headers: ADMIN_HEADERS })).body as { orders: unknown[] };
      expect(orders.orders).toHaveLength(1);
      expect((await call(fresh.url, PLATFORM, MANIFEST_PATH)).status).toBe(404);
    } finally {
      await fresh.close();
    }
  });
});

describe("a storefront rebuilt after its comercio changes (T147)", () => {
  it("stops the old app's order webhooks and lets its delivery in flight finish before the new app loads the orders", async () => {
    const box = createSecretBox(generateMasterKey());
    const signer = Keypair.random();
    let current = sealComercio({ slug: "tienda-c", name: "Tienda C", payTo: Keypair.random().publicKey(), signingSecret: signer.secret(), credentials: { kind: "mock" } }, box, new Date("2026-10-05T10:00:00.000Z"));
    const comercios = { create: async () => {}, list: async () => [current], getBySlug: async (slug: string) => (slug === current.slug ? current : undefined) };
    const table = new Table();
    const pool = new StorefrontPool({ comercios, box, env: ENV, ordersFor: (c) => table.for(c), lookupTtlMs: 0, appDeps: () => ({ facilitator: fakeFacilitator(), ...fakeRegistry() }) });

    const first = await pool.get("tienda-c");
    const calls: string[] = [];
    const stop = first!.orderEvents.stop.bind(first!.orderEvents);
    const idle = first!.orderEvents.idle.bind(first!.orderEvents);
    first!.orderEvents.stop = () => {
      calls.push("stop");
      stop();
    };
    first!.orderEvents.idle = async () => {
      calls.push("idle");
      await idle();
    };
    current = { ...current, updatedAt: "2026-10-05T11:00:00.000Z" };
    const second = await pool.get("tienda-c");
    expect(second).not.toBe(first);
    expect(calls).toEqual(["stop", "idle"]);
    second!.orderEvents.stop();
    second!.anchors.stop();
    first!.anchors.stop();
  });

  it("builds ONE new app when two requests see the changed comercio at once (REVISION-29DIC VIT-20)", async () => {
    const box = createSecretBox(generateMasterKey());
    let current = sealComercio({ slug: "tienda-d", name: "Tienda D", payTo: Keypair.random().publicKey(), signingSecret: Keypair.random().secret(), credentials: { kind: "mock" } }, box, new Date("2026-10-05T10:00:00.000Z"));
    const comercios = { create: async () => {}, list: async () => [current], getBySlug: async (slug: string) => (slug === current.slug ? current : undefined) };
    const table = new Table();
    const pool = new StorefrontPool({ comercios, box, env: ENV, ordersFor: (c) => table.for(c), lookupTtlMs: 0, appDeps: () => ({ facilitator: fakeFacilitator(), ...fakeRegistry() }) });
    const first = await pool.get("tienda-d");
    current = { ...current, updatedAt: "2026-10-05T11:00:00.000Z" };
    const [a, b] = await Promise.all([pool.get("tienda-d"), pool.get("tienda-d")]);
    expect(a).toBe(b);
    expect(a).not.toBe(first);
    a!.orderEvents.stop();
    a!.anchors.stop();
    first!.anchors.stop();
  });
});


describe("a comercio with an escrow (T160)", () => {
  const ESCROW = "CBQFELK556ECU5KD2WVFYEXWNCDD7KEDYIFNFVUNR77LNOFQ7CVDO27A";
  const box = createSecretBox(generateMasterKey());
  const comercios = new MemoryComercioStore();
  const now = new Date("2026-10-14T12:00:00.000Z");
  const payTo = Keypair.random().publicKey();
  const signer = Keypair.random();

  it("opens only once its escrow checks out on chain, tries again after a failure, and charges into it", async () => {
    await comercios.create(sealComercio({ slug: "agentcommerce", name: "Agent Commerce", payTo, signingSecret: signer.secret(), credentials: { kind: "mock" } }, box, now));
    await comercios.create(sealComercio({ slug: "bazar", name: "Bazar", payTo: Keypair.random().publicKey(), signingSecret: Keypair.random().secret(), credentials: { kind: "mock" } }, box, now));
    let rpcUp = false;
    const checked: string[] = [];
    const pool = new StorefrontPool({
      comercios,
      box,
      env: { ...ENV, COMERCIO_ESCROWS: `agentcommerce=${ESCROW}` },
      ordersFor: () => new Table().for({ id: "x" } as Comercio),
      verifyEscrow: async (config) => {
        if (config.escrowId === undefined) return config;
        checked.push(config.escrowId);
        if (!rpcUp) throw new Error("rpc: 503");
        return {
          ...config,
          escrow: { contract: config.escrowId, payee: config.merchant.stellarAccount, arbiter: "GAEB2EG3CSMEHLCYKHPPOMBRVISQOTBRS7T4K2D2EMNOA2AMUSJ32VV6", releaseWindowSeconds: 600, responseWindowSeconds: 900, resolveWindowSeconds: 3600 },
        };
      },
      appDeps: () => {
        const registry = fakeRegistry();
        return { facilitator: fakeFacilitator(), anchorer: registry.anchorer, registry: registry.registry, now: () => now, platformProfiles: null };
      },
    });
    const { url, close } = await listen(createPlatformApp({ platformHost: PLATFORM, pool, comercios, rootComercio: undefined }));
    try {
      expect((await call(url, "agentcommerce.vitrinee.test", UCP_PROFILE_PATH)).status).toBe(500);
      // The store with no escrow is not held up by the other's.
      const bazar = await call(url, "bazar.vitrinee.test", UCP_PROFILE_PATH);
      expect(JSON.stringify(bazar.body)).not.toContain(ESCROW);
      rpcUp = true;
      const profile = await call(url, "agentcommerce.vitrinee.test", UCP_PROFILE_PATH);
      expect(profile.status).toBe(200);
      const handler = (profile.body as { ucp: { payment_handlers: Record<string, Array<{ version: string; config: { pay_to: string; escrow: { payee: string } } }>> } }).ucp.payment_handlers["com.agentpey.stellar_x402"]?.[0];
      expect(handler).toMatchObject({ version: "2026-10-15", config: { pay_to: ESCROW, escrow: { payee: payTo } } });
      expect(checked).toEqual([ESCROW, ESCROW]);
    } finally {
      await close();
    }
  });
});
