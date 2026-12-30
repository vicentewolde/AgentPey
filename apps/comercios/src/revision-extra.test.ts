import { describe, expect, it } from "vitest";

import type { Engine } from "./diagnostico.js";
import { NoAiAnswer, NoQuota } from "./google-ia.js";
import { parseContacto } from "./revision-contacto.js";
import { askGoogle, compareAnswer, questionFor, siteStock } from "./revision-google.js";
import { compareBlock, contactBlock, contactDoneHtml, googleBlock, reviewHtml } from "./revision-page.js";
import { analyse, type Fetched, type Review } from "./revision.js";
import { RUBRO_PAGES, rubroHtml, rubroPage } from "./rubro-ia.js";

const page = (url: string, body: string): Fetched => ({ status: 200, url, headers: {}, body, ms: 200 });
const HOME = `<html><head><title>BPets | Farmacia veterinaria</title><meta property="og:site_name" content="B-Pets"></head><body><h1>Farmacia para mascotas</h1><a href="/products/bravecto-20-40">Bravecto</a></body></html>`;
const PRODUCT = `<script type="application/ld+json">{"@type":"Product","name":"Bravecto 20-40 kg - B-Pets","offers":{"price":"39990","priceCurrency":"CLP","availability":"https://schema.org/InStock"}}</script><p>$39.990</p>`;
const review = (): Review => analyse({ home: page("https://bpets.cl/", HOME), product: page("https://bpets.cl/products/bravecto-20-40", PRODUCT) }, "2026-12-29T12:00:00.000Z");

describe("what Google says about the product", () => {
  it("asks where to buy the product, without the store's name", () => {
    expect(questionFor(review())).toBe("¿Dónde comprar Bravecto 20-40 kg en Chile y a qué precio?");
    expect(questionFor(analyse({ home: page("https://bpets.cl/", HOME) }))).toBeUndefined();
  });

  it("reads stock from every offer", () => {
    expect(siteStock(["InStock", "OutOfStock"])).toBe("disponible");
    expect(siteStock(["OutOfStock", "SoldOut"])).toBe("agotado");
    expect(siteStock([])).toBeUndefined();
  });

  it("finds the store's lines, their price and stock, and compares them with the page", () => {
    const r = review();
    const right = compareAnswer(r, "q", "Petvet lo tiene a $41.990.\nB-Pets: $39.990, disponible con despacho.", ["https://www.petvet.cl/x"], "t");
    expect(right).toMatchObject({ mentioned: true, pricesSaid: [39990], priceMatch: true, stockSaid: "disponible", siteStock: "disponible", cited: ["petvet.cl"] });
    const wrong = compareAnswer(r, "q", "En BPets está agotado, a $45.990.", [], "t");
    expect(wrong).toMatchObject({ mentioned: true, priceMatch: false, stockSaid: "agotado" });
    const absent = compareAnswer(r, "q", "Petvet y SuperZoo lo venden.", ["https://superzoo.cl/a"], "t");
    expect(absent.mentioned).toBe(false);
    expect(absent.priceMatch).toBeUndefined();
    expect(compareAnswer(r, "q", "Ver opciones.", ["https://bpets.cl/products/x"], "t").mentioned).toBe(true);
  });

  it("says when Google gave no AI answer, and lets a spent quota through to the caller", async () => {
    const none: Engine = { name: "google", ask: async () => { throw new NoAiAnswer("x"); } };
    expect(await askGoogle(review(), none)).toMatchObject({ answered: false, mentioned: false });
    const spent: Engine = { name: "google", ask: async () => { throw new NoQuota("x"); } };
    await expect(askGoogle(review(), spent)).rejects.toBeInstanceOf(NoQuota);
  });

  it("offers the question only when it can ask, and shows a wrong price plainly", () => {
    const r = review();
    expect(googleBlock(r, { available: false, askUrl: "u" })).toBe("");
    expect(googleBlock(r, { available: true, askUrl: "/chile/revision-ia?sitio=bpets.cl&google=1" })).toContain("Preguntarle a Google");
    const v = compareAnswer(r, "¿Dónde?", "B-Pets lo vende a $45.990.", [], "2026-12-29T12:00:00.000Z");
    const html = googleBlock(r, { available: true, view: v, askUrl: "u" });
    expect(html).toContain("Dice $45.990, pero tu página dice $39.990");
    expect(googleBlock(r, { available: true, error: "Este mes ya usamos <todas>", askUrl: "u" })).toContain("&lt;todas&gt;");
  });
});

describe("the help request", () => {
  const form = (o: Record<string, string | string[]>) => {
    const f = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
    return f;
  };

  it("keeps the email, the site, known interests and the score", () => {
    const c = parseContacto(form({ email: " dueno@bpets.cl ", sitio: "https://www.BPets.cl/x", quiero: ["asesoria", "perfil", "otra"], puntaje: "88", rubro: "mascotas", mensaje: "hola" }));
    expect(c).toMatchObject({ email: "dueno@bpets.cl", domain: "bpets.cl", interests: ["asesoria", "perfil"], score: 88, rubro: "mascotas", message: "hola" });
  });

  it("refuses a bad email or site, and drops what a bot fills in", () => {
    expect(parseContacto(form({ email: "x", sitio: "bpets.cl" }))).toEqual({ error: "Ese correo no es válido" });
    expect(parseContacto(form({ email: "a@b.cl", sitio: "" }))).toEqual({ error: "Falta la dirección de tu sitio" });
    expect(parseContacto(form({ email: "a@b.cl", sitio: "bpets.cl", web: "spam" }))).toEqual({ error: "" });
  });

  it("is on every result, posts to its own address and escapes what comes back", () => {
    const r = review();
    expect(contactBlock(r)).toContain('action="https://agentpey.com/chile/revision-ia-contacto"');
    expect(reviewHtml({ value: "bpets.cl", review: r })).toContain('name="quiero" value="asesoria" checked');
    expect(reviewHtml()).not.toContain("revision-ia-contacto");
    expect(contactDoneHtml({ ok: true, email: "<a@b.cl>" })).toContain("&lt;a@b.cl&gt;");
  });
});

