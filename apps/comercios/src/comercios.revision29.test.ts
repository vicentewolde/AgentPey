/**
 * REVISION-29DIC tests for `apps/comercios` (COM-03, COM-10, COM-11). Pure functions and injected resolvers only:
 * no DNS, no network, no database.
 *
 * `it(...)` = a finding that is real today; the test asserts the CORRECT behaviour and flips when fixed.
 */
import { describe, expect, it } from "vitest";

import { fromProductPage, fromWooCommerce } from "./ingest/platforms.js";
import { emailOnDomain } from "./permisos.js";
import { handleMcp, type AgentDeps } from "./agente.js";
import { createFetcher } from "./http.js";
import { BodyError, MAX_MCP_BATCH, measuredTotal, mcpMessages, readJsonBody, requestOrigin, WindowLimiter } from "./intake.js";
import { productUrlsFromSitemaps } from "./ingest/index.js";
import { ConfigError, postgresSsl } from "./pg-ssl.js";
import { QuickLimits, assertPublicHost, BadUrl } from "./rapido.js";
import type { Store } from "./model.js";

const refuses = (address: string): Promise<unknown> => assertPublicHost("tienda.example", async () => [{ address }]).then(
  () => "accepted",
  (error: unknown) => (error instanceof BadUrl ? "refused" : `other:${String(error)}`),
);

/** Addresses the public internet never routes to, and the regex list already refuses. */
const REFUSED_TODAY = [
  "10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "0.0.0.0", "100.64.0.1", "100.127.255.255",
  "::1", "fc00::1", "fd12::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "::ffff:192.168.0.1", "::ffff:169.254.169.254",
];

/** Real gaps today (REVISION-29DIC COM-03). */
const GAPS = [
  "::ffff:7f00:1", "::ffff:a00:1", "::ffff:172.16.0.1", "::ffff:100.64.0.1", "::", "192.0.0.1", "198.18.0.1", "198.19.255.255",
  "224.0.0.1", "255.255.255.255", "ff02::1", "fec0::1", "::ffff:0.0.0.0",
];

describe("COM-03: assertPublicHost private ranges", () => {
  it.each(REFUSED_TODAY)("refuses %s", async (address) => {
    expect(await refuses(address)).toBe("refused");
  });

  it.each(GAPS)("refuses %s (REVISION-29DIC COM-03)", async (address) => {
    expect(await refuses(address)).toBe("refused");
  });

  it("accepts a public address and refuses when ANY answer is private (good invariant)", async () => {
    expect(await refuses("93.184.216.34")).toBe("accepted");
    await expect(assertPublicHost("t.example", async () => [{ address: "93.184.216.34" }, { address: "10.0.0.1" }])).rejects.toThrow(BadUrl);
  });
});

describe("COM-10: product URLs must be http(s) before they are published as href", () => {
  const jsonLd = (url: string): string =>
    `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "Zapato", url, offers: { price: "1000" } })}</script>`;

  it("a JSON-LD product with a javascript: url is dropped or its url replaced (REVISION-29DIC COM-10)", () => {
    const product = fromProductPage("s", "https://tienda.example/p/1", jsonLd("javascript:alert(document.cookie)"));
    expect(product?.url.toLowerCase().startsWith("javascript:") ?? false).toBe(false);
  });

  it("a WooCommerce permalink with a javascript: scheme is not kept (REVISION-29DIC COM-10)", () => {
    const product = fromWooCommerce("s", { id: 1, name: "x", permalink: "javascript:alert(1)", prices: { price: "1000", currency_minor_unit: 0 } });
    expect(product.url.toLowerCase().startsWith("javascript:")).toBe(false);
  });

  it("an ordinary https product url is preserved (good invariant)", () => {
    const product = fromProductPage("s", "https://tienda.example/p/1", jsonLd("https://tienda.example/p/1"));
    expect(product?.url).toBe("https://tienda.example/p/1");
  });
});

describe("COM-11: emailOnDomain", () => {
  it("a mailbox on a broader parent domain does not count as the store's own domain (REVISION-29DIC COM-11)", () => {
    expect(emailOnDomain("x@myshopify.com", "marca.myshopify.com")).toBe(false);
  });

  it("the store's own domain and its subdomains do count, other domains do not (good invariant)", () => {
    expect(emailOnDomain("ventas@mitienda.cl", "mitienda.cl")).toBe(true);
    expect(emailOnDomain("ventas@tienda.mitienda.cl", "mitienda.cl")).toBe(true);
    expect(emailOnDomain("ventas@otra.cl", "mitienda.cl")).toBe(false);
    expect(emailOnDomain("ventas@mitienda.cl.evil.test", "mitienda.cl")).toBe(false);
  });
});

