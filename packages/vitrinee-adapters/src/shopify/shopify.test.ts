import { VitrineeError } from "@vitrinee/core";
import { describe, expect, it, vi } from "vitest";

import type { CreateOrderInput } from "../types.js";
import { ShopifyClient } from "./client.js";
import { ShopifyStoreAdapter } from "./index.js";
import { exactDecimal, numericId } from "./map.js";

const CREDENTIALS = { shop: "mi-tienda.myshopify.com", clientId: "cid", clientSecret: "csecret" };

const sticker = {
  id: "gid://shopify/Product/1",
  title: "Pack de stickers",
  status: "ACTIVE",
  description: "Cinco   stickers\nde la Cordillera.",
  media: { nodes: [{ image: { url: "https://cdn.shopify.com/s/stickers.jpg" } }, {}] },
  variants: {
    nodes: [
      { id: "gid://shopify/ProductVariant/11", title: "Default Title", sku: "STK-5", price: "2850.00", inventoryQuantity: 9, inventoryItem: { tracked: true } },
    ],
  },
};

const shirt = {
  id: "gid://shopify/Product/2",
  title: "Polera",
  status: "ACTIVE",
  description: "",
  media: { nodes: [] },
  variants: {
    nodes: [
      { id: "gid://shopify/ProductVariant/21", title: "M", sku: "POL-M", price: "9990", inventoryQuantity: 3, inventoryItem: { tracked: false } },
      { id: "gid://shopify/ProductVariant/22", title: "L", sku: "", price: "9990", inventoryQuantity: 3, inventoryItem: { tracked: true } },
    ],
  },
};

type Handler = (body: { query: string; variables: Record<string, unknown> }) => unknown;

/** A fetch stub: the token exchange answers by itself, GraphQL bodies go to `graphql`. */
function stubFetch(graphql: Handler, tokenStatus = 200, lookupNodes: { id: string }[] = []) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const impl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = String(init?.body ?? "");
    calls.push({ url, headers, body });
    if (url.endsWith("/admin/oauth/access_token")) {
      return new Response(JSON.stringify(tokenStatus === 200 ? { access_token: "tok-1", scope: "read_products", expires_in: 86399 } : { error: "invalid_client" }), { status: tokenStatus });
    }
    // The lookup of the order a reference may already have produced (VIT-02): nothing, unless a test says so.
    if (body.includes("OrderByTag")) return new Response(JSON.stringify({ data: { orders: { nodes: lookupNodes } } }), { status: 200 });
    return new Response(JSON.stringify(graphql(JSON.parse(body))), { status: 200 });
  });
  return { impl: impl as unknown as typeof globalThis.fetch, calls };
}

const catalogue = (nodes: unknown[], currency = "CLP") => ({
  data: { shop: { currencyCode: currency }, products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } },
});

const paymentRef = { txHash: "abc123", network: "stellar:testnet", asset: "USDC", amountUSDCAtomic: "3000000", payerAccount: "GAGENT" };
/** One line by default; `productId`/`quantity` shorten a one-line order, `lines` gives several (T148). */
const orderInput = ({ productId = "11", quantity = 2, ...overrides }: Partial<CreateOrderInput> & { productId?: string; quantity?: number } = {}): CreateOrderInput => ({
  lines: [{ productId, quantity }],
  buyer: { stellarAccount: "GAGENT", shipping: { name: "Vinny Wolde", address: "Av. Siempre Viva 1", city: "Ñuñoa", country: "CL" } },
  paymentRef,
  reference: "vtr_001",
  ...overrides,
});

const adapterWith = (graphql: Handler, extra: { onWarning?: (m: string, d: Record<string, unknown>) => void } = {}, lookupNodes: { id: string }[] = []) => {
  const { impl, calls } = stubFetch(graphql, 200, lookupNodes);
  return { adapter: new ShopifyStoreAdapter({ credentials: CREDENTIALS, fetch: impl, ...extra }), calls };
};

