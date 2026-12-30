import { describe, expect, it } from "vitest";

import { analyse, BadUrl, productFacts, visiblePrices, canonicalOf, findProductUrl, homeVariants, looksLikeStore, jsonLdNodes, productData, review, robotsBlocks, safeGet, snippetRules, visibleWords, type Fetched, type Get } from "./revision.js";
import { compareBlock, reviewHtml } from "./revision-page.js";

const page = (url: string, body: string, status = 200, ms = 300, headers: Record<string, string> = {}): Fetched => ({ status, url, headers, body, ms });

const words = Array.from({ length: 200 }, (_, i) => `palabra${i % 10}x`).join(" ");
const HOME = `<!doctype html><html><head><title>Tienda Ejemplo | Ropa de montaña</title>
<meta name="description" content="Ropa y equipo de montaña con despacho a todo Chile desde Santiago, cambios gratis en 30 días.">
<link rel="canonical" href="https://tienda.cl/"><meta property="og:site_name" content="Tienda Ejemplo"><meta property="og:image" content="https://cdn.ejemplo.cl/logo.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Tienda Ejemplo"}</script>
</head><body><h1>Ropa de montaña en Chile</h1><p>${words}</p>
<a href="/products/chaqueta-pluma">Chaqueta</a><a href="/pages/despacho">Despacho</a><a href="/pages/cambios">Cambios y devoluciones</a>
<a href="https://wa.me/56900000000">WhatsApp</a><a href="https://www.instagram.com/tiendaejemplo">IG</a></body></html>`;
const PRODUCT = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Chaqueta","description":"Chaqueta de pluma liviana para trekking y montaña, abriga hasta -10 °C y se guarda en su propio bolsillo.","brand":{"@type":"Brand","name":"X"},"offers":{"@type":"Offer","price":"49990","priceCurrency":"CLP","availability":"https://schema.org/InStock"}}]}</script><p>Chaqueta pluma <span>$49.990</span></p>`;

describe("robotsBlocks", () => {
  it("counts only a whole-site Disallow, and the bot's own group wins over *", () => {
    const robots = "User-agent: *\nDisallow: /admin\n\nUser-agent: GPTBot\nUser-agent: CCBot\nDisallow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n";
    expect(robotsBlocks(robots, "GPTBot")).toBe(true);
    expect(robotsBlocks(robots, "CCBot")).toBe(true);
    expect(robotsBlocks(robots, "OAI-SearchBot")).toBe(false);
    expect(robotsBlocks(robots, "PerplexityBot")).toBe(false);
    expect(robotsBlocks("User-agent: *\nDisallow: /\n", "PerplexityBot")).toBe(true);
    expect(robotsBlocks("User-agent: *\nDisallow: /\nAllow: /\n", "PerplexityBot")).toBe(false);
    expect(robotsBlocks("", "Googlebot")).toBe(false);
  });
});

describe("page reading", () => {
  it("finds Product data inside @graph, and in microdata", () => {
    expect(jsonLdNodes(PRODUCT).map((n) => n["@type"])).toEqual(["Product"]);
    expect(productData(PRODUCT)).toEqual({ found: true, price: true, availability: true, brand: true });
    expect(productData('<div itemscope itemtype="https://schema.org/Product"><span itemprop="price">1</span></div>')).toEqual({ found: true, price: true, availability: false, brand: false });
    expect(productData("<p>nada</p>").found).toBe(false);
    expect(jsonLdNodes('<script type="application/ld+json">{roto</script>')).toEqual([]);
  });

  it("counts words outside scripts and finds a product link on the same host", () => {
    expect(visibleWords("<script>var a = 'hola mundo'</script><p>Hola mundo bonito</p>")).toBe(3);
    expect(findProductUrl('<a href="https://otra.cl/products/x">x</a><a href="/products/y">y</a>', "https://www.tienda.cl")).toBe("https://www.tienda.cl/products/y");
    expect(findProductUrl('<a href="/zapatilla-azul/p">z</a>', "https://tienda.cl")).toBe("https://tienda.cl/zapatilla-azul/p");
    expect(findProductUrl('<a href="/blog/post">b</a>', "https://tienda.cl")).toBeUndefined();
  });
});

