import { MockStoreAdapter } from "@vitrinee/adapters";
import { Keypair } from "@stellar/stellar-sdk";
import { STELLAR_X402_HANDLER, UCP_REST_PREFIX, signDownloadLink, verifyHttpMessageSignature, type EcPublicJwk } from "@vitrinee/core";
import { afterEach, describe, expect, it } from "vitest";

import { createApp, type VitrineeApp } from "../app.js";
import { OrderStore, type OrderPersistence, type OrderRecord } from "../orders.js";
import { fakeFacilitator, type FakeFacilitator } from "../test/fake-facilitator.js";
import { ESCROW_ID, escrowConfig, fakeEscrow, fakePlatformProfiles, fakeRegistry, testConfig } from "../test/fixtures.js";
import { listen } from "../test/listen.js";
import { ucpErrors } from "../test/ucp-schemas.js";
import type { PlatformProfileSummary } from "./platform-profile.js";
import { MemoryCheckoutSessions } from "./sessions.js";

const ORDER_SCHEMA = "https://ucp.dev/schemas/shopping/order.json";
const PLATFORM = "https://platform.example/ucp/profile.json";
const QUIET_PLATFORM = "https://quiet.example/ucp/profile.json";
const LONG_PLATFORM = `https://long.example/${"x".repeat(2_100)}.json`;
const WEBHOOK = "https://platform.example/webhooks/orders";
const DESTINATION = { first_name: "Ana", last_name: "Rojas", street_address: "Av. Providencia 1234", address_locality: "Santiago", address_region: "RM", address_country: "CL" };
const ready = { line_items: [{ item: { id: "gorro-andes" }, quantity: 1 }], buyer: { email: "ana@example.com" }, fulfillment: { methods: [{ type: "shipping", destinations: [DESTINATION] }] } };

type Requirements = { scheme: string; network: string; asset: string; amount: string; payTo: string; maxTimeoutSeconds: number };
type Body = Record<string, unknown> & { id: string; ucp: { payment_handlers: Record<string, Array<{ config: { payment_requirements?: Requirements } }>> }; order?: { id: string } };

const platformProfile = (version: "2026-04-08" | "2026-08-25", webhook?: string): PlatformProfileSummary => ({
  ucp: { version, capabilities: ["dev.ucp.shopping.checkout", "dev.ucp.shopping.order"] },
  keys: [],
  ...(webhook === undefined ? {} : { orderWebhookUrl: webhook }),
});

function uniqueFacilitator(): FakeFacilitator {
  const base = fakeFacilitator();
  let n = 0;
  return { ...base, async settle(payload, requirements) {
    const result = await base.settle(payload, requirements);
    n += 1;
    return { ...result, transaction: n.toString(16).padStart(64, "0") };
  } };
}

/** An order store whose records outlive the app, as Postgres does: a restart is a new app over the same rows. */
function memoryPersistence(): OrderPersistence & { rows: Map<string, OrderRecord> } {
  const rows = new Map<string, OrderRecord>();
  return { rows, load: async () => [...rows.values()].map((r) => structuredClone(r)), save: async (order) => void rows.set(order.orderId, structuredClone(order)) };
}