describe("mapping", () => {
  it("reads the numeric tail of a GID", () => {
    expect(numericId("gid://shopify/ProductVariant/123")).toBe("123");
  });

  it("turns Shopify money into an exact decimal", () => {
    expect(exactDecimal("2850.00", 0, "price")).toBe("2850");
    expect(exactDecimal("12.5", 2, "price")).toBe("12.50");
  });

  it("refuses a fraction of a peso instead of rounding it", () => {
    expect(() => exactDecimal("2850.50", 0, "price")).toThrow(VitrineeError);
    expect(() => exactDecimal("abc", 0, "price")).toThrow(VitrineeError);
  });
});

describe("ShopifyClient", () => {
  it("refuses a shop host that is not *.myshopify.com, before sending the secret anywhere", () => {
    for (const shop of ["evil.example.com", "mi-tienda.myshopify.com.evil.com", "https://mi-tienda.myshopify.com", ""]) {
      expect(() => new ShopifyClient({ credentials: { ...CREDENTIALS, shop } })).toThrow(VitrineeError);
    }
  });

  it("exchanges the client credentials once and reuses the token", async () => {
    const { adapter, calls } = adapterWith(() => catalogue([sticker]));
    await adapter.listProducts();
    await adapter.listProducts();
    const exchanges = calls.filter((c) => c.url.endsWith("/admin/oauth/access_token"));
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]?.body).toContain("grant_type=client_credentials");
    expect(calls.find((c) => c.url.includes("graphql"))?.headers["X-Shopify-Access-Token"]).toBe("tok-1");
  });

  it("renews the token when it is about to expire", async () => {
    let clock = 0;
    const { impl, calls } = stubFetch(() => catalogue([]));
    const client = new ShopifyClient({ credentials: CREDENTIALS, fetch: impl, now: () => clock });
    await client.graphql("query { shop { name } }");
    clock = 86_399_000 - 30_000; // inside the one-minute margin
    await client.graphql("query { shop { name } }");
    expect(calls.filter((c) => c.url.endsWith("/admin/oauth/access_token"))).toHaveLength(2);
  });

  it("never carries the secret or the token in an error", async () => {
    const { impl } = stubFetch(() => ({}), 400);
    const adapter = new ShopifyStoreAdapter({ credentials: CREDENTIALS, fetch: impl });
    const error = await adapter.listProducts().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VitrineeError);
    expect(JSON.stringify(error)).not.toContain("csecret");
    expect((error as VitrineeError).details["credentialsRejected"]).toBe(true);
  });
});

describe("listProducts", () => {
  it("publishes each variant with a SKU as its own product, priced exactly", async () => {
    const { adapter } = adapterWith(() => catalogue([sticker, shirt]));
    const products = await adapter.listProducts();
    expect(products.map((p) => p.sku)).toEqual(["STK-5", "POL-M"]);
    expect(products[0]).toMatchObject({
      id: "11",
      name: "Pack de stickers",
      description: "Cinco stickers de la Cordillera.",
      priceLocal: "2850",
      currency: "CLP",
      stock: 9,
      images: ["https://cdn.shopify.com/s/stickers.jpg"],
    });
    expect(products[1]).toMatchObject({ id: "21", name: "Polera · M", stock: null });
  });

  it("leaves out drafts, archived products and variants without a SKU", async () => {
    const draft = { ...sticker, status: "DRAFT" };
    const { adapter } = adapterWith(() => catalogue([draft, shirt]));
    expect((await adapter.listProducts()).map((p) => p.sku)).toEqual(["POL-M"]);
  });

  it("publishes none of the products that share a SKU, and warns", async () => {
    const twin = { ...shirt, id: "gid://shopify/Product/3", variants: { nodes: [{ ...shirt.variants.nodes[0], id: "gid://shopify/ProductVariant/31", sku: "STK-5" }] } };
    const onWarning = vi.fn();
    const { adapter } = adapterWith(() => catalogue([sticker, twin]), { onWarning });
    expect(await adapter.listProducts()).toEqual([]);
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining("SKU"), { skus: ["STK-5"] });
  });

  it("follows the cursor across pages", async () => {
    const pages = [
      { data: { shop: { currencyCode: "CLP" }, products: { pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [sticker] } } },
      { data: { shop: { currencyCode: "CLP" }, products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [shirt] } } },
    ];
    let i = 0;
    const seen: unknown[] = [];
    const { adapter } = adapterWith((body) => {
      seen.push(body.variables["cursor"]);
      return pages[i++];
    });
    expect((await adapter.listProducts()).map((p) => p.sku)).toEqual(["STK-5", "POL-M"]);
    expect(seen).toEqual([null, "c1"]);
  });

  it("refuses a store that sells in another currency", async () => {
    const { adapter } = adapterWith(() => catalogue([sticker], "USD"));
    await expect(adapter.listProducts()).rejects.toMatchObject({ code: "AdapterError" });
  });
});