describe("price and stock an AI reads", () => {
  it("reads prices, currency, stock and description from JSON-LD, and peso amounts from the page", () => {
    expect(productFacts(PRODUCT)).toMatchObject({ name: "Chaqueta", prices: [49990], currency: "CLP", availability: ["InStock"] });
    expect(productFacts("<p>nada</p>")).toBeUndefined();
    expect(visiblePrices("<p>Antes $59.990 ahora $ 49.990</p><script>var p = '$1.000'</script><b>$12990,00</b>")).toEqual([59990, 49990, 12990]);
  });

  it("fails when the structured price is not the one on the page, and skips when the page shows none", () => {
    const stale = PRODUCT.replace("$49.990", "$39.990");
    const base = { home: page("https://tienda.cl/", HOME), asBot: page("https://tienda.cl/", HOME) };
    const bad = analyse({ ...base, product: page("https://tienda.cl/products/chaqueta-pluma", stale) });
    const c = bad.checks.find((x) => x.key === "coherencia")!;
    expect(c.status).toBe("falla");
    expect(c.found).toContain("$49.990");
    expect(c.found).toContain("$39.990");
    expect(bad.product?.prices).toEqual([49990]);
    const js = analyse({ ...base, product: page("https://tienda.cl/products/chaqueta-pluma", PRODUCT.replace(/<p>.*<\/p>/, "")) });
    expect(js.checks.find((x) => x.key === "coherencia")!.status).toBe("info");
  });

  it("asks for a heading and a product description, and notes missing security headers without scoring them", () => {
    const r = analyse({ home: page("https://tienda.cl/", HOME.replace(/<h1>.*<\/h1>/, "")), product: page("https://tienda.cl/products/chaqueta-pluma", PRODUCT.replace(/"description":"[^"]*",/, "")) });
    const by = Object.fromEntries(r.checks.map((c) => [c.key, c]));
    expect(by.h1!.status).toBe("aviso");
    expect(by.descripcion!.status).toBe("aviso");
    expect(by.seguridad!.status).toBe("info");
    expect(by.seguridad!.weight).toBe(0);
    expect(by.seguridad!.found).toContain("HSTS");
  });
});

describe("analyse", () => {
  it("gives a complete store full marks and only flags search bots as a failure", () => {
    const r = analyse({
      home: page("https://tienda.cl/", HOME),
      asBot: page("https://tienda.cl/", HOME),
      robots: page("https://tienda.cl/robots.txt", "User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /cart\nSitemap: https://tienda.cl/sitemap.xml\n"),
      product: page("https://tienda.cl/products/chaqueta-pluma", PRODUCT),
    }, "2026-12-26T12:00:00.000Z");
    expect(r.score).toBe(100);
    expect(r.name).toBe("Tienda Ejemplo");
    expect(r.checks.find((c) => c.key === "bots")!.found).toContain("GPTBot");
    expect(r.bots.find((b) => b.bot === "GPTBot")!.allowed).toBe(false);
    expect(r.files.robotsTxt).toContain("No necesitas cambiar nada");
    expect(r.files.jsonLd).toContain('"sameAs"');
    expect(r.files.jsonLd).toContain("https://wa.me/56900000000");
    expect(r.files.llmsTxt).toContain("[Despacho](https://tienda.cl/pages/despacho)");
  });

  it("fails a site that shuts search bots out, hides behind a firewall and has no product data", () => {
    const r = analyse({
      home: page("https://tienda.cl/", HOME, 200, 2500),
      asBot: page("https://tienda.cl/", "<html>cf-chl challenge</html>", 403),
      robots: page("https://tienda.cl/robots.txt", "User-agent: OAI-SearchBot\nDisallow: /\n"),
      product: page("https://tienda.cl/products/chaqueta-pluma", "<p>sin datos</p>"),
    });
    const by = Object.fromEntries(r.checks.map((c) => [c.key, c.status]));
    expect(by).toMatchObject({ bots: "falla", firewall: "aviso", producto: "falla", velocidad: "falla", llms: "info" });
    expect(r.files.robotsTxt).toContain("User-agent: OAI-SearchBot\nAllow: /");
    expect(r.files.robotsTxt).toContain("Sitemap: https://tienda.cl/sitemap.xml");
    expect(r.score).toBeLessThan(70);
  });

  it("leaves out what it could not check, and never scores llms.txt", () => {
    const withLlms = analyse({ home: page("https://tienda.cl/", HOME), llms: page("https://tienda.cl/llms.txt", "# Tienda\n> algo útil para las IAs") });
    const without = analyse({ home: page("https://tienda.cl/", HOME) });
    expect(withLlms.score).toBe(without.score);
    expect(without.checks.find((c) => c.key === "producto")!.status).toBe("info");
    // An SPA that answers every path with its HTML shell is not a robots.txt.
    expect(analyse({ home: page("https://tienda.cl/", HOME), robots: page("https://tienda.cl/robots.txt", "<!doctype html><html>User-agent: *\nDisallow: /</html>") }).checks[0]!.status).toBe("ok");
  });
});

describe("Google snippets, canonical and duplicates", () => {
  it("reads nosnippet and max-snippet from meta tags and X-Robots-Tag, skipping other bots' header groups", () => {
    expect(snippetRules(page("https://t.cl/", '<meta name="robots" content="index, nosnippet">')).nosnippet).toBe(true);
    expect(snippetRules(page("https://t.cl/", '<meta name="googlebot" content="max-snippet:0">')).nosnippet).toBe(true);
    expect(snippetRules(page("https://t.cl/", "", 200, 1, { "x-robots-tag": "max-snippet:20" })).maxSnippet).toBe(20);
    expect(snippetRules(page("https://t.cl/", "", 200, 1, { "x-robots-tag": "bingbot: nosnippet" })).nosnippet).toBe(false);
    expect(snippetRules(page("https://t.cl/", "", 200, 1, { "x-robots-tag": "googlebot: nosnippet" })).nosnippet).toBe(true);
    expect(snippetRules(page("https://t.cl/", '<meta name="robots" content="max-snippet:-1"><div data-nosnippet>x</div>'))).toEqual({ nosnippet: false, maxSnippet: -1, dataNosnippet: 1 });
  });

  it("finds the canonical in a link tag or a Link header, and lists the other home addresses", () => {
    expect(canonicalOf(page("https://t.cl/x", '<link href="/" rel="canonical">'))).toBe("https://t.cl/");
    expect(canonicalOf(page("https://t.cl/", "", 200, 1, { link: '<https://www.t.cl/>; rel="canonical"' }))).toBe("https://www.t.cl/");
    expect(canonicalOf(page("https://t.cl/", '<link rel="stylesheet" href="/a.css">'))).toBeUndefined();
    expect(homeVariants("https://www.t.cl")).toEqual(["https://t.cl/", "http://www.t.cl/"]);
    expect(homeVariants("http://t.cl")).toEqual(["http://www.t.cl/"]);
    expect(homeVariants("https://tienda.com.ar")).toEqual(["https://www.tienda.com.ar/", "http://tienda.com.ar/"]);
    // No www twin for a subdomain.
    expect(homeVariants("https://app.verning.cl")).toEqual(["http://app.verning.cl/"]);
  });

  it("fails nosnippet and a canonical to another site, and flags a www copy that does not redirect", () => {
    const home = HOME.replace('<link rel="canonical" href="https://tienda.cl/">', '<link rel="canonical" href="https://otra.cl/"><meta name="robots" content="nosnippet">');
    const r = analyse({
      home: page("https://tienda.cl/", home),
      variants: [
        { tried: "https://www.tienda.cl/", got: page("https://www.tienda.cl/", "<html>copia</html>") },
        { tried: "http://tienda.cl/", got: page("https://tienda.cl/", HOME) },
      ],
    });
    const by = Object.fromEntries(r.checks.map((c) => [c.key, c]));
    expect(by.snippet!.status).toBe("falla");
    expect(by.canonical!.status).toBe("falla");
    expect(by.canonical!.found).toContain("https://otra.cl/");
    expect(by.duplicados!.status).toBe("aviso");
    expect(by.duplicados!.found).toContain("https://www.tienda.cl");
    // A copy whose canonical points home is consolidated by Google, and one that does not open is fine.
    const ok = analyse({
      home: page("https://tienda.cl/", HOME),
      variants: [{ tried: "https://www.tienda.cl/", got: page("https://www.tienda.cl/", '<link rel="canonical" href="https://tienda.cl/">') }, { tried: "http://tienda.cl/" }],
    });
    expect(ok.checks.find((c) => c.key === "duplicados")!.status).toBe("ok");
    expect(ok.checks.find((c) => c.key === "canonical")!.status).toBe("ok");
  });
});

describe("sites that are not stores, and comparisons", () => {
  const APP = `<html><head><title>Corre App | Cumple tu meta</title><meta name="description" content="Una app para cumplir tu meta de running con desafíos, gratis para empezar y con planes para equipos."></head>
<body><p>${words}</p><h2>Cómo funciona</h2><a href="/descargar">Descargar</a></body></html>`;

  it("tells a store from a service or an app", () => {
    expect(looksLikeStore(HOME, "https://tienda.cl/products/x")).toBe(true);
    expect(looksLikeStore('<script src="https://cdn.shopify.com/x.js">', undefined)).toBe(true);
    expect(looksLikeStore(APP, undefined)).toBe(false);
  });

  it("asks a service for prices and FAQ instead of shipping, and says who it is as an Organization", () => {
    const r = analyse({ home: page("https://corre.cl/", APP) });
    expect(r.kind).toBe("otro");
    const info = r.checks.find((c) => c.key === "politicas")!;
    expect(info.label).toContain("Precios y preguntas frecuentes");
    expect(info.status).toBe("ok");
    expect(r.files.jsonLd).toContain('"Organization"');
    const bare = analyse({ home: page("https://corre.cl/", APP.replace("<h2>Cómo funciona</h2>", "")) });
    expect(bare.checks.find((c) => c.key === "politicas")!.status).toBe("falla");
    expect(analyse({ home: page("https://corre.cl/", APP.replace("<h2>Cómo funciona</h2>", "<h3>Método R.A.I.</h3><p>US$15,99</p>")) }).checks.find((c) => c.key === "politicas")!.status).toBe("ok");
    expect(analyse({ home: page("https://tienda.cl/", HOME) }).kind).toBe("tienda");
  });

  it("compares two sites check by check and names where the other one is ahead", () => {
    const mine = analyse({ home: page("https://corre.cl/", APP) });
    const theirs = analyse({ home: page("https://tienda.cl/", HOME) });
    const html = compareBlock(mine, theirs);
    expect(html).toContain("Tú y tienda.cl");
    expect(html).toContain("tienda.cl está mejor en:");
    expect(html).toContain("Dice quién eres en datos estructurados");
    expect(reviewHtml({ value: "corre.cl", review: mine, vsValue: "tienda.cl", vs: theirs })).toContain("vs tienda.cl");
    expect(reviewHtml({ value: "corre.cl", review: mine, vsValue: "<x>", vsError: "no respondió" })).not.toContain("<x>");
  });
});

describe("review", () => {
  it("reads home, robots, llms, sitemap, one product and the home as an AI bot", async () => {
    const asked: string[] = [];
    const get: Get = async (url, ua) => {
      asked.push(`${url}${ua?.includes("OAI-SearchBot") ? " (bot)" : ""}`);
      if (url.endsWith("/products/chaqueta-pluma")) return page(url, PRODUCT);
      if (url.endsWith("/robots.txt") || url.endsWith("/llms.txt") || url.endsWith("/sitemap.xml")) return page(url, "", 404);
      return page("https://tienda.cl/", HOME);
    };
    const r = await review("tienda.cl", get);
    expect(r.domain).toBe("tienda.cl");
    expect(asked).toHaveLength(8);
    expect(asked).toContain("https://tienda.cl/ (bot)");
    expect(asked).toEqual(expect.arrayContaining(["https://www.tienda.cl/", "http://tienda.cl/"]));
    expect(r.checks.find((c) => c.key === "duplicados")!.status).toBe("ok");
  });

  it("refuses private hosts and sites that do not answer", async () => {
    await expect(review("localhost", async () => undefined)).rejects.toBeInstanceOf(BadUrl);
    await expect(review("tienda.cl", async () => undefined)).rejects.toThrow("no respondió");
    await expect(review("tienda.cl", async (u) => page(u, "nope", 500))).rejects.toThrow("500");
  });

  it("safeGet will not fetch a host that resolves to a private address", async () => {
    const get = safeGet(async () => [{ address: "10.0.0.5" }]);
    expect(await get("https://tienda.cl/")).toBeUndefined();
  });
});

describe("reviewHtml", () => {
  it("is indexable alone and noindex with a result, which links the full diagnosis", () => {
    expect(reviewHtml()).toContain('<link rel="canonical" href="https://agentpey.com/chile/revision-ia">');
    expect(reviewHtml()).toContain("index, follow");
    const r = analyse({ home: page("https://tienda.cl/", HOME) }, "2026-12-26T12:00:00.000Z");
    const html = reviewHtml({ value: "tienda.cl", review: r });
    expect(html).toContain('content="noindex"');
    expect(html).toContain("https://panel.agentpey.com/diagnostico");
    expect(html).toContain("&lt;script type=&quot;application/ld+json&quot;&gt;");
    expect(reviewHtml({ value: "<x>", error: "mal" })).not.toContain("<x>");
  });
});
