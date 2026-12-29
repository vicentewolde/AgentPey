/**
 * Shopify store adapter (T112, VT-33, VT-34, VT-35).
 *
 * Reads the catalogue and creates paid orders over the Admin GraphQL API. Two
 * things differ from Jumpseller and both are on purpose:
 *
 * - The order is created in **one** call, already `PAID`, with the settlement
 *   recorded as a SALE transaction and as custom attributes (the hash, the
 *   network, the payer). There is no second "annotate" step that could fail
 *   after the buyer has paid.
 * - Only the store's own currency is accepted: the adapter asks Shopify for
 *   it once and refuses to sell if it is not the one the gateway prices in.
 */
import { VitrineeError, currencyDecimals } from "@vitrinee/core";

import { MAX_ORDER_LINES, assertOrderLines, lineUnitPriceLocal, orderTotalLocal, platformLines, resolveOrderLines } from "../lines.js";
import type { CreateOrderInput, PlatformOrder, Product, StoreAdapter } from "../types.js";
import { ShopifyClient, ShopifyGraphqlError, ShopifyHttpError } from "./client.js";
import type { ShopifyClientOptions, ShopifyCredentials } from "./client.js";
import type { ShopifyProductNode, ShopifyVariantNode } from "./map.js";
import { exactDecimal, isSellable, numericId, orderGid, toProduct, variantGid } from "./map.js";

export { ShopifyClient, ShopifyGraphqlError, ShopifyHttpError, isShopifyShopHost, SHOPIFY_API_VERSION } from "./client.js";
export type { ShopifyCredentials } from "./client.js";

const PAGE_SIZE = 50;
/** More pages than this means something is wrong, not that the store is big. */
const MAX_PAGES = 20;

const PRODUCT_FIELDS = `
  id title status description
  media(first: 5) { nodes { ... on MediaImage { image { url } } } }
`;
const VARIANT_FIELDS = `id title sku price inventoryQuantity inventoryItem { tracked }`;

const LIST_QUERY = `
  query Catalogue($cursor: String) {
    shop { currencyCode }
    products(first: ${PAGE_SIZE}, after: $cursor, query: "status:active") {
      pageInfo { hasNextPage endCursor }
      nodes { ${PRODUCT_FIELDS} variants(first: 100) { nodes { ${VARIANT_FIELDS} } } }
    }
  }
`;

const VARIANT_QUERY = `
  query Variant($id: ID!) {
    shop { currencyCode }
    productVariant(id: $id) { ${VARIANT_FIELDS} product { ${PRODUCT_FIELDS} } }
  }
`;

const CREATE_ORDER = `
  mutation OrderCreate($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
    orderCreate(order: $order, options: $options) {
      userErrors { field message }
      order { id createdAt }
    }
  }
`;

const ORDER_QUERY = `
  query Order($id: ID!) {
    order(id: $id) {
      id createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus
      currencyCode
      fulfillments(first: 10) {
        id createdAt status trackingInfo(first: 1) { number url company }
        fulfillmentLineItems(first: ${MAX_ORDER_LINES}) { nodes { quantity lineItem { variant { id } } } }
      }
      totalPriceSet { shopMoney { amount currencyCode } }
      customAttributes { key value }
      lineItems(first: ${MAX_ORDER_LINES}) { nodes { quantity sku variant { id } } }
    }
  }
`;

const ORDERS_BY_TAG_QUERY = `
  query OrderByTag($query: String!) {
    orders(first: 1, query: $query) { nodes { id } }
  }
`;

/** The tag that lets the order of a reference be found again. Shopify tags are at most 255 characters. */
const referenceTag = (reference: string): string => `vitrinee-ref-${reference}`.slice(0, 255);

interface OrdersByTagResponse {
  orders: { nodes: { id: string }[] };
}

interface ProductsResponse {
  shop: { currencyCode: string };
  products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ShopifyProductNode[] };
}
interface VariantResponse {
  shop: { currencyCode: string };
  productVariant: (ShopifyVariantNode & { product: ShopifyProductNode }) | null;
}
interface OrderCreateResponse {
  orderCreate: { userErrors: { field?: string[] | null; message: string }[]; order: { id: string; createdAt?: string } | null };
}
interface OrderResponse {
  order: {
    id: string;
    createdAt?: string;
    cancelledAt?: string | null;
    displayFinancialStatus?: string | null;
    displayFulfillmentStatus?: string | null;
    currencyCode?: string;
    totalPriceSet?: { shopMoney: { amount: string; currencyCode: string } };
    customAttributes?: { key: string; value?: string | null }[];
    lineItems?: { nodes: { quantity?: number; sku?: string | null; variant?: { id: string } | null }[] };
    fulfillments?: {
      id: string;
      createdAt: string;
      status?: string | null;
      trackingInfo?: { number?: string | null; url?: string | null; company?: string | null }[];
      fulfillmentLineItems?: { nodes: { quantity?: number; lineItem?: { variant?: { id: string } | null } | null }[] };
    }[];
  } | null;
}