describe("createOrder", () => {
  const variantResponse = (variant = sticker.variants.nodes[0]) => ({
    data: { shop: { currencyCode: "CLP" }, productVariant: { ...variant, product: sticker } },
  });
  const created = { data: { orderCreate: { userErrors: [], order: { id: "gid://shopify/Order/555", createdAt: "2026-09-27T10:00:00Z" } } } };

  const handler: Handler = (body) => (body.query.includes("orderCreate") ? created : variantResponse());

  it("creates one PAID order carrying the settlement", async () => {
    const seen: { order?: Record<string, unknown>; options?: unknown }[] = [];
    const { adapter } = adapterWith((body) => {
      if (body.query.includes("orderCreate")) seen.push(body.variables as never);
      return handler(body);
    });
    const order = await adapter.createOrder(orderInput());
    expect(order).toMatchObject({
      platformOrderId: "555",
      platform: "shopify",
      status: "paid",
      lines: [{ productId: "11", sku: "STK-5", quantity: 2 }],
      totalLocal: "5700",
      currency: "CLP",
      adminUrl: "https://admin.shopify.com/store/mi-tienda/orders/555",
    });
    expect(seen).toHaveLength(1);
    const sent = seen[0]?.order as Record<string, unknown>;
    expect(sent["financialStatus"]).toBe("PAID");
    expect(sent["lineItems"]).toEqual([{ variantId: "gid://shopify/ProductVariant/11", quantity: 2, priceSet: { shopMoney: { amount: "2850", currencyCode: "CLP" } } }]);
    expect(sent["transactions"]).toEqual([{ kind: "SALE", status: "SUCCESS", gateway: "Vitrinee x402", amountSet: { shopMoney: { amount: "5700", currencyCode: "CLP" } } }]);
    expect(JSON.stringify(sent["customAttributes"])).toContain("abc123");
    expect(seen[0]?.options).toMatchObject({ inventoryBehaviour: "DECREMENT_IGNORING_POLICY", sendReceipt: false });
    expect(sent["shippingAddress"]).toMatchObject({ firstName: "Vinny", lastName: "Wolde", city: "Ñuñoa", countryCode: "CL" });
  });

  it("prices the order with what was charged, not with the price today (REVISION-29DIC VIT-11)", async () => {
    const seen: { order?: Record<string, unknown> }[] = [];
    const { adapter } = adapterWith((body) => {
      if (body.query.includes("orderCreate")) seen.push(body.variables as never);
      return handler(body);
    });
    const order = await adapter.createOrder(orderInput({ lines: [{ productId: "11", quantity: 2, unitPriceLocal: "2000" }] }));
    expect(order.totalLocal).toBe("4000");
    expect((seen[0]?.order as Record<string, unknown>)["lineItems"]).toEqual([{ variantId: "gid://shopify/ProductVariant/11", quantity: 2, priceSet: { shopMoney: { amount: "2000", currencyCode: "CLP" } } }]);
  });

  it("returns the order a reference already produced instead of creating a second one (REVISION-29DIC VIT-02)", async () => {
    const { adapter, calls } = adapterWith((body) => {
      if (body.query.includes("orderCreate")) throw new Error("must not create");
      if (body.query.includes("Order(")) return { data: { order: { id: "gid://shopify/Order/555", customAttributes: [{ key: "vitrinee_reference", value: "vtr_001" }] } } };
      return handler(body);
    }, {}, [{ id: "gid://shopify/Order/555" }]);
    const order = await adapter.createOrder(orderInput());
    expect(order).toMatchObject({ platformOrderId: "555", reference: "vtr_001" });
    expect(calls.some((c) => c.body.includes("orderCreate("))).toBe(false);
  });

  it("refuses more than the stock, before anything is written", async () => {
    const { adapter, calls } = adapterWith(handler);
    await expect(adapter.createOrder(orderInput({ quantity: 10 }))).rejects.toMatchObject({ code: "OutOfStock" });
    expect(calls.some((c) => c.body.includes("orderCreate("))).toBe(false);
  });

  it("refuses a product that does not exist", async () => {
    const { adapter } = adapterWith(() => ({ data: { shop: { currencyCode: "CLP" }, productVariant: null } }));
    await expect(adapter.createOrder(orderInput())).rejects.toMatchObject({ code: "ProductNotFound" });
  });

  it("rejects a quantity that is not a positive integer", async () => {
    const { adapter } = adapterWith(handler);
    for (const quantity of [0, -1, 1.5]) {
      await expect(adapter.createOrder(orderInput({ quantity }))).rejects.toMatchObject({ code: "ValidationError" });
    }
  });

  it("surfaces Shopify's userErrors as an AdapterError", async () => {
    const { adapter } = adapterWith((body) =>
      body.query.includes("orderCreate") ? { data: { orderCreate: { userErrors: [{ field: ["order"], message: "Invalid address" }], order: null } } } : variantResponse(),
    );
    await expect(adapter.createOrder(orderInput())).rejects.toMatchObject({ code: "AdapterError", message: expect.stringContaining("Invalid address") });
  });

  it("explains a missing permission", async () => {
    const { adapter } = adapterWith(() => ({ errors: [{ message: "Access denied", extensions: { code: "ACCESS_DENIED" } }] }));
    const error = (await adapter.listProducts().catch((e: unknown) => e)) as VitrineeError;
    expect(error.message).toContain("write_orders");
    expect(error.details["credentialsRejected"]).toBe(true);
  });
  it("creates one order with a line item per line and one sale for their sum (T148)", async () => {
    const seen: { order?: Record<string, unknown> }[] = [];
    const { adapter } = adapterWith((body) => {
      if (body.query.includes("orderCreate")) {
        seen.push(body.variables as never);
        return created;
      }
      const shirtVariant = { ...shirt.variants.nodes[0]!, product: shirt };
      return body.variables["id"] === "gid://shopify/ProductVariant/21"
        ? { data: { shop: { currencyCode: "CLP" }, productVariant: shirtVariant } }
        : variantResponse();
    });
    const order = await adapter.createOrder(orderInput({ lines: [{ productId: "11", quantity: 2 }, { productId: "21", quantity: 1 }] }));
    expect(order.lines).toEqual([
      { productId: "11", sku: "STK-5", quantity: 2 },
      { productId: "21", sku: "POL-M", quantity: 1 },
    ]);
    expect(order.totalLocal).toBe("15690");
    const sent = seen[0]?.order as Record<string, unknown>;
    expect(sent["lineItems"]).toEqual([
      { variantId: "gid://shopify/ProductVariant/11", quantity: 2, priceSet: { shopMoney: { amount: "2850", currencyCode: "CLP" } } },
      { variantId: "gid://shopify/ProductVariant/21", quantity: 1, priceSet: { shopMoney: { amount: "9990", currencyCode: "CLP" } } },
    ]);
    expect(sent["transactions"]).toEqual([{ kind: "SALE", status: "SUCCESS", gateway: "Vitrinee x402", amountSet: { shopMoney: { amount: "15690", currencyCode: "CLP" } } }]);
  });

  it("checks every line's stock before creating anything (T148)", async () => {
    const { adapter, calls } = adapterWith(handler);
    await expect(adapter.createOrder(orderInput({ lines: [{ productId: "11", quantity: 5 }, { productId: "11", quantity: 5 }] }))).rejects.toMatchObject({
      code: "OutOfStock",
      details: { requested: 10 },
    });
    expect(calls.some((c) => c.body.includes("orderCreate"))).toBe(false);
  });

  describe("the buyer's consent (T149, VT-47)", () => {
    const sentOrder = async (buyer: CreateOrderInput["buyer"]) => {
      const seen: { order?: Record<string, unknown> }[] = [];
      const { adapter } = adapterWith((body) => {
        if (body.query.includes("orderCreate")) seen.push(body.variables as never);
        return handler(body);
      });
      await adapter.createOrder(orderInput({ buyer }));
      return seen[0]?.order as Record<string, unknown>;
    };
    const consentAttributes = (order: Record<string, unknown>) =>
      (order["customAttributes"] as { key: string; value: string }[]).filter((attribute) => attribute.key.startsWith("ucp_consent_"));

    it("is offered", () => {
      expect(new ShopifyStoreAdapter({ credentials: CREDENTIALS }).recordsBuyerConsent).toBe(true);
    });

    it("takes a yes to marketing to the order's own field, with the buyer's email", async () => {
      const order = await sentOrder({ stellarAccount: "GAGENT", email: "ana@example.com", consent: { marketing: true } });
      expect(order["buyerAcceptsMarketing"]).toBe(true);
      expect(order["email"]).toBe("ana@example.com");
    });

    it("takes a no to marketing too", async () => {
      expect((await sentOrder({ stellarAccount: "GAGENT", email: "ana@example.com", consent: { marketing: false } }))["buyerAcceptsMarketing"]).toBe(false);
    });

    it("never says yes for the placeholder email it makes up, nor a no the buyer did not say", async () => {
      const order = await sentOrder({ stellarAccount: "GAGENT", consent: { marketing: true } });
      expect(order["email"]).toMatch(/@agent\.vitrinee\.test$/);
      expect(order).not.toHaveProperty("buyerAcceptsMarketing");
    });

    it("leaves the field out when the buyer did not decide", async () => {
      expect(await sentOrder({ stellarAccount: "GAGENT", email: "ana@example.com" })).not.toHaveProperty("buyerAcceptsMarketing");
      expect(await sentOrder({ stellarAccount: "GAGENT", email: "ana@example.com", consent: { analytics: true } })).not.toHaveProperty("buyerAcceptsMarketing");
    });

    it("writes the decisions Shopify has no field for as attributes the merchant reads on the order", async () => {
      const order = await sentOrder({ stellarAccount: "GAGENT", email: "ana@example.com", consent: { marketing: true, analytics: false, preferences: true, sale_or_sharing: false } });
      expect(consentAttributes(order)).toEqual([
        { key: "ucp_consent_analytics", value: "denied" },
        { key: "ucp_consent_preferences", value: "granted" },
        { key: "ucp_consent_sale_or_sharing", value: "denied" },
      ]);
      // The settlement's attributes are still all there.
      expect(JSON.stringify(order["customAttributes"])).toContain("abc123");
    });

    it("writes none when the buyer decided nothing", async () => {
      expect(consentAttributes(await sentOrder({ stellarAccount: "GAGENT" }))).toEqual([]);
    });
  });
});

