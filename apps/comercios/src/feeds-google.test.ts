import { describe, expect, it } from "vitest";

import { googleFeed, googleItemId, toGoogleItem } from "./feeds.js";
import type { Product, Store } from "./model.js";

const store: Store = { id: "t", name: "Tienda T & Cía", origin: "https://t.cl", platform: "shopify", rubro: "audio", source: "piloto", sellsOnline: true };

const base: Product = {
  storeId: "t", id: "1", title: "Audífonos <inalámbricos> & cancelación", description: "Buenos audífonos.", url: "https://t.cl/products/a?x=1&y=2",
  images: ["https://t.cl/a.jpg", "https://t.cl/b.jpg"], price: 39990, compareAtPrice: 49990, available: true, brand: "Sony", sku: "A1", gtin: "4006381333931",
  category: "Audio > Audífonos", tags: [], attributes: {}, variants: [],
};

describe("Google Merchant Center feed", () => {
  it("writes an escaped RSS item with the g: fields, sale price and identifiers", () => {
    const { item, problems } = toGoogleItem(base);
    expect(problems.filter((p) => p.level === "rechazo")).toEqual([]);
    expect(item).toContain("<g:title>Audífonos &lt;inalámbricos&gt; &amp; cancelación</g:title>");
    expect(item).toContain("<g:link>https://t.cl/products/a?x=1&amp;y=2</g:link>");
    expect(item).toContain("<g:price>49990.00 CLP</g:price><g:sale_price>39990.00 CLP</g:sale_price>");
    expect(item).toContain("<g:availability>in_stock</g:availability>");
    expect(item).toContain("<g:additional_image_link>https://t.cl/b.jpg</g:additional_image_link>");
    expect(item).toContain("<g:condition>new</g:condition><g:brand>Sony</g:brand><g:gtin>4006381333931</g:gtin>");
  });

  it("leaves out products Google would reject and counts them", () => {
    const feed = googleFeed(store, [base, { ...base, id: "2", price: undefined }, { ...base, id: "3", available: undefined }]);
    expect(feed.rejected).toBe(2);
    expect(feed.xml.match(/<item>/g)).toHaveLength(1);
    expect(feed.xml).toContain('xmlns:g="http://base.google.com/ns/1.0"');
    expect(feed.xml).toContain("<title>Tienda T &amp; Cía</title>");
  });

  it("keeps ids within 50 characters, stable", () => {
    const long = "/productos/" + "a".repeat(80);
    expect(googleItemId({ ...base, id: long })).toHaveLength(42);
    expect(googleItemId({ ...base, id: long })).toBe(googleItemId({ ...base, id: long }));
    expect(googleItemId(base)).toBe("1");
  });
});
