/**
 * REVISION-29DIC: tests for the x402 checkout findings of docs/revision-29dic/vitrinee.md
 * (VIT-01, VIT-02, VIT-11, VIT-12, VIT-18, VIT-19). A test marked `it.fails` demonstrates a real
 * bug today: it asserts the CORRECT behaviour and flips (the suite goes red) the day the bug is fixed.
 */
import { MockStoreAdapter, type PlatformOrder, type Product, type StoreAdapter } from "@vitrinee/adapters";
import { VitrineeError } from "@vitrinee/core";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { describe, expect, it } from "vitest";

import { AnchorWorker } from "./anchoring.js";
import { createApp, type AppDeps, type VitrineeApp } from "./app.js";
import { fulfilPaidPurchase, purchaseQuote, type CheckoutDeps } from "./checkout.js";
import { OrderStore } from "./orders.js";
import { Reservations } from "./reservations.js";
import { SettlementLedger } from "./settlements.js";
import { FAKE_PAYER, FAKE_TX_HASH, fakeFacilitator, type FakeFacilitator } from "./test/fake-facilitator.js";
import { ADMIN_HEADERS, MERCHANT, fakePlatformProfiles, fakeRegistry, testConfig } from "./test/fixtures.js";
import { listen } from "./test/listen.js";

const JSON_HEADERS = { "content-type": "application/json" };