describe("getOrder", () => {
  it("reads the settlement back from the order's attributes", async () => {
    const { adapter } = adapterWith(() => ({
      data: {
        order: {
          id: "gid://shopify/Order/555",
          createdAt: "2026-09-27T10:00:00Z",
          cancelledAt: null,
          displayFinancialStatus: "PAID",
          totalPriceSet: { shopMoney: { amount: "5700.00", currencyCode: "CLP" } },
          customAttributes: [
            { key: "vitrinee_reference", value: "vtr_001" },
            { key: "x402_tx", value: "abc123" },
            { key: "x402_network", value: "stellar:testnet" },
            { key: "x402_payer", value: "GAGENT" },
          ],
          lineItems: { nodes: [{ quantity: 2, sku: "STK-5", variant: { id: "gid://shopify/ProductVariant/11" } }] },
        },
      },
    }));
    const order = await adapter.getOrder("555");
    expect(order).toMatchObject({ status: "paid", reference: "vtr_001", lines: [{ productId: "11", sku: "STK-5", quantity: 2 }], totalLocal: "5700" });
    expect(order?.paymentRef).toMatchObject({ txHash: "abc123", network: "stellar:testnet", payerAccount: "GAGENT" });
  });

  it("reads every line of an order, and which lines each parcel carried (T148)", async () => {
    const { adapter, calls } = adapterWith(() => ({
      data: {
        order: {
          id: "gid://shopify/Order/556",
          displayFinancialStatus: "PAID",
          displayFulfillmentStatus: "PARTIALLY_FULFILLED",
          lineItems: {
            nodes: [
              { quantity: 2, sku: "STK-5", variant: { id: "gid://shopify/ProductVariant/11" } },
              { quantity: 1, sku: "POL-M", variant: { id: "gid://shopify/ProductVariant/21" } },
            ],
          },
          fulfillments: [
            {
              id: "gid://shopify/Fulfillment/12",
              createdAt: "2026-10-06T12:00:00Z",
              status: "SUCCESS",
              trackingInfo: [],
              fulfillmentLineItems: { nodes: [{ quantity: 2, lineItem: { variant: { id: "gid://shopify/ProductVariant/11" } } }] },
            },
          ],
        },
      },
    }));
    const order = await adapter.getOrder("556");
    expect(order?.lines).toEqual([
      { productId: "11", sku: "STK-5", quantity: 2 },
      { productId: "21", sku: "POL-M", quantity: 1 },
    ]);
    expect(order?.shipments).toEqual([{ id: "12", shippedAt: "2026-10-06T12:00:00Z", lines: [{ productId: "11", quantity: 2 }] }]);
    expect(calls.find((c) => c.url.includes("graphql"))?.body).toContain("fulfillmentLineItems(first: 10)");
  });

  it("answers null for a missing order and for an id that is not numeric", async () => {
    const { adapter, calls } = adapterWith(() => ({ data: { order: null } }));
    expect(await adapter.getOrder("999")).toBeNull();
    expect(await adapter.getOrder("../etc")).toBeNull();
    expect(calls.filter((c) => c.url.includes("graphql"))).toHaveLength(1);
  });

  it("reports each successful fulfillment as a shipment, with its tracking, and none before one exists (T147)", async () => {
    const { adapter, calls } = adapterWith(() => ({
      data: {
        order: {
          id: "gid://shopify/Order/777",
          displayFinancialStatus: "PAID",
          displayFulfillmentStatus: "PARTIALLY_FULFILLED",
          fulfillments: [
            { id: "gid://shopify/Fulfillment/9", createdAt: "2026-10-05T12:00:00Z", status: "SUCCESS", trackingInfo: [{ number: "CX123", url: "https://track.example/CX123", company: "Chilexpress" }] },
            { id: "gid://shopify/Fulfillment/10", createdAt: "2026-10-05T13:00:00Z", status: "CANCELLED", trackingInfo: [] },
            { id: "gid://shopify/Fulfillment/11", createdAt: "2026-10-05T14:00:00Z", status: "SUCCESS", trackingInfo: [] },
          ],
        },
      },
    }));
    const order = await adapter.getOrder("777");
    expect(order?.shipments).toEqual([
      { id: "9", shippedAt: "2026-10-05T12:00:00Z", trackingNumber: "CX123", trackingUrl: "https://track.example/CX123", carrier: "Chilexpress" },
      { id: "11", shippedAt: "2026-10-05T14:00:00Z" },
    ]);
    expect(order?.fulfillmentStatus).toBe("partial");
    expect(calls.find((c) => c.url.includes("graphql"))?.body).toContain("fulfillments(first: 10)");
    expect(adapter.reportsShipments).toBe(true);
    const none = adapterWith(() => ({ data: { order: { id: "gid://shopify/Order/778", displayFinancialStatus: "PAID", fulfillments: [] } } }));
    expect(await none.adapter.getOrder("778")).toMatchObject({ shipments: [], fulfillmentStatus: "unfulfilled" });
  });

  it("reports a cancelled order as canceled", async () => {
    const { adapter } = adapterWith(() => ({ data: { order: { id: "gid://shopify/Order/1", cancelledAt: "2026-09-27T00:00:00Z", displayFinancialStatus: "REFUNDED" } } }));
    expect((await adapter.getOrder("1"))?.status).toBe("canceled");
  });
});
