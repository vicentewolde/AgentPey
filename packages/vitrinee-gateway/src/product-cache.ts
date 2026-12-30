import type { Product, StoreAdapter } from "@vitrinee/adapters";

/** How long a product read is reused. Short on purpose: stock and price must stay close to the platform's. */
export const PRODUCT_CACHE_TTL_MS = 5_000;
/** The most products kept: a flood of distinct ids cannot grow the cache without bound. */
const MAX_ENTRIES = 500;

/**
 * Wraps an adapter so one purchase reads each product once (REVISION-29DIC VIT-01, VIT-06). The 402 challenge,
 * the price the facilitator settles and the quote the order is built from used to be three reads, so a price
 * change between them settled one amount and quoted another, and an anonymous flood spent the merchant's API quota.
 *
 * Only `getProduct` is cached, and only for a few seconds; a created order forgets the product it sold, so the stock
 * the next buyer sees is the platform's. Everything else, `createOrder` included, goes straight to the platform.
 */
export function withProductCache(inner: StoreAdapter, now: () => number = Date.now, ttlMs: number = PRODUCT_CACHE_TTL_MS): StoreAdapter {
  const cache = new Map<string, { at: number; product: Product | null }>();
  const cached: StoreAdapter = {
    get name() {
      return inner.name;
    },
    get reportsShipments() {
      return inner.reportsShipments;
    },
    get recordsBuyerConsent() {
      return inner.recordsBuyerConsent;
    },
    listProducts: () => inner.listProducts(),
    async getProduct(id) {
      const hit = cache.get(id);
      if (hit !== undefined && now() - hit.at < ttlMs) return hit.product;
      const product = await inner.getProduct(id);
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
      cache.set(id, { at: now(), product });
      return product;
    },
    async createOrder(input) {
      try {
        return await inner.createOrder(input);
      } finally {
        for (const line of input.lines) cache.delete(line.productId);
      }
    },
    getOrder: (id) => inner.getOrder(id),
  };
  if (inner.findOrderByReference !== undefined) cached.findOrderByReference = (reference) => inner.findOrderByReference!(reference);
  return cached;
}
