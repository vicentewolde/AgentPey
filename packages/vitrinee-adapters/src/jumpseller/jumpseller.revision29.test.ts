/**
 * REVISION-29DIC: VIT-02 (the platform order is not idempotent on retry) and VIT-11 (price re-read at order creation)
 * for the Jumpseller adapter. `it.fails` marks a real bug today: the assertion is the CORRECT behaviour.
 */
import { describe, expect, it, vi } from "vitest";

import type { CreateOrderInput } from "../types.js";
import { JumpsellerStoreAdapter } from "./index.js";

const hoodie = {
  id: 37282902,
  name: "Hoodie Cordillera talla M",
  description: "Polerón.",
  sku: "HOOD-CORD-M",
  price: 34990.0,
  stock: 12,
  stock_unlimited: false,
  status: "available",
  images: [],
  shipping_required: true,
};

const paymentRef = { txHash: "abc123", network: "stellar:testnet", asset: "USDC", amountUSDCAtomic: "368000000", payerAccount: "GAGENT" };
const input = (): CreateOrderInput => ({ lines: [{ productId: "37282902", quantity: 1, unitPriceLocal: "34990" }], buyer: { stellarAccount: "GAGENT" }, paymentRef, reference: "ord_retry_1" });

/** A tiny Jumpseller: remembers the orders it was sent, answers any `GET /orders*` with them. */
function fakeJumpseller(product: typeof hoodie) {
  const created: Array<{ id: number; body: { order: { products: Array<{ price: number }>; additional_information?: string } } }> = [];
  const impl = vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(request));
    const path = pathname.replace(/^\/v1/, "");
    const method = init?.method ?? "GET";
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
    if (method === "GET" && path === "/products/37282902.json") return json({ product });
    if (method === "POST" && path === "/orders.json") {
      const sent = JSON.parse(String(init?.body)) as { order: { products: Array<{ price: number }> } };
      const id = 5000 + created.length + 1;
      created.push({ id, body: sent });
      return json({ order: { id, created_at: "2026-12-29T12:00:00Z" } });
    }
    if (method === "PUT" && /^\/orders\/\d+\.json$/.test(path)) {
      const id = Number(/\d+/.exec(path)![0]);
      const found = created.find((c) => c.id === id);
      if (found !== undefined) found.body.order.additional_information = (JSON.parse(String(init?.body)) as { order: { additional_information: string } }).order.additional_information;
      return json({ order: { id } });
    }
    if (method === "GET" && path.startsWith("/orders")) return json(created.map((c) => ({ order: { id: c.id, additional_information: c.body.order.additional_information ?? "" } })));
    return json({ order_history: {} });
  });
  const adapter = new JumpsellerStoreAdapter({ credentials: { login: "l", authtoken: "t" }, fetch: impl as unknown as typeof globalThis.fetch });
  return { adapter, created };
}

describe("Jumpseller createOrder", () => {
  it("called twice for the same reference (a retry after a lost response) leaves ONE order on the platform (REVISION-29DIC VIT-02)", async () => {
    const { adapter, created } = fakeJumpseller(hoodie);
    await adapter.createOrder(input());
    await adapter.createOrder(input());
    expect(created).toHaveLength(1);
  });

  it("prices the order with what was charged, not with the product's current price (REVISION-29DIC VIT-11)", async () => {
    // The buyer was quoted 34990; by the time the order is created the merchant raised it.
    const { adapter, created } = fakeJumpseller({ ...hoodie, price: 39990 });
    const order = await adapter.createOrder(input());
    expect(created[0]!.body.order.products[0]!.price).toBe(34990);
    expect(order.totalLocal).toBe("34990");
  });

  it("creates exactly one order for one call (guard)", async () => {
    const { adapter, created } = fakeJumpseller(hoodie);
    await adapter.createOrder(input());
    expect(created).toHaveLength(1);
  });
});