async function waitFor<T>(check: () => T | undefined | false, ms = 3_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const open: Array<{ app: VitrineeApp; close: () => Promise<void> }> = [];
afterEach(async () => {
  for (const { app, close } of open.splice(0)) {
    app.orderEvents.stop();
    app.anchors.stop();
    await close();
  }
});

/** A store whose `gorro-andes` is a digital product (T188), paid by a rail whose owner is `RAIL_OWNER`. */
const DIGITAL_RAIL = "CB4WVTJ4LVB6GUWSTJE4FQ2MH364Q2HW3FHXGSZF4KJ55SGEBIFGRQ6L";
const RAIL_OWNER = Keypair.random();
const DIGITAL_ENV = { DIGITAL_PRODUCTS: JSON.stringify({ "gorro-andes": { url: "https://cdn.shopify.com/s/files/gorro.pdf", name: "gorro.pdf", mediaType: "application/pdf" } }) };

async function store(options: { orders?: OrderStore; adapter?: MockStoreAdapter; retryDelaysMs?: number[]; stopped?: boolean; escrow?: ReturnType<typeof fakeEscrow>; digital?: boolean } = {}) {
  const profiles = fakePlatformProfiles({
    [PLATFORM]: platformProfile("2026-08-25", WEBHOOK),
    [QUIET_PLATFORM]: platformProfile("2026-08-25"),
    "https://legacy.example/profile.json": platformProfile("2026-04-08", "https://legacy.example/hooks"),
    [LONG_PLATFORM]: platformProfile("2026-08-25", "https://long.example/hooks"),
  });
  const registry = fakeRegistry();
  const adapter = options.adapter ?? new MockStoreAdapter();
  const orders = options.orders ?? new OrderStore();
  const app = createApp({
    platformProfiles: profiles,
    config: options.escrow === undefined ? testConfig(options.digital === true ? DIGITAL_ENV : {}) : escrowConfig(options.digital === true ? DIGITAL_ENV : {}),
    ...(options.digital === true
      ? {
          railKeysOf: async () => ({ owner: RAIL_OWNER.publicKey(), principal: Keypair.random().publicKey() }),
          digitalFetch: async () => new Response(Buffer.from("%PDF-1.7 gorro"), { headers: { "content-type": "application/pdf" } }),
        }
      : {}),
    ...(options.escrow === undefined ? {} : { holder: options.escrow.holder, escrows: options.escrow.escrows, escrowReleaseWriter: options.escrow.releaser }),
    adapter,
    facilitator: uniqueFacilitator(),
    anchorer: registry.anchorer,
    registry: registry.registry,
    orders,
    sessions: new MemoryCheckoutSessions(),
    anchorRetryDelaysMs: [1],
    webhookRetryDelaysMs: options.retryDelaysMs ?? [20, 40],
  });
  if (options.stopped === true) app.orderEvents.stop();
  const { url, close } = await listen(app);
  open.push({ app, close });
  const call = async (method: string, path: string, body?: unknown, profile = PLATFORM) => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: { "content-type": "application/json", "UCP-Agent": `profile="${profile}"` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Body };
  };
  /** A checkout created and completed by `profile`: the order it produced. */
  const buy = async (profile = PLATFORM, body: unknown = ready) => {
    const { body: created } = await call("POST", `${UCP_REST_PREFIX}/checkout-sessions`, body, profile);
    const accepted = created.ucp.payment_handlers[STELLAR_X402_HANDLER]![0]!.config.payment_requirements!;
    const credential = { type: "x402_payment_payload", x402_version: 2, accepted, payload: { transaction: Buffer.from(`tx-${Math.random()}`).toString("base64") } };
    const { body: done } = await call("POST", `${UCP_REST_PREFIX}/checkout-sessions/${created.id}/complete`, { payment: { instruments: [{ id: "i1", handler_id: "stellar_x402", type: "stellar_x402", credential }] } }, profile);
    return { checkoutId: created.id, orderId: done.order!.id };
  };
  const storeKey = async (keyid: string, path = "/.well-known/ucp"): Promise<EcPublicJwk | undefined> => {
    const profile = (await (await fetch(`${url}${path}`)).json()) as { keys?: Array<EcPublicJwk & { kid: string }>; signing_keys?: Array<EcPublicJwk & { kid: string }> };
    return [...(profile.signing_keys ?? []), ...(profile.keys ?? [])].find((k) => k.kid === keyid && k.kty === "EC");
  };
  return { app, url, profiles, adapter, orders, call, buy, storeKey };
}