describe("COM-02: the public diagnostic never requests a non-public host", () => {
  const guard = (u: URL): Promise<void> => assertPublicHost(u.hostname, async (h) => [{ address: h === "tienda.example" ? "93.184.216.34" : h.replace(/^\[|\]$/g, "") }]);
  const fakeFetch = (routes: Record<string, () => Response>, seen: string[]): typeof globalThis.fetch =>
    (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      const route = routes[url];
      return route === undefined ? new Response("", { status: 404 }) : route();
    }) as typeof globalThis.fetch;

  it("a 302 to the cloud metadata address is refused before it is requested", async () => {
    const seen: string[] = [];
    const fetcher = createFetcher({
      respectRobots: false, delayMs: 0, sleep: async () => {}, guardUrl: guard,
      fetch: fakeFetch({ "https://tienda.example/": () => new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }) }, seen),
    });
    await expect(fetcher.text("https://tienda.example/")).rejects.toThrow(BadUrl);
    expect(seen).toEqual(["https://tienda.example/"]);
  });

  it("a redirect to another public page is still followed", async () => {
    const seen: string[] = [];
    const fetcher = createFetcher({
      respectRobots: false, delayMs: 0, sleep: async () => {}, guardUrl: guard,
      fetch: fakeFetch({
        "https://tienda.example/": () => new Response("", { status: 301, headers: { location: "/home" } }),
        "https://tienda.example/home": () => new Response("hola", { status: 200 }),
      }, seen),
    });
    expect((await fetcher.text("https://tienda.example/")).body).toBe("hola");
  });

  it("a redirect loop ends instead of spinning", async () => {
    const fetcher = createFetcher({
      respectRobots: false, delayMs: 0, sleep: async () => {}, maxRedirects: 3,
      fetch: (async () => new Response("", { status: 302, headers: { location: "/again" } })) as typeof globalThis.fetch,
    });
    await expect(fetcher.text("https://tienda.example/")).rejects.toThrow(/too many redirects/);
  });

  it("robots.txt and sitemap indexes naming other hosts are never requested", async () => {
    const seen: string[] = [];
    const store: Store = { id: "t", name: "T", origin: "https://tienda.example", platform: "propia", rubro: "x", source: "black-friday", sellsOnline: true };
    const fetcher = createFetcher({
      respectRobots: false, delayMs: 0, sleep: async () => {},
      fetch: fakeFetch({
        "https://tienda.example/robots.txt": () => new Response("Sitemap: http://10.0.0.1/sitemap.xml\n", { status: 200 }),
        "https://tienda.example/sitemap.xml": () =>
          new Response("<sitemapindex><sitemap><loc>http://169.254.169.254/x.xml</loc></sitemap><sitemap><loc>https://tienda.example/sitemap_products_1.xml</loc></sitemap></sitemapindex>", { status: 200 }),
        "https://tienda.example/sitemap_products_1.xml": () => new Response("<urlset><url><loc>https://tienda.example/p/1</loc></url></urlset>", { status: 200 }),
      }, seen),
    });
    const urls = await productUrlsFromSitemaps(store, fetcher, []);
    expect(urls).toEqual(["https://tienda.example/p/1"]);
    expect(seen.some((u) => u.includes("10.0.0.1") || u.includes("169.254"))).toBe(false);
  });
});

describe("COM-04: the measurement beacon refuses absurd totals", () => {
  it("accepts whole CLP amounts and rounds fractions", () => {
    expect(measuredTotal(19990)).toBe(19990);
    expect(measuredTotal("19990.4")).toBe(19990);
    expect(measuredTotal(0)).toBe(0);
  });

  it.each([1e300, Infinity, -Infinity, NaN, -1, 100_000_001, "abc", "", null, undefined, {}])("refuses %s", (raw) => {
    expect(measuredTotal(raw)).toBeUndefined();
  });
});