describe("several competitors", () => {
  it("puts every site in its own column", () => {
    const a = review();
    const b = analyse({ home: page("https://petvet.cl/", HOME) });
    const c = analyse({ home: page("https://superzoo.cl/", HOME) });
    const html = compareBlock(a, [b, c]);
    expect(html).toContain("Tú y tu competencia");
    expect(html).toContain("<th>petvet.cl</th><th>superzoo.cl</th>");
    expect(reviewHtml({ value: "bpets.cl", review: a, vsValue: "petvet.cl, superzoo.cl", vs: [b, c] })).toContain("vs petvet.cl: ");
  });
});

describe("pages for a rubro", () => {
  it("publishes only rubros with a dated test, and carries the rubro into the review", () => {
    expect(RUBRO_PAGES.map((p) => p.slug)).toEqual(["ia-para-tiendas-de-mascotas"]);
    expect(rubroPage("nada")).toBeUndefined();
    const html = rubroHtml(rubroPage("ia-para-tiendas-de-mascotas")!);
    expect(html).toContain('<link rel="canonical" href="https://agentpey.com/chile/ia-para-tiendas-de-mascotas">');
    expect(html).toContain('<input type="hidden" name="rubro" value="mascotas">');
    expect(html).toContain("28 de diciembre de 2026");
    expect(reviewHtml({ value: "bpets.cl", review: review(), rubro: "mascotas" })).toContain('name="rubro" value="mascotas"');
  });
});

describe("a product from the sitemap", () => {
  it("takes the products child of a sitemap index, or a product-looking address of a plain sitemap", async () => {
    const { productFromSitemap } = await import("./revision.js");
    const pages: Record<string, string> = {
      "https://tienda.cl/sitemap_products_1.xml": "<urlset><url><loc>https://tienda.cl/</loc></url><url><loc>https://tienda.cl/collections/all/arena-3kg</loc></url></urlset>",
    };
    const get = async (u: string) => (pages[u] === undefined ? undefined : page(u, pages[u]!));
    const index = page("https://tienda.cl/sitemap.xml", "<sitemapindex><sitemap><loc>https://tienda.cl/sitemap_pages_1.xml</loc></sitemap><sitemap><loc>https://tienda.cl/sitemap_products_1.xml</loc></sitemap></sitemapindex>");
    expect(await productFromSitemap(get, "https://tienda.cl", index)).toBe("https://tienda.cl/collections/all/arena-3kg");
    const flat = page("https://tienda.cl/sitemap.xml", "<urlset><url><loc>https://tienda.cl/contacto</loc></url><url><loc>https://tienda.cl/arena/p</loc></url></urlset>");
    expect(await productFromSitemap(get, "https://tienda.cl", flat)).toBe("https://tienda.cl/arena/p");
    expect(await productFromSitemap(get, "https://tienda.cl", page("https://tienda.cl/sitemap.xml", "<urlset><url><loc>https://tienda.cl/blog</loc></url></urlset>"))).toBeUndefined();
  });
});

describe("a price from Google with none on the page", () => {
  it("says what Google said instead of claiming it gave no price", () => {
    const r = analyse({ home: page("https://bpets.cl/", HOME) });
    const v = compareAnswer(r, "q", "B-Pets lo vende a $45.990.", [], "2026-12-29T12:00:00.000Z");
    expect(googleBlock(r, { available: true, view: v, askUrl: "u" })).toContain("Dice $45.990. No pudimos leer el precio de tu página");
  });
});

describe("the excerpt of Google's answer", () => {
  it("is cut at a word, with one ellipsis", () => {
    const r = analyse({ home: page("https://bpets.cl/", HOME) });
    const v = compareAnswer(r, "q", "palabra ".repeat(200), [], "t");
    expect(v.excerpt.length).toBeLessThanOrEqual(600);
    expect(v.excerpt.endsWith("palabra…")).toBe(true);
    expect(googleBlock(r, { available: true, view: v, askUrl: "u" })).not.toContain("……");
  });
});

describe("sharing the result", () => {
  it("links WhatsApp, X, Facebook and email, and invites the reader to review their own store", async () => {
    const { shareLinks } = await import("./revision-page.js");
    const links = shareLinks("¿Las IAs pueden leer bpets.cl?", "https://agentpey.com/chile/revision-ia?sitio=bpets.cl");
    expect(links).toContain("https://wa.me/?text=");
    expect(links).toContain("https://x.com/intent/post?text=");
    expect(links).toContain("facebook.com/sharer/sharer.php?u=https%3A%2F%2Fagentpey.com");
    expect(links).toContain("mailto:?subject=");
    const html = reviewHtml({ value: "bpets.cl", review: review() });
    expect(html).toContain("¿Y tu tienda? Revísala gratis");
    expect(html).toContain("Revisar mi tienda gratis");
    expect(html).toContain('class="rv-print-cta"');
  });
});