describe("order webhooks (T147)", () => {
  it("delivers the 'Order created' event on complete: the whole order, signed with the key the store publishes", async () => {
    const s = await store();
    const { checkoutId, orderId } = await s.buy();
    const delivery = await waitFor(() => s.profiles.sent.find((d) => d.url === WEBHOOK));
    expect(delivery.headers["webhook-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(delivery.headers["webhook-timestamp"]).toMatch(/^\d{10}$/);
    expect(delivery.headers["ucp-agent"]).toBe(`profile="${s.url}/.well-known/ucp"`);
    const body = JSON.parse(delivery.body) as Record<string, unknown> & { ucp: { version: string } };
    expect(body).toMatchObject({ id: orderId, checkout_id: checkoutId, ucp: { version: "2026-08-25" } });
    expect(ucpErrors(ORDER_SCHEMA, body, "2026-08-25")).toEqual([]);
    const check = verifyHttpMessageSignature({ method: "POST", url: WEBHOOK, headers: delivery.headers, body: delivery.body, keyFor: () => undefined });
    expect(check).toEqual({ ok: false, reason: "key_not_found" });
    const keyid = /keyid="([^"]+)"/.exec(delivery.headers["signature-input"]!)![1]!;
    expect(keyid).toMatch(/#ucp-p256$/);
    const key = await s.storeKey(keyid);
    expect(verifyHttpMessageSignature({ method: "POST", url: WEBHOOK, headers: delivery.headers, body: delivery.body, keyFor: (id) => (id === keyid ? key : undefined) })).toMatchObject({ ok: true, keyid });
    // The 2026-04-08 profile publishes it in `signing_keys`, where that version's platforms look.
    expect(await s.storeKey(keyid, "/.well-known/ucp/2026-04-08")).toEqual(key);
    expect(s.orders.get(orderId)?.webhook?.deliveries).toEqual([expect.objectContaining({ event: "created", status: "delivered", attempts: 1, lastStatus: 200 })]);
  });

  it("speaks the platform's version: a 2026-04-08 platform gets a 2026-04-08 order", async () => {
    const s = await store();
    const { orderId } = await s.buy("https://legacy.example/profile.json");
    const delivery = await waitFor(() => s.profiles.sent.find((d) => d.url === "https://legacy.example/hooks"));
    const body = JSON.parse(delivery.body) as { id: string; ucp: { version: string } };
    expect(body).toMatchObject({ id: orderId, ucp: { version: "2026-04-08" } });
    expect(ucpErrors(ORDER_SCHEMA, body, "2026-04-08")).toEqual([]);
  });

  it("retries a delivery the receiver failed with the same id, timestamp and body", async () => {
    const s = await store();
    s.profiles.respond = (_url, attempt) => (attempt === 1 ? { ok: true, status: 500 } : { ok: true, status: 200 });
    const { orderId } = await s.buy();
    await waitFor(() => s.profiles.sent.length >= 2 && s.orders.get(orderId)?.webhook?.deliveries[0]?.status === "delivered");
    const [first, second] = s.profiles.sent;
    expect(second!.headers["webhook-id"]).toBe(first!.headers["webhook-id"]);
    expect(second!.headers["webhook-timestamp"]).toBe(first!.headers["webhook-timestamp"]);
    expect(second!.body).toBe(first!.body);
    expect(s.orders.get(orderId)?.webhook?.deliveries[0]).toMatchObject({ attempts: 2, status: "delivered" });
  });

  it.each([
    ["a 4xx", { ok: true as const, status: 404 }],
    ["a redirect, never followed", { ok: true as const, status: 302 }],
    ["a URL the sender refuses", { ok: false as const, reason: "blocked_address" as const }],
  ])("gives up at once on %s", async (_label, answer) => {
    const s = await store();
    s.profiles.respond = () => answer;
    const { orderId } = await s.buy();
    await waitFor(() => s.orders.get(orderId)?.webhook?.deliveries[0]?.status === "failed");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(s.profiles.sent).toHaveLength(1);
  });

  it("gives up after its last retry when the receiver keeps failing", async () => {
    const s = await store();
    s.profiles.respond = () => ({ ok: true, status: 503 });
    const { orderId } = await s.buy();
    await waitFor(() => s.orders.get(orderId)?.webhook?.deliveries[0]?.status === "failed");
    expect(s.profiles.sent).toHaveLength(3);
    expect(s.orders.get(orderId)?.webhook?.deliveries[0]).toMatchObject({ attempts: 3, lastStatus: 503, lastError: "HTTP 503", nextAttemptAt: null });
  });

  it("waits for the process's delivery budget without counting it as an attempt", async () => {
    const s = await store({ retryDelaysMs: [20] });
    s.profiles.respond = (_url, attempt) => (attempt === 1 ? { ok: false, reason: "busy" } : { ok: true, status: 200 });
    // The deferral is 5 s; the test moves the delivery's due time forward instead of waiting.
    const { orderId } = await s.buy();
    await waitFor(() => s.orders.get(orderId)?.webhook?.deliveries[0]?.lastError === "busy");
    expect(s.orders.get(orderId)?.webhook?.deliveries[0]).toMatchObject({ status: "pending", attempts: 0 });
    await s.orders.update(orderId, (o) => {
      o.webhook!.deliveries[0]!.nextAttemptAt = new Date().toISOString();
    });
    s.app.orderEvents.resume();
    await waitFor(() => s.orders.get(orderId)?.webhook?.deliveries[0]?.status === "delivered");
    expect(s.orders.get(orderId)?.webhook?.deliveries[0]).toMatchObject({ attempts: 1 });
  });

  it("keeps no URL that is not one, and gives up, never hangs, on one it cannot sign for", async () => {
    const s = await store();
    const { orderId } = await s.buy(QUIET_PLATFORM);
    await s.app.orderEvents.attachWebhook(orderId, { url: "hooks", platformProfile: QUIET_PLATFORM, version: "2026-08-25", origin: s.url });
    expect(s.orders.get(orderId)?.webhook).toBeUndefined();
    // An order that already holds one (written before this check existed): the delivery is given up, and the queue moves on.
    await s.orders.update(orderId, (o) => {
      o.webhook = { url: "hooks", platformProfile: QUIET_PLATFORM, version: "2026-08-25", origin: s.url, deliveries: [] };
    });
    await s.app.orderEvents.recordShipment(orderId, { source: "simulation" });
    await waitFor(() => s.orders.get(orderId)?.webhook?.deliveries[0]?.status === "failed");
    expect(s.orders.get(orderId)?.webhook?.deliveries[0]).toMatchObject({ attempts: 1, lastError: expect.stringContaining("not a URL") });
    expect(s.profiles.sent).toEqual([]);
  });

  it("keeps a finished delivery's record but not its body", async () => {
    const s = await store();
    const { orderId } = await s.buy();
    await waitFor(() => s.orders.get(orderId)?.webhook?.deliveries[0]?.status === "delivered");
    expect(s.orders.get(orderId)?.webhook?.deliveries[0]?.body).toBe("");
  });

  it("completes, and keeps no webhook, for a platform whose profile URL is longer than a session holds", async () => {
    const s = await store();
    const { orderId } = await s.buy(LONG_PLATFORM);
    expect(orderId).toMatch(/^ord_/);
    expect(s.orders.get(orderId)?.webhook).toBeUndefined();
  });

  it("sends nothing to a platform that names no webhook URL", async () => {
    const s = await store();
    const { orderId } = await s.buy(QUIET_PLATFORM);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(s.profiles.sent).toEqual([]);
    expect(s.orders.get(orderId)?.webhook).toBeUndefined();
  });

  it("keeps a pending delivery in the order, and a new process over the same orders sends it", async () => {
    const persistence = memoryPersistence();
    const first = await store({ orders: await OrderStore.open(persistence), stopped: true });
    const { orderId } = await first.buy();
    expect(persistence.rows.get(orderId)?.webhook?.deliveries).toEqual([expect.objectContaining({ status: "pending", attempts: 0 })]);
    expect(first.profiles.sent).toEqual([]);

    const second = await store({ orders: await OrderStore.open(persistence) });
    expect(second.app.orderEvents.resume()).toBe(1);
    const delivery = await waitFor(() => second.profiles.sent[0]);
    expect(JSON.parse(delivery.body)).toMatchObject({ id: orderId });
    await waitFor(() => persistence.rows.get(orderId)?.webhook?.deliveries[0]?.status === "delivered");
  });
});

describe("shipping events (T147)", () => {
  it("carries where the payment stands in the escrow, as the order itself shows it (T161 review)", async () => {
    const adapter = new MockStoreAdapter();
    const s = await store({ adapter, escrow: fakeEscrow() });
    const { orderId } = await s.buy();
    await waitFor(() => s.profiles.sent[0]);
    await s.app.anchors.idle();
    await adapter.markShipped(s.orders.get(orderId)!.platformOrderId!, { shippedAt: "2026-10-05T12:00:00.000Z" });
    await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`);
    const shipped = JSON.parse((await waitFor(() => s.profiles.sent[1])).body) as { receipt?: { escrow?: unknown }; ucp: { capabilities: Record<string, unknown> } };
    expect(shipped.receipt?.escrow).toMatchObject({ contract: ESCROW_ID, status: "held" });
    expect(shipped.ucp.capabilities["com.agentpey.shopping.receipt"]).toEqual([{ version: "2026-10-16" }]);
  });

  it("tells the platform each step of a dispute in the escrow, signed, and nothing twice (T165)", async () => {
    const escrow = fakeEscrow();
    const s = await store({ escrow });
    const { orderId } = await s.buy();
    await waitFor(() => s.profiles.sent[0]);
    await s.app.anchors.idle();
    const [key, held] = [...escrow.purchases.entries()][0]!;
    const move = async (changes: Partial<typeof held>) => {
      escrow.purchases.set(key, { ...escrow.purchases.get(key)!, ...changes });
      await s.app.orderEvents.watchEscrowsOnce();
    };
    await s.app.orderEvents.watchEscrowsOnce();
    expect(s.orders.get(orderId)?.escrowSeen?.status).toBe("held");
    await move({ status: "disputed", openedAt: Math.floor(Date.now() / 1000), claimHash: "c".repeat(64) });
    await move({ status: "responded", responseHash: "a".repeat(64) });
    await move({ status: "resolved", verdictHash: "b".repeat(64), refundAtomic: held.amountAtomic, closedAt: Math.floor(Date.now() / 1000) });
    // Settled: read no more.
    await s.app.orderEvents.watchEscrowsOnce();
    await waitFor(() => s.profiles.sent[4]);
    await s.app.orderEvents.idle();
    expect(s.orders.get(orderId)?.webhook?.deliveries.map((d) => [d.event, d.status])).toEqual([
      ["created", "delivered"],
      ["dispute.opened", "delivered"],
      ["dispute.responded", "delivered"],
      ["dispute.resolved", "delivered"],
      ["escrow.refunded", "delivered"],
    ]);
    // Each delivery is signed by the store's webhook key, and carries the escrow as it stood.
    const statuses = s.profiles.sent.slice(1).map((sent) => (JSON.parse(sent.body) as { receipt?: { escrow?: { status: string } } }).receipt?.escrow?.status);
    expect(statuses).toEqual(["disputed", "responded", "resolved", "resolved"]);
    for (const sent of s.profiles.sent) expect(sent.headers["signature"]).toMatch(/^sig1=:/);
  });

  it("loses no event when saving fails, and does not move on from a read it could not make (T165 review)", async () => {
    const escrow = fakeEscrow();
    const orders = new OrderStore();
    const s = await store({ escrow, orders });
    const { orderId } = await s.buy();
    await waitFor(() => s.profiles.sent[0]);
    await s.app.anchors.idle();
    await s.app.orderEvents.watchEscrowsOnce();
    const [key] = [...escrow.purchases.keys()];
    escrow.purchases.set(key!, { ...escrow.purchases.get(key!)!, status: "disputed", openedAt: Math.floor(Date.now() / 1000), claimHash: "c".repeat(64) });
    // The order store fails once: the state and its delivery go together, so neither is written.
    const update = orders.update.bind(orders);
    let failures = 1;
    orders.update = async (id, change) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("postgres is down");
      }
      return update(id, change);
    };
    await s.app.orderEvents.watchEscrowsOnce();
    expect(s.orders.get(orderId)?.escrowSeen?.status).toBe("held");
    // The next pass sends it.
    await s.app.orderEvents.watchEscrowsOnce();
    expect(s.orders.get(orderId)?.escrowSeen?.status).toBe("disputed");
    expect(s.orders.get(orderId)?.webhook?.deliveries.map((d) => d.event)).toEqual(["created", "dispute.opened"]);

    // An escrow that cannot be read leaves the state where it was.
    const reader = escrow.reader as { get: (orderRef: string) => Promise<unknown> };
    const get = reader.get;
    reader.get = () => Promise.reject(new Error("rpc down"));
    escrow.purchases.set(key!, { ...escrow.purchases.get(key!)!, status: "responded", responseHash: "a".repeat(64) });
    await s.app.orderEvents.watchEscrowsOnce();
    expect(s.orders.get(orderId)?.escrowSeen?.status).toBe("disputed");
    reader.get = get;
    // A stopped store (replaced by a new one) reads and writes nothing more.
    s.app.orderEvents.stop();
    await s.app.orderEvents.checkEscrow(orderId, { force: true });
    expect(s.orders.get(orderId)?.escrowSeen?.status).toBe("disputed");
  });

  it("does not replay an old order's history when it is first read after the change ships (T165)", async () => {
    const escrow = fakeEscrow();
    const orders = new OrderStore();
    const s = await store({ escrow, orders });
    const { orderId } = await s.buy();
    await waitFor(() => s.profiles.sent[0]);
    await s.app.anchors.idle();
    // A purchase made two days ago and released since, never read by this version.
    await orders.update(orderId, (o) => {
      o.createdAt = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString();
    });
    const [key] = [...escrow.purchases.keys()];
    escrow.purchases.set(key!, { ...escrow.purchases.get(key!)!, status: "released" });
    await s.app.orderEvents.watchEscrowsOnce();
    expect(s.orders.get(orderId)?.escrowSeen?.status).toBe("released");
    expect(s.orders.get(orderId)?.webhook?.deliveries.map((d) => d.event)).toEqual(["created"]);
  });

  it("opens the escrow's release window when the order leaves in full (T164)", async () => {
    const adapter = new MockStoreAdapter();
    const escrow = fakeEscrow();
    const s = await store({ adapter, escrow });
    const { orderId } = await s.buy();
    await s.app.anchors.idle();
    expect([...escrow.purchases.values()][0]?.status).toBe("held");
    await adapter.markShipped(s.orders.get(orderId)!.platformOrderId!, { shippedAt: "2026-11-04T12:00:00.000Z" });
    await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`);
    await s.app.escrowReleases?.idle();
    expect([...escrow.purchases.values()][0]?.status).toBe("shipped");
    expect(s.orders.get(orderId)?.escrowRelease).toMatchObject({ status: "shipped", shippedTx: "d".repeat(64), releaseAfter: expect.any(String) });
  });

  it("records a shipment the platform reports, shows it in the order, and tells the platform that bought", async () => {
    const adapter = new MockStoreAdapter();
    const s = await store({ adapter });
    const { orderId } = await s.buy();
    await waitFor(() => s.profiles.sent[0]);
    const platformOrderId = s.orders.get(orderId)!.platformOrderId!;
    await adapter.markShipped(platformOrderId, { shippedAt: "2026-10-05T12:00:00.000Z", trackingNumber: "CX123", trackingUrl: "https://track.example/CX123", carrier: "Chilexpress" });

    // Reading the order asks the platform.
    const { body: order } = await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`);
    // The public order says it shipped, and by whom; the tracking, which leads to the buyer, it does not.
    expect((order["fulfillment"] as { events: unknown[] }).events).toEqual([{ id: "ful_1", type: "shipped", occurred_at: "2026-10-05T12:00:00.000Z", line_items: [{ id: "li_1", quantity: 1 }], carrier: "Chilexpress" }]);
    expect(order["line_items"]).toEqual([expect.objectContaining({ quantity: { original: 1, total: 1, fulfilled: 1 }, status: "fulfilled" })]);
    expect(ucpErrors(ORDER_SCHEMA, order, "2026-08-25")).toEqual([]);
    const { body: legacy } = await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`, undefined, "https://legacy.example/profile.json");
    expect(ucpErrors(ORDER_SCHEMA, legacy, "2026-04-08")).toEqual([]);

    const shipped = await waitFor(() => s.profiles.sent[1]);
    expect(shipped.headers["webhook-id"]).not.toBe(s.profiles.sent[0]!.headers["webhook-id"]);
    // The platform that bought gets the tracking.
    expect(JSON.parse(shipped.body)).toMatchObject({ id: orderId, fulfillment: { events: [expect.objectContaining({ type: "shipped", tracking_number: "CX123", tracking_url: "https://track.example/CX123" })] } });
    // Asked again, the same shipment is not recorded twice.
    await s.app.orderEvents.checkShipment(orderId, { force: true });
    expect(s.orders.get(orderId)?.fulfillmentEvents).toHaveLength(1);
  });

  it("keeps asking after a partial shipment, records no event for a parcel it cannot name, and marks the line fulfilled only when everything left", async () => {
    const adapter = new MockStoreAdapter();
    const s = await store({ adapter });
    const { orderId } = await s.buy();
    const platformOrderId = s.orders.get(orderId)!.platformOrderId!;
    await adapter.markShipped(platformOrderId, { shippedAt: "2026-10-05T12:00:00.000Z" }, { partial: true });
    await s.app.orderEvents.checkShipment(orderId, { force: true });
    const partial = (await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`)).body;
    expect(partial["line_items"]).toEqual([expect.objectContaining({ quantity: { original: 1, total: 1, fulfilled: 0 }, status: "processing" })]);
    // The platform did not say what that parcel carried (T148): no event claims a line left.
    expect(s.orders.get(orderId)?.fulfillmentState).toBe("partial");
    expect(s.orders.get(orderId)?.fulfillmentEvents ?? []).toHaveLength(0);

    await adapter.markShipped(platformOrderId, { shippedAt: "2026-10-05T13:00:00.000Z" });
    // Within the minute the watcher does not ask again; later, it does.
    await s.app.orderEvents.watchOnce();
    expect(s.orders.get(orderId)?.fulfillmentEvents ?? []).toHaveLength(0);
    await s.app.orderEvents.checkShipment(orderId, { force: true });
    // Once it all left, what was pending is attributed to a parcel; one event, for the whole line.
    expect(s.orders.get(orderId)).toMatchObject({ fulfillmentState: "fulfilled", fulfillmentEvents: [expect.objectContaining({ lines: [{ id: "li_1", quantity: 1 }] })] });
  });

  it("with several lines, records which lines each parcel carried, and marks each line as it leaves (T148)", async () => {
    const adapter = new MockStoreAdapter();
    const s = await store({ adapter });
    const cart = { ...ready, line_items: [{ item: { id: "gorro-andes" }, quantity: 1 }, { item: { id: "stickers-cordillera" }, quantity: 3 }] };
    const { orderId } = await s.buy(PLATFORM, cart);
    await waitFor(() => s.profiles.sent[0]);
    const platformOrderId = s.orders.get(orderId)!.platformOrderId!;

    // The first parcel: the cap, and one of the three sticker packs.
    await adapter.markShipped(platformOrderId, { id: "p1", shippedAt: "2026-10-06T12:00:00.000Z", lines: [{ productId: "gorro-andes", quantity: 1 }, { productId: "stickers-cordillera", quantity: 1 }] }, { partial: true });
    const { body: partial } = await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`);
    expect(ucpErrors(ORDER_SCHEMA, partial, "2026-08-25")).toEqual([]);
    expect(partial["line_items"]).toEqual([
      expect.objectContaining({ id: "li_1", quantity: { original: 1, total: 1, fulfilled: 1 }, status: "fulfilled" }),
      expect.objectContaining({ id: "li_2", quantity: { original: 3, total: 3, fulfilled: 1 }, status: "partial" }),
    ]);
    expect((partial["fulfillment"] as { events: unknown[] }).events).toEqual([
      expect.objectContaining({ type: "shipped", line_items: [{ id: "li_1", quantity: 1 }, { id: "li_2", quantity: 1 }] }),
    ]);
    // The platform that bought hears of that parcel, with both lines in the order it gets.
    const first = await waitFor(() => s.profiles.sent[1]);
    expect((JSON.parse(first.body) as { line_items: unknown[] }).line_items).toHaveLength(2);

    // The rest: the platform says it all left, and names the two packs.
    await adapter.markShipped(platformOrderId, { id: "p2", shippedAt: "2026-10-06T15:00:00.000Z", lines: [{ productId: "stickers-cordillera", quantity: 2 }] });
    await s.app.orderEvents.checkShipment(orderId, { force: true });
    const { body: done } = await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`);
    expect(done["line_items"]).toEqual([
      expect.objectContaining({ id: "li_1", status: "fulfilled" }),
      expect.objectContaining({ id: "li_2", quantity: { original: 3, total: 3, fulfilled: 3 }, status: "fulfilled" }),
    ]);
    expect((done["fulfillment"] as { events: unknown[] }).events).toEqual([
      expect.objectContaining({ id: "ful_1" }),
      expect.objectContaining({ id: "ful_2", line_items: [{ id: "li_2", quantity: 2 }] }),
    ]);
    await waitFor(() => s.profiles.sent[2]);
  });

  it("stops asking about an order the platform cancelled, or one that all left", async () => {
    const adapter = new MockStoreAdapter();
    let asked = 0;
    const getOrder = adapter.getOrder.bind(adapter);
    adapter.getOrder = async (id) => {
      asked += 1;
      const order = await getOrder(id);
      return order === null ? null : { ...order, status: "canceled" };
    };
    const s = await store({ adapter });
    const { orderId } = await s.buy();
    await s.app.orderEvents.checkShipment(orderId, { force: true });
    expect(s.orders.get(orderId)?.fulfillmentState).toBe("canceled");
    await s.app.orderEvents.checkShipment(orderId, { force: true });
    await s.app.orderEvents.watchOnce();
    expect(asked).toBe(1);
  });

  it("asks the platform once for two reads of the same order at the same moment", async () => {
    const adapter = new MockStoreAdapter();
    let asked = 0;
    const getOrder = adapter.getOrder.bind(adapter);
    adapter.getOrder = async (id) => {
      asked += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return getOrder(id);
    };
    const s = await store({ adapter });
    const { orderId } = await s.buy();
    await Promise.all([s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`), s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`)]);
    expect(asked).toBe(1);
  });

  it("finds a shipment with the watcher, without anyone reading the order", async () => {
    const adapter = new MockStoreAdapter();
    const s = await store({ adapter });
    const { orderId } = await s.buy();
    await adapter.markShipped(s.orders.get(orderId)!.platformOrderId!, { shippedAt: "2026-10-05T12:00:00.000Z" });
    await s.app.orderEvents.watchOnce();
    expect(s.orders.get(orderId)?.fulfillmentEvents).toEqual([expect.objectContaining({ type: "shipped", source: "platform", platformRef: expect.any(String) })]);
  });

  it("asks a platform that cannot tell nothing at all", async () => {
    const adapter = new MockStoreAdapter();
    Object.defineProperty(adapter, "reportsShipments", { value: false });
    let asked = 0;
    const getOrder = adapter.getOrder.bind(adapter);
    adapter.getOrder = async (id) => {
      asked += 1;
      return getOrder(id);
    };
    const s = await store({ adapter });
    const { orderId } = await s.buy();
    await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`);
    await s.app.orderEvents.watchOnce();
    expect(asked).toBe(0);
  });

  it("records a simulated shipment once, however often it is asked for", async () => {
    const s = await store();
    const { orderId } = await s.buy();
    await s.app.orderEvents.recordShipment(orderId, { source: "simulation" });
    await s.app.orderEvents.recordShipment(orderId, { source: "simulation" });
    expect(s.orders.get(orderId)?.fulfillmentEvents).toHaveLength(1);
    await expect(s.app.orderEvents.recordShipment("ord_missing", { source: "simulation" })).rejects.toMatchObject({ code: "OrderNotFound" });
  });
});