export interface ShopifyAdapterOptions extends Omit<ShopifyClientOptions, "credentials"> {
  credentials: ShopifyCredentials;
  /** The store's own currency. Must match the gateway's; CLP for this demo. */
  currency?: string;
  /** What the order records as its shipping method (the gateway declares its own, like VT-16). */
  shippingMethodName?: string;
  onWarning?: (message: string, details: Record<string, unknown>) => void;
}

/**
 * The buyer's decisions Shopify has no field for (T149, VT-47): analytics, preferences and the sale or sharing of
 * their data. They go on the order as attributes, which the merchant sees under "Additional details", so the store
 * that has to honour them knows them. Marketing has its own field.
 */
function consentAttributes(input: CreateOrderInput): { key: string; value: string }[] {
  const consent = input.buyer.consent ?? {};
  return (["analytics", "preferences", "sale_or_sharing"] as const).flatMap((purpose) => {
    const granted = consent[purpose];
    return granted === undefined ? [] : [{ key: `ucp_consent_${purpose}`, value: granted ? "granted" : "denied" }];
  });
}

export class ShopifyStoreAdapter implements StoreAdapter {
  readonly name = "shopify";
  readonly reportsShipments = true;
  /** Marketing in the order's own field, the other purposes as attributes the merchant reads on the order (T149, VT-47). */
  readonly recordsBuyerConsent = true;

  private readonly client: ShopifyClient;
  private readonly currency: string;
  private readonly shippingMethodName: string;
  private readonly onWarning: (message: string, details: Record<string, unknown>) => void;

  constructor(options: ShopifyAdapterOptions) {
    const { currency, shippingMethodName, onWarning, ...clientOptions } = options;
    this.client = new ShopifyClient(clientOptions);
    this.currency = currency ?? "CLP";
    this.shippingMethodName = shippingMethodName ?? "Vitrinee x402";
    this.onWarning = onWarning ?? (() => {});
  }