describe("COM-06: POST /mcp is bounded", () => {
  it("a batch over the cap, and an empty one, are refused with a 400", () => {
    expect(() => mcpMessages(Array.from({ length: MAX_MCP_BATCH + 1 }, () => ({})))).toThrow(BodyError);
    expect(() => mcpMessages([])).toThrow(BodyError);
    expect(mcpMessages(Array.from({ length: MAX_MCP_BATCH }, () => ({})))).toHaveLength(MAX_MCP_BATCH);
    expect(mcpMessages({ jsonrpc: "2.0" })).toHaveLength(1);
  });

  it("handleMcp answers null, numbers and arrays as invalid requests instead of throwing", () => {
    const deps = {} as AgentDeps;
    for (const bad of [null, 5, "x", [1]]) {
      expect(handleMcp(deps, bad as never)).toMatchObject({ error: { code: -32600 } });
    }
  });
});

describe("COM-07: Postgres TLS", () => {
  it("verifies the certificate when a CA is configured", () => {
    expect(postgresSsl("postgres://db.example/x", { POSTGRES_CA_CERT: "CA" })).toEqual({ ca: "CA", rejectUnauthorized: true });
  });
  it("keeps encrypted-but-unverified without a CA, and refuses to start when the CA is required but missing", () => {
    expect(postgresSsl("postgres://db.example/x", {})).toEqual({ rejectUnauthorized: false });
    expect(() => postgresSsl("postgres://db.example/x", { POSTGRES_REQUIRE_CA: "1" })).toThrow(ConfigError);
  });
  it("local databases get no TLS", () => {
    expect(postgresSsl("postgres://localhost/x", {})).toBeUndefined();
  });
});

describe("COM-12: the limiters do not grow without bound", () => {
  it("WindowLimiter counts per key, and never holds more than maxKeys", () => {
    const limiter = new WindowLimiter(2, 1000, 50);
    expect([limiter.take("a", 0), limiter.take("a", 1), limiter.take("a", 2)]).toEqual([true, true, false]);
    expect(limiter.take("a", 2000)).toBe(true);
    for (let i = 0; i < 500; i++) limiter.take(`ip${i}`, 3000);
    expect(limiter.size).toBeLessThanOrEqual(50);
  });

  it("QuickLimits forgets addresses from earlier days when a new day starts", () => {
    const limits = new QuickLimits(3, 1000);
    const day = 86_400_000;
    for (let i = 0; i < 20; i++) limits.take(`ip${i}`, i);
    limits.take("later", 3 * day);
    expect((limits as unknown as { byIp: Map<string, number[]> }).byIp.size).toBe(1);
  });
});

describe("COM-13: absolute links use a trustworthy origin", () => {
  it("a configured public origin wins over the Host header", () => {
    expect(requestOrigin({ host: "evil.example" }, "127.0.0.1:3100", "https://agentpey.com/")).toBe("https://agentpey.com");
  });
  it("a Host header that does not look like a host is ignored", () => {
    expect(requestOrigin({ host: "a.example/<script>" }, "127.0.0.1:3100")).toBe("http://127.0.0.1:3100");
    expect(requestOrigin({ host: "panel.agentpey.com", "x-forwarded-proto": "https" }, "x")).toBe("https://panel.agentpey.com");
  });
});

describe("COM-14: request bodies fail with typed errors", () => {
  async function* chunks(...parts: Buffer[]): AsyncGenerator<Buffer> {
    for (const part of parts) yield part;
  }
  it("invalid JSON is a 400 and an oversized body a 413", async () => {
    await expect(readJsonBody(chunks(Buffer.from("{")), 100)).rejects.toMatchObject({ status: 400 });
    await expect(readJsonBody(chunks(Buffer.from("x".repeat(101))), 100)).rejects.toMatchObject({ status: 413 });
  });
  it("counts bytes, not characters, and keeps a multibyte character split across chunks intact", async () => {
    const bytes = Buffer.from(JSON.stringify({ n: "ñ" }));
    const cut = bytes.indexOf(0xc3) + 1;
    expect(await readJsonBody(chunks(bytes.subarray(0, cut), bytes.subarray(cut)), 100)).toEqual({ n: "ñ" });
    await expect(readJsonBody(chunks(Buffer.from(JSON.stringify({ n: "ñ".repeat(30) }))), 40)).rejects.toMatchObject({ status: 413 });
    expect(await readJsonBody(chunks(), 10)).toEqual({});
  });
});