describe("a digital order, delivered by its first download (T188, Y-5)", () => {
  it("opens the escrow's release window on the first download, once, and says it is digital without printing a link", async () => {
    const escrow = fakeEscrow();
    const s = await store({ escrow, digital: true });
    const { orderId } = await s.buy();
    await waitFor(() => s.profiles.sent[0]);
    await s.app.anchors.idle();
    // Paid by a rail: its owner, the buyer's agent, may download.
    await s.orders.update(orderId, (o) => {
      o.settlement.payer = DIGITAL_RAIL;
    });

    const view = (await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`)).body as unknown as { fulfillment: { expectations: Array<{ method_type: string }> } };
    expect(view.fulfillment.expectations.map((e) => e.method_type)).toEqual(["digital"]);
    expect(JSON.stringify(view)).not.toContain("sig=");
    expect(ucpErrors(ORDER_SCHEMA, view as unknown as Record<string, unknown>, "2026-08-25")).toEqual([]);

    const host = new URL(s.url).host;
    const download = () => fetch(`${s.url}/orders/${orderId}/download?${signDownloadLink(RAIL_OWNER, { store: host, orderId, expiresAt: Math.floor(Date.now() / 1000) + 300 }).toString()}`);
    expect((await download()).status).toBe(200);
    const shipped = await waitFor(() => [...escrow.purchases.values()].find((p) => p.orderRef === orderId && p.status === "shipped"));
    expect(shipped.shippedAt).not.toBeNull();
    await waitFor(() => s.orders.get(orderId)?.escrowRelease?.status === "shipped");

    // A second download hands the file over again and changes nothing: one delivery event, the same window.
    expect((await download()).status).toBe(200);
    await s.app.orderEvents.idle();
    const record = s.orders.get(orderId)!;
    expect(record.fulfillmentEvents?.filter((e) => e.source === "download")).toHaveLength(1);
    expect(record.fulfillmentState).toBe("fulfilled");
    expect(record.escrowRelease?.shippedTx).toBe("d".repeat(64));
  });

  it("asks no address for a digital-only order, and still says it is digital (T209)", async () => {
    const escrow = fakeEscrow();
    const s = await store({ escrow, digital: true });
    const noAddress = { line_items: [{ item: { id: "gorro-andes" }, quantity: 1 }], buyer: { email: "ana@example.com" } };
    const { body: created } = await s.call("POST", `${UCP_REST_PREFIX}/checkout-sessions`, noAddress);
    expect(created["status"]).toBe("ready_for_complete");
    expect(JSON.stringify(created["messages"] ?? [])).not.toContain("destination");
    const { orderId } = await s.buy(PLATFORM, noAddress);
    await s.app.anchors.idle();
    const view = (await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`)).body as unknown as { fulfillment: { expectations: Array<{ method_type: string; destination: { address_country: string } }> } };
    expect(view.fulfillment.expectations.map((e) => [e.method_type, e.destination.address_country])).toEqual([["digital", "CL"]]);
    expect(ucpErrors(ORDER_SCHEMA, view as unknown as Record<string, unknown>, "2026-08-25")).toEqual([]);
  });

  it("still asks for an address when a product ships", async () => {
    const s = await store({ digital: false });
    const { body: created } = await s.call("POST", `${UCP_REST_PREFIX}/checkout-sessions`, { line_items: [{ item: { id: "gorro-andes" }, quantity: 1 }], buyer: { email: "ana@example.com" } });
    expect(created["status"]).not.toBe("ready_for_complete");
    expect(JSON.stringify(created["messages"])).toContain("shipping destination");
  });

  it("leaves a physical order to the platform, as before", async () => {
    const escrow = fakeEscrow();
    const s = await store({ escrow });
    const { orderId } = await s.buy();
    await s.app.anchors.idle();
    const view = (await s.call("GET", `${UCP_REST_PREFIX}/orders/${orderId}`)).body as unknown as { fulfillment: { expectations: Array<{ method_type: string }> } };
    expect(view.fulfillment.expectations.map((e) => e.method_type)).toEqual(["shipping"]);
    expect((await fetch(`${s.url}/orders/${orderId}/download?reader=x`)).status).toBe(404);
  });
});