const post = (url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(url, { method: "POST", headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });

async function payFor(challenge: Response): Promise<Record<string, string>> {
  const header = challenge.headers.get("payment-required");
  if (header === null) throw new TypeError(`no PAYMENT-REQUIRED header (status ${challenge.status})`);
  const required = decodePaymentRequiredHeader(header);
  return {
    "payment-signature": encodePaymentSignatureHeader({
      x402Version: required.x402Version,
      resource: required.resource,
      accepted: required.accepts[0]!,
      payload: { transaction: Buffer.from(`fake-tx-${Date.now()}-${Math.random()}`).toString("base64") },
    }),
  };
}

async function buy(url: string, path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> {
  const challenge = await post(`${url}${path}`, body, headers);
  return post(`${url}${path}`, body, { ...headers, ...(await payFor(challenge)) });
}

async function start(overrides: Partial<AppDeps> = {}) {
  const registry = fakeRegistry();
  const deps: AppDeps = {
    config: testConfig(),
    adapter: new MockStoreAdapter(),
    facilitator: fakeFacilitator(),
    orders: new OrderStore(),
    anchorer: registry.anchorer,
    registry: registry.registry,
    anchorRetryDelaysMs: [5, 5],
    platformProfiles: fakePlatformProfiles(),
    ...overrides,
  };
  const app = createApp(deps) as VitrineeApp;
  const server = await listen(app);
  return { ...server, app, deps };
}

type Json = Record<string, any>;

/** An adapter around the mock whose `createOrder` can be told to fail, and that counts every platform order. */
function flakyAdapter(createOrder?: (inner: MockStoreAdapter, input: Parameters<StoreAdapter["createOrder"]>[0]) => Promise<PlatformOrder>) {
  const mock = new MockStoreAdapter();
  const state = { works: false, created: 0, references: [] as string[] };
  const adapter: StoreAdapter = {
    name: "flaky",
    listProducts: () => mock.listProducts(),
    getProduct: (id) => mock.getProduct(id),
    getOrder: () => Promise.resolve(null),
    createOrder: async (input) => {
      if (createOrder !== undefined) return createOrder(mock, input);
      if (!state.works) throw new VitrineeError("AdapterError", "platform returned 503");
      state.created += 1;
      state.references.push(input.reference);
      return mock.createOrder(input);
    },
  };
  return { adapter, state, mock };
}

describe("VIT-01: x402 pays before the handler, and a payment that cannot become an order leaves no trace", () => {
  it("never leaves a settled payment without an order or a recoverable record when the price drifted between the two reads (REVISION-29DIC VIT-01)", async () => {
    // The paid request reads the product twice: `preflightCheckout` (the quote the order is built from) and the x402
    // price (what the facilitator is asked to settle). A price change between the two settles one amount and quotes another.
    const mock = new MockStoreAdapter();
    let armed = false;
    let readsSinceArmed = 0;
    const adapter: StoreAdapter = {
      name: "drifting",
      listProducts: () => mock.listProducts(),
      getProduct: async (id): Promise<Product | null> => {
        const product = await mock.getProduct(id);
        if (product === null || !armed) return product;
        readsSinceArmed += 1;
        // The first read of the paid request (the preflight) sees an older, cheaper price.
        return readsSinceArmed === 1 ? { ...product, priceLocal: String(Number(product.priceLocal) - 1000) } : product;
      },
      getOrder: () => Promise.resolve(null),
      createOrder: (input) => mock.createOrder(input),
    };
    const facilitator = fakeFacilitator();
    const env = await start({ adapter, facilitator });
    try {
      const challenge = await post(`${env.url}/checkout/gorro-andes`, {});
      const headers = await payFor(challenge);
      armed = true;
      const paid = await post(`${env.url}/checkout/gorro-andes`, {}, headers);
      const moved = facilitator.settleCalls.length > 0;
      // Precondition: the money really moved, otherwise the scenario is not the one the finding describes.
      expect(moved).toBe(true);
      // Correct behaviour: money moved, so the sale is recorded (or at least answered success), never lost with a 5xx.
      expect(paid.status < 400 || env.deps.orders!.findBySettlementTx(FAKE_TX_HASH) !== undefined).toBe(true);
      expect(env.deps.orders!.findBySettlementTx(FAKE_TX_HASH)).toBeDefined();
    } finally {
      await env.close();
    }
  });

  it("keeps the order in memory and replays it on retry when only the database write failed (guard for the part of VIT-01 that is handled)", async () => {
    let fail = true;
    const env = await start({
      orders: new OrderStore({
        load: () => Promise.resolve([]),
        save: () => (fail ? ((fail = false), Promise.reject(new VitrineeError("StorageError", "db down"))) : Promise.resolve()),
      }),
    });
    try {
      expect((await buy(env.url, "/checkout/gorro-andes")).status).toBe(503);
      expect(env.deps.orders!.list()).toHaveLength(1);
      const retry = await buy(env.url, "/checkout/gorro-andes");
      expect(retry.status).toBe(200);
      expect(retry.headers.get("idempotent-replayed")).toBe("true");
    } finally {
      await env.close();
    }
  });
});

describe("VIT-02: order listing and re-fulfilment are public, and the platform order is not idempotent", () => {
  it("does not hand the list of every order to an anonymous caller (REVISION-29DIC VIT-02)", async () => {
    const env = await start();
    try {
      expect((await buy(env.url, "/checkout/gorro-andes")).status).toBe(200);
      const anonymous = await fetch(`${env.url}/orders`);
      expect([401, 403]).toContain(anonymous.status);
    } finally {
      await env.close();
    }
  });

  it("does not let an anonymous caller trigger POST /orders/:id/fulfil (REVISION-29DIC VIT-02)", async () => {
    const store = flakyAdapter();
    const env = await start({ adapter: store.adapter });
    try {
      const paid = (await (await buy(env.url, "/checkout/gorro-andes")).json()) as Json;
      expect(paid["status"]).toBe("paid_unfulfilled");
      store.state.works = true;
      const anonymous = await fetch(`${env.url}/orders/${paid["orderId"]}/fulfil`, { method: "POST" });
      expect([401, 403]).toContain(anonymous.status);
      expect(store.state.created).toBe(0);
    } finally {
      await env.close();
    }
  });

  it("retrying a fulfilment whose first attempt reached the platform but timed out leaves ONE platform order (REVISION-29DIC VIT-02)", async () => {
    // Like Shopify's and Jumpseller's `createOrder` now: it looks the reference up first, so a retry returns the order.
    const platformOrders: Array<{ reference: string; order: PlatformOrder }> = [];
    let firstAttempt = true;
    const { adapter } = flakyAdapter(async (inner, input) => {
      const existing = platformOrders.find((p) => p.reference === input.reference);
      if (existing !== undefined) return existing.order;
      const order = await inner.createOrder(input);
      platformOrders.push({ reference: input.reference, order });
      if (firstAttempt) {
        firstAttempt = false;
        throw new VitrineeError("AdapterError", "request timed out after 20s");
      }
      return order;
    });
    const env = await start({ adapter });
    try {
      const paid = (await (await buy(env.url, "/checkout/gorro-andes")).json()) as Json;
      expect(paid["status"]).toBe("paid_unfulfilled");
      const retried = await fetch(`${env.url}/orders/${paid["orderId"]}/fulfil`, { method: "POST", headers: ADMIN_HEADERS });
      expect(retried.status).toBe(200);
      // The merchant must end up with exactly one platform order for this payment.
      expect(platformOrders).toHaveLength(1);
    } finally {
      await env.close();
    }
  });

  it("refuses to fulfil an order twice at once and never creates two platform orders from one retry (guard)", async () => {
    const store = flakyAdapter();
    const env = await start({ adapter: store.adapter });
    try {
      const paid = (await (await buy(env.url, "/checkout/gorro-andes")).json()) as Json;
      store.state.works = true;
      const call = () => fetch(`${env.url}/orders/${paid["orderId"]}/fulfil`, { method: "POST", headers: ADMIN_HEADERS });
      const [a, b] = await Promise.all([call(), call()]);
      expect([a.status, b.status].sort()).toEqual([200, 400]);
      expect(store.state.created).toBe(1);
    } finally {
      await env.close();
    }
  });
});

describe("VIT-11: price and stock are read again when the order is created", () => {
  it("the platform order carries what the buyer was charged, even when the product price changed after payment (REVISION-29DIC VIT-11)", async () => {
    const mock = new MockStoreAdapter();
    let repriced = false;
    let platformTotal: string | undefined;
    const adapter: StoreAdapter = {
      name: "repriced",
      listProducts: () => mock.listProducts(),
      getProduct: (id) => mock.getProduct(id),
      getOrder: () => Promise.resolve(null),
      // What the real adapters do: the order is priced from the platform's current catalogue, not from the charge.
      createOrder: async (input) => {
        repriced = true;
        const order = await mock.createOrder(input);
        const product = (await mock.getProduct(input.lines[0]!.productId))!;
        // The platform's price moved by now; the order carries the charged price the gateway sends (VIT-11).
        const current = input.lines[0]!.unitPriceLocal ?? String(Number(product.priceLocal) + 5000);
        platformTotal = String(Number(current) * input.lines[0]!.quantity);
        return { ...order, totalLocal: platformTotal };
      },
    };
    const env = await start({ adapter });
    try {
      const paid = (await (await buy(env.url, "/checkout/gorro-andes")).json()) as Json;
      expect(repriced).toBe(true);
      // Correct: the order the merchant sees is for the amount charged, or the gateway notices the difference.
      expect(platformTotal).toBe(paid["totalLocal"]);
    } finally {
      await env.close();
    }
  });
});

describe("VIT-12: the x402 checkout ignores policies.shippingCountries", () => {
  it("answers 400 before the 402 for a country the store does not ship to (REVISION-29DIC VIT-12)", async () => {
    const facilitator = fakeFacilitator();
    const env = await start({ config: testConfig({ SHIPPING_COUNTRIES: "CL" }), facilitator });
    try {
      const refused = await post(`${env.url}/checkout/gorro-andes`, { buyer: { shipping: { city: "Tokyo", country: "JP" } } });
      expect(refused.status).toBe(400);
      expect(facilitator.settleCalls).toHaveLength(0);
    } finally {
      await env.close();
    }
  });

  it("asks for payment for a country the store does ship to (guard)", async () => {
    const env = await start({ config: testConfig({ SHIPPING_COUNTRIES: "CL" }) });
    try {
      const ok = await post(`${env.url}/checkout/gorro-andes`, { buyer: { shipping: { city: "Ñuñoa", country: "CL" } } });
      expect(ok.status).toBe(402);
    } finally {
      await env.close();
    }
  });
});

describe("VIT-18: Idempotency-Key and internal locks share one Set", () => {
  it("a client Idempotency-Key that looks like an internal lock does not block POST /orders/:id/fulfil (REVISION-29DIC VIT-18)", async () => {
    const store = flakyAdapter();
    const base = fakeFacilitator();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let settling: () => void = () => {};
    const settlingStarted = new Promise<void>((resolve) => {
      settling = resolve;
    });
    let held = false;
    const facilitator: FakeFacilitator = {
      ...base,
      async settle(payload, requirements) {
        // Only the second purchase waits.
        if (held) {
          settling();
          await gate;
        }
        return base.settle(payload, requirements);
      },
    };
    const env = await start({ adapter: store.adapter, facilitator });
    try {
      const first = (await (await buy(env.url, "/checkout/gorro-andes")).json()) as Json;
      expect(first["status"]).toBe("paid_unfulfilled");
      store.state.works = true;

      held = true;
      const challenge = await post(`${env.url}/checkout/botella-patagonia-500`, {});
      const headers = await payFor(challenge);
      // The attacker names its key after the lock `fulfilOrder` takes for the victim's order.
      const paying = post(`${env.url}/checkout/botella-patagonia-500`, {}, { ...headers, "idempotency-key": `fulfil:${first["orderId"]}` });
      await settlingStarted;

      const fulfil = await fetch(`${env.url}/orders/${first["orderId"]}/fulfil`, { method: "POST", headers: ADMIN_HEADERS });
      release();
      await paying;
      expect(fulfil.status).toBe(200);
    } finally {
      release();
      await env.close();
    }
  });
});

describe("VIT-19: replaying a settlement rewrites the order with a copy taken earlier", () => {
  function depsFor(orders: OrderStore, adapter: StoreAdapter) {
    const registry = fakeRegistry();
    const deps: CheckoutDeps = {
      config: testConfig(),
      adapter,
      orders,
      ledger: new SettlementLedger(),
      anchors: new AnchorWorker({ anchorer: registry.anchorer, orders, retryDelaysMs: [1] }),
      reservations: new Reservations(),
      inFlight: new Set(),
      now: () => new Date("2026-12-29T12:00:00.000Z"),
      log: () => {},
    };
    return { deps, registry };
  }

  it("two simultaneous requests for one settlement produce one order, and the anchor survives (guard)", async () => {
    const mock = new MockStoreAdapter();
    const slow: StoreAdapter = {
      name: "slow",
      listProducts: () => mock.listProducts(),
      getProduct: (id) => mock.getProduct(id),
      getOrder: () => Promise.resolve(null),
      createOrder: async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return mock.createOrder(input);
      },
    };
    const orders = new OrderStore();
    const { deps } = depsFor(orders, slow);
    const product = (await mock.getProduct("gorro-andes"))!;
    const purchase = {
      quote: purchaseQuote([{ product, quantity: 1, unitAtomic: 10_000_000n, totalAtomic: 10_000_000n, totalLocal: product.priceLocal }]),
      body: { quantity: 1, buyer: {} },
      idempotencyKey: null,
      settlement: { txHash: "ab".repeat(32), network: "stellar:testnet", payer: FAKE_PAYER, payTo: MERCHANT, asset: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", amountAtomic: "10000000", settledAt: "2026-12-29T12:00:00.000Z" },
      payer: FAKE_PAYER,
    };
    const [a, b] = await Promise.all([fulfilPaidPurchase(deps, purchase), fulfilPaidPurchase(deps, purchase)]);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    await deps.anchors.idle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await deps.anchors.idle();
    expect(orders.list()).toHaveLength(1);
    expect(orders.list()[0]!.anchor?.status).toBe("anchored");
  });

  it("a replay that waited on another request leaves the order anchored even when its write lands late (VIT-19: not reproducible as data loss, the queue re-anchors)", async () => {
    // The replay holds the record A returned. Another actor (the anchor worker, a webhook) updates the order
    // before the replay's `put` lands; with a persistence that takes a moment, the stale copy wins.
    const mock = new MockStoreAdapter();
    const slow: StoreAdapter = {
      name: "slow",
      listProducts: () => mock.listProducts(),
      getProduct: (id) => mock.getProduct(id),
      getOrder: () => Promise.resolve(null),
      createOrder: async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return mock.createOrder(input);
      },
    };
    class SlowRewrite extends OrderStore {
      private puts = 0;
      override async put(order: Parameters<OrderStore["put"]>[0]): Promise<void> {
        this.puts += 1;
        // The second `put` of a record is the replay's: it reaches the store after other writers did.
        if (this.puts === 2) await new Promise((resolve) => setTimeout(resolve, 30));
        return super.put(order);
      }
    }
    const orders = new SlowRewrite();
    const { deps } = depsFor(orders, slow);
    const product = (await mock.getProduct("gorro-andes"))!;
    const purchase = {
      quote: purchaseQuote([{ product, quantity: 1, unitAtomic: 10_000_000n, totalAtomic: 10_000_000n, totalLocal: product.priceLocal }]),
      body: { quantity: 1, buyer: {} },
      idempotencyKey: null,
      settlement: { txHash: "cd".repeat(32), network: "stellar:testnet", payer: FAKE_PAYER, payTo: MERCHANT, asset: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", amountAtomic: "10000000", settledAt: "2026-12-29T12:00:00.000Z" },
      payer: FAKE_PAYER,
    };
    await Promise.all([fulfilPaidPurchase(deps, purchase), fulfilPaidPurchase(deps, purchase)]);
    await deps.anchors.idle();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await deps.anchors.idle();
    // The anchor worker marked the order anchored; the replay's stale `put` must not erase that.
    expect(orders.list()[0]!.anchor?.status).toBe("anchored");
  });
});

describe("VIT-06: one anonymous 402 reads the product once", () => {
  it("answers a 402 with a single read of the platform's product, and repeats within seconds cost none (REVISION-29DIC VIT-06)", async () => {
    const mock = new MockStoreAdapter();
    let reads = 0;
    const adapter: StoreAdapter = {
      name: "counting",
      listProducts: () => mock.listProducts(),
      getProduct: (id) => {
        reads += 1;
        return mock.getProduct(id);
      },
      getOrder: () => Promise.resolve(null),
      createOrder: (input) => mock.createOrder(input),
    };
    const env = await start({ adapter });
    try {
      expect((await post(`${env.url}/checkout/gorro-andes`, {})).status).toBe(402);
      expect(reads).toBe(1);
      for (let i = 0; i < 5; i += 1) await post(`${env.url}/checkout/gorro-andes`, {});
      expect(reads).toBe(1);
    } finally {
      await env.close();
    }
  });

  it("forgets a product once an order for it exists, so the next buyer sees the platform's stock", async () => {
    const env = await start();
    try {
      const before = (await (await fetch(`${env.url}/products/gorro-andes`)).json()) as Json;
      await buy(env.url, "/checkout/gorro-andes");
      const after = (await (await fetch(`${env.url}/products/gorro-andes`)).json()) as Json;
      expect(after["product"]["stock"] ?? after["product"]["inStock"]).not.toEqual(before["product"]["stock"] ?? before["product"]["inStock"]);
    } finally {
      await env.close();
    }
  });
});

describe("regression guards for correct invariants", () => {
  it("the public order response carries no buyer email, address or consent", async () => {
    const env = await start();
    try {
      const body = { buyer: { email: "secreto@example.com", shipping: { name: "Ana Rojas", address: "Calle Falsa 123", city: "Ñuñoa", country: "CL" } } };
      const paid = (await (await buy(env.url, "/checkout/gorro-andes", body)).json()) as Json;
      for (const url of [`${env.url}/orders/${paid["orderId"]}`, `${env.url}/orders`]) {
        const text = await (await fetch(url, { headers: ADMIN_HEADERS })).text();
        expect(text).not.toContain("secreto@example.com");
        expect(text).not.toContain("Calle Falsa");
        expect(text).not.toContain("Ana Rojas");
      }
    } finally {
      await env.close();
    }
  });

  it("one settlement never yields two platform orders, whichever door replays it", async () => {
    const store = flakyAdapter();
    store.state.works = true;
    const env = await start({ adapter: store.adapter });
    try {
      const challenge = await post(`${env.url}/checkout/gorro-andes`, {});
      const headers = await payFor(challenge);
      const [a, b] = await Promise.all([post(`${env.url}/checkout/gorro-andes`, {}, headers), post(`${env.url}/checkout/gorro-andes`, {}, headers)]);
      expect([a.status, b.status].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
      expect(store.state.created).toBeLessThanOrEqual(1);
    } finally {
      await env.close();
    }
  });
});