  async listProducts(): Promise<Product[]> {
    const products: Product[] = [];
    let cursor: string | null = null;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const data: ProductsResponse = await this.call<ProductsResponse>(LIST_QUERY, { cursor });
      this.assertCurrency(data.shop.currencyCode);
      for (const product of data.products.nodes) {
        for (const variant of product.variants?.nodes ?? []) {
          if (isSellable(product, variant)) products.push(toProduct(product, variant, this.currency));
        }
      }
      if (!data.products.pageInfo.hasNextPage || data.products.pageInfo.endCursor === null) break;
      cursor = data.products.pageInfo.endCursor;
    }
    // A SKU shared by several variants does not say which one an agent means,
    // so none of them is published (VT-32).
    const count = new Map<string, number>();
    for (const product of products) count.set(product.sku, (count.get(product.sku) ?? 0) + 1);
    const repeated = [...count].filter(([, n]) => n > 1).map(([sku]) => sku);
    if (repeated.length > 0) this.onWarning("products sharing a SKU were left out of the catalogue", { skus: repeated });
    return products.filter((product) => count.get(product.sku) === 1);
  }

  async getProduct(id: string): Promise<Product | null> {
    if (!/^\d+$/.test(id)) return null;
    const data = await this.call<VariantResponse>(VARIANT_QUERY, { id: variantGid(id) });
    this.assertCurrency(data.shop.currencyCode);
    const variant = data.productVariant;
    if (variant === null || !isSellable(variant.product, variant)) return null;
    return toProduct(variant.product, variant, this.currency);
  }

  async createOrder(input: CreateOrderInput): Promise<PlatformOrder> {
    // A retry after a lost response must not make a second order (VIT-02): the money is already taken.
    assertOrderLines(input.lines);
    const existing = await this.findOrderByReference(input.reference);
    if (existing !== null) return existing;
        const products = await resolveOrderLines(input.lines, (id) => this.getProduct(id));
    const totalLocal = orderTotalLocal(input.lines, products, this.currency);
    const money = (amount: string) => ({ shopMoney: { amount, currencyCode: this.currency } });
    const pay = input.paymentRef;
    const note = [`Vitrinee ${input.reference}`, `x402 ${pay.network}`, `tx ${pay.txHash}`, `payer ${pay.payerAccount}`].join(" · ");

    const shipping = this.toAddress(input);
    const data = await this.call<OrderCreateResponse>(CREATE_ORDER, {
      order: {
        currency: this.currency,
        financialStatus: "PAID",
        email: this.email(input),
        ...this.acceptsMarketing(input),
        note,
        tags: ["vitrinee", "x402", referenceTag(input.reference)],
        customAttributes: [
          { key: "vitrinee_reference", value: input.reference },
          { key: "x402_network", value: pay.network },
          { key: "x402_tx", value: pay.txHash },
          { key: "x402_asset", value: pay.asset },
          { key: "x402_amount_atomic", value: pay.amountUSDCAtomic },
          { key: "x402_payer", value: pay.payerAccount },
          ...consentAttributes(input),
        ],
        lineItems: input.lines.map((line) => ({ variantId: variantGid(line.productId), quantity: line.quantity, priceSet: money(lineUnitPriceLocal(line, products.get(line.productId)!)) })),
        transactions: [{ kind: "SALE", status: "SUCCESS", gateway: "Vitrinee x402", amountSet: money(totalLocal) }],
        shippingLines: [{ title: this.shippingMethodName, priceSet: money("0") }],
        shippingAddress: shipping,
        billingAddress: shipping,
      },
      options: { inventoryBehaviour: "DECREMENT_IGNORING_POLICY", sendReceipt: false, sendFulfillmentReceipt: false },
    });

    const { userErrors, order } = data.orderCreate;
    if (userErrors.length > 0 || order === null) {
      throw new VitrineeError(
        "AdapterError",
        `Shopify refused the order: ${userErrors.map((e) => e.message).join("; ") || "no order returned"}`,
        { details: { userErrors: userErrors.map((e) => ({ field: e.field ?? [], message: e.message })) } },
      );
    }

    const platformOrderId = numericId(order.id);
    return {
      platformOrderId,
      platform: this.name,
      status: "paid",
      reference: input.reference,
      lines: platformLines(input.lines, products),
      totalLocal,
      currency: this.currency,
      paymentRef: structuredClone(input.paymentRef),
      buyer: structuredClone(input.buyer),
      createdAt: order.createdAt ?? new Date().toISOString(),
      adminUrl: `https://admin.shopify.com/store/${this.client.handle}/orders/${platformOrderId}`,
    };
  }

  /** The order tagged with this reference, if any: `createOrder` tags every order it makes. */
  async findOrderByReference(reference: string): Promise<PlatformOrder | null> {
    const data = await this.call<OrdersByTagResponse>(ORDERS_BY_TAG_QUERY, { query: `tag:${referenceTag(reference)}` });
    const found = data.orders.nodes[0];
    return found === undefined ? null : this.getOrder(numericId(found.id));
  }

  async getOrder(platformOrderId: string): Promise<PlatformOrder | null> {
    if (!/^\d+$/.test(platformOrderId)) return null;
    const { order } = await this.call<OrderResponse>(ORDER_QUERY, { id: orderGid(platformOrderId) });
    if (order === null) return null;
    const attrs = new Map((order.customAttributes ?? []).map((a) => [a.key, a.value ?? ""]));
    const money = order.totalPriceSet?.shopMoney;
    const currency = money?.currencyCode ?? order.currencyCode ?? this.currency;
    return {
      platformOrderId,
      platform: this.name,
      status: order.cancelledAt ? "canceled" : order.displayFinancialStatus === "PAID" ? "paid" : "pending",
      reference: attrs.get("vitrinee_reference") ?? "",
      lines: (order.lineItems?.nodes ?? []).map((line) => ({
        productId: line.variant?.id === undefined ? "" : numericId(line.variant.id),
        sku: line.sku ?? "",
        quantity: line.quantity ?? 0,
      })),
      totalLocal: money === undefined ? "0" : exactDecimal(money.amount, currencyDecimals(currency), "total"),
      currency,
      paymentRef: {
        txHash: attrs.get("x402_tx") ?? "",
        network: attrs.get("x402_network") ?? "",
        asset: attrs.get("x402_asset") ?? "",
        amountUSDCAtomic: attrs.get("x402_amount_atomic") ?? "",
        payerAccount: attrs.get("x402_payer") ?? "",
      },
      buyer: { stellarAccount: attrs.get("x402_payer") ?? "" },
      createdAt: order.createdAt ?? "",
      adminUrl: `https://admin.shopify.com/store/${this.client.handle}/orders/${platformOrderId}`,
      fulfillmentStatus: order.displayFulfillmentStatus === "FULFILLED" ? "fulfilled" : order.displayFulfillmentStatus === "PARTIALLY_FULFILLED" ? "partial" : "unfulfilled",
      // A fulfillment the merchant created in the admin is a parcel that left (T147); a cancelled or failed one is not.
      shipments: (order.fulfillments ?? [])
        .filter((f) => f.status === "SUCCESS")
        .map((f) => {
          const tracking = f.trackingInfo?.[0];
          // Which lines went in this parcel (T148); a fulfillment that names none says nothing about them.
          const lines = (f.fulfillmentLineItems?.nodes ?? []).flatMap((node) =>
            node.lineItem?.variant?.id === undefined || node.quantity === undefined || node.quantity <= 0 ? [] : [{ productId: numericId(node.lineItem.variant.id), quantity: node.quantity }],
          );
          return {
            id: numericId(f.id),
            ...(lines.length === 0 ? {} : { lines }),
            shippedAt: f.createdAt,
            ...(tracking?.number ? { trackingNumber: tracking.number } : {}),
            ...(tracking?.url ? { trackingUrl: tracking.url } : {}),
            ...(tracking?.company ? { carrier: tracking.company } : {}),
          };
        }),
    };
  }

  /**
   * Shopify's own consent field (T149): "Whether the customer consented to receive email updates from the shop". Sent
   * only when the buyer decided. A "yes" needs the buyer's own email, never the placeholder `email` makes up; without
   * one the field is left out rather than recording a "no" the buyer never said (the UCP checkout stops that case first).
   */
  private acceptsMarketing(input: CreateOrderInput): { buyerAcceptsMarketing?: boolean } {
    const marketing = input.buyer.consent?.marketing;
    if (marketing === undefined || (marketing && input.buyer.email === undefined)) return {};
    return { buyerAcceptsMarketing: marketing };
  }

  private email(input: CreateOrderInput): string {
    return input.buyer.email ?? `${input.paymentRef.payerAccount.slice(0, 12).toLowerCase()}@agent.vitrinee.test`;
  }

  private toAddress(input: CreateOrderInput): Record<string, string> {
    const shipping = input.buyer.shipping;
    const [first, ...rest] = (shipping?.name ?? "Agente Vitrinee").split(" ");
    return {
      firstName: first ?? "Agente",
      lastName: rest.join(" ") || "Vitrinee",
      address1: shipping?.address ?? "-",
      city: shipping?.city ?? "-",
      ...(shipping?.region === undefined || shipping.region === "" ? {} : { province: shipping.region }),
      countryCode: shipping?.country ?? "CL",
    };
  }

  /** Refuses to price a store in a currency other than the one the gateway sells in. */
  private assertCurrency(shopCurrency: string): void {
    if (shopCurrency !== this.currency) {
      throw new VitrineeError(
        "AdapterError",
        `the Shopify store sells in ${shopCurrency} but this merchant is priced in ${this.currency}; change the store's currency in Shopify settings`,
        { details: { shopCurrency, expected: this.currency, credentialsRejected: false } },
      );
    }
  }

  /** Every call goes through here so Shopify's failures become Vitrinee's. */
  private async call<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    try {
      return await this.client.graphql<T>(query, variables);
    } catch (error) {
      if (error instanceof ShopifyHttpError) {
        // 400 on the token exchange is `invalid_client` or `shop_not_permitted`:
        // the id/secret pair, or the app and store not sharing an organization.
        const rejected = error.stage === "token" ? [400, 401, 403, 404].includes(error.status) : [401, 403].includes(error.status);
        throw new VitrineeError(
          "AdapterError",
          rejected
            ? `Shopify rejected the app credentials (${error.apiMessage}). Check the client id and secret, and that the app and the store are in the same organization.`
            : error.message,
          { details: { path: error.path, status: error.status, credentialsRejected: rejected } },
        );
      }
      if (error instanceof ShopifyGraphqlError) {
        if (error.codes.includes("ACCESS_DENIED")) {
          throw new VitrineeError(
            "AdapterError",
            "the Shopify app lacks a permission it needs; give it read_products and write_orders in the Dev Dashboard and release a new version",
            { details: { credentialsRejected: true, codes: error.codes } },
          );
        }
        if (error.codes.includes("THROTTLED")) {
          throw new VitrineeError("AdapterError", "Shopify is throttling this store; try again in a minute", { details: { throttled: true } });
        }
        throw new VitrineeError("AdapterError", error.message, { details: { codes: error.codes } });
      }
      throw error;
    }
  }
}
