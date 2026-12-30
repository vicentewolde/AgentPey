/**
 * The free AI-readiness check of a site ("revisión técnica"), published at
 * agentpey.com/chile/revision-ia: anyone types a domain and gets, in a few
 * seconds and with no AI call, whether AI assistants can reach and read the
 * site, plus ready-to-paste llms.txt, robots.txt and JSON-LD.
 *
 * It answers "can an AI read my store?", not "does an AI recommend my store?":
 * the second needs real questions to the assistants (rapido.ts). Both are shown
 * so nobody takes a high score here for a recommendation.
 *
 * It reads at most eleven public URLs per run (home, robots.txt, llms.txt,
 * sitemap.xml, one product page, the home again as an AI bot, and the other
 * www and http addresses of the home; when the home links no product, up to two
 * sitemaps to find one), follows redirects by hand and refuses any hop that
 * resolves to a private address.
 */
import { assertPublicHost, BadUrl, normalizeUrl } from "./rapido.js";

export { BadUrl };

export const REVIEW_SLUG = "revision-ia";
export const REVIEW_UPDATED = "2026-12-29";

export interface Fetched {
  readonly status: number;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Time until the response headers arrived. */
  readonly ms: number;
}

/** One GET; undefined when the site did not answer. */
export type Get = (url: string, userAgent?: string) => Promise<Fetched | undefined>;

export type Status = "ok" | "aviso" | "falla" | "info";

export interface ReviewCheck {
  readonly key: string;
  readonly label: string;
  readonly weight: number;
  readonly status: Status;
  /** What was found, in plain words. */
  readonly found: string;
  /** What to do about it; empty when nothing. */
  readonly fix: string;
}

export interface BotAccess {
  readonly bot: string;
  readonly owner: string;
  readonly kind: "busqueda" | "entrenamiento";
  readonly allowed: boolean;
}

export interface Review {
  readonly domain: string;
  /** A store that ships products, or another kind of site (a service, an app): some checks change with it. */
  readonly kind?: "tienda" | "otro";
  readonly url: string;
  readonly name: string;
  readonly at: string;
  /** 0–100 over the checks that could be measured. */
  readonly score: number;
  readonly checks: readonly ReviewCheck[];
  readonly bots: readonly BotAccess[];
  readonly productUrl?: string;
  /** What the product page tells an AI about the product: compared with what Google answers (revision-google.ts). */
  readonly product?: ProductFacts;
  readonly files: { readonly llmsTxt: string; readonly robotsTxt: string; readonly jsonLd: string };
}

export const BROWSER_UA = "Mozilla/5.0 (compatible; AgentPeyRevision/1.0; +https://agentpey.com/chile/revision-ia)";
/** OpenAI's published user agent for ChatGPT search; used only to see whether the site answers it like a browser. */
export const AI_BOT_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot";

const BOTS: readonly Omit<BotAccess, "allowed">[] = [
  { bot: "OAI-SearchBot", owner: "ChatGPT (búsqueda)", kind: "busqueda" },
  { bot: "ChatGPT-User", owner: "ChatGPT (cuando un usuario pide abrir tu página)", kind: "busqueda" },
  { bot: "Claude-SearchBot", owner: "Claude (búsqueda)", kind: "busqueda" },
  { bot: "Claude-User", owner: "Claude (cuando un usuario pide abrir tu página)", kind: "busqueda" },
  { bot: "PerplexityBot", owner: "Perplexity", kind: "busqueda" },
  { bot: "Perplexity-User", owner: "Perplexity (cuando un usuario pide abrir tu página)", kind: "busqueda" },
  { bot: "Googlebot", owner: "Google y Gemini", kind: "busqueda" },
  { bot: "Bingbot", owner: "Bing, que usan ChatGPT y Copilot", kind: "busqueda" },
  { bot: "GPTBot", owner: "OpenAI (entrenamiento)", kind: "entrenamiento" },
  { bot: "ClaudeBot", owner: "Anthropic (entrenamiento)", kind: "entrenamiento" },
  { bot: "Google-Extended", owner: "Google (entrenamiento de Gemini)", kind: "entrenamiento" },
  { bot: "Applebot-Extended", owner: "Apple (entrenamiento)", kind: "entrenamiento" },
  { bot: "CCBot", owner: "Common Crawl (entrenamiento)", kind: "entrenamiento" },
];

/**
 * Whether robots.txt shuts `bot` out of the whole site. The group naming the
 * bot wins over `*`; only "Disallow: /" (with no "Allow: /") counts as shut:
 * blocking a few folders is normal and leaves the products readable.
 */
export function robotsBlocks(robots: string, bot: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let current: (typeof groups)[number] | undefined;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (m === null) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (current === undefined || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current !== undefined) {
      current.rules.push({ allow: key === "allow", path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  const name = bot.toLowerCase();
  const own = groups.filter((g) => g.agents.some((a) => a !== "*" && name.startsWith(a)));
  const chosen = own.length > 0 ? own : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  return rules.some((r) => !r.allow && r.path === "/") && !rules.some((r) => r.allow && (r.path === "/" || r.path === "/*"));
}

/** Every JSON-LD node in the page, @graph flattened; broken blocks are skipped. */
export function jsonLdNodes(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v !== "object" || v === null) return;
    const o = v as Record<string, unknown>;
    if (Array.isArray(o["@graph"])) (o["@graph"] as unknown[]).forEach(walk);
    if (o["@type"] !== undefined) out.push(o);
  };
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]!.trim()));
    } catch {
      // A broken block is reported by search engines' own tools; here it just counts as absent.
    }
  }
  return out;
}

const typesOf = (n: Record<string, unknown>): string[] => (Array.isArray(n["@type"]) ? (n["@type"] as unknown[]) : [n["@type"]]).filter((t): t is string => typeof t === "string");

/** Price, currency and availability of the first Product node (ProductGroup variants count too). */
export function productData(html: string): { found: boolean; price: boolean; availability: boolean; brand: boolean } {
  const product = jsonLdNodes(html).find((n) => typesOf(n).some((t) => t === "Product" || t === "ProductGroup"));
  if (product === undefined) {
    // Microdata (itemtype/itemprop) says the same to search engines; older themes use it instead of JSON-LD.
    if (!/itemtype=["']https?:\/\/schema\.org\/Product["']/i.test(html)) return { found: false, price: false, availability: false, brand: false };
    return { found: true, price: /itemprop=["'](price|lowPrice)["']/i.test(html), availability: /itemprop=["']availability["']/i.test(html), brand: /itemprop=["']brand["']/i.test(html) };
  }
  const offers: Record<string, unknown>[] = [];
  const collect = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(collect);
    if (typeof v === "object" && v !== null) offers.push(v as Record<string, unknown>);
  };
  collect(product["offers"]);
  if (Array.isArray(product["hasVariant"])) for (const variant of product["hasVariant"] as Record<string, unknown>[]) collect(variant?.["offers"]);
  const price = offers.some((o) => o["price"] !== undefined || o["lowPrice"] !== undefined || o["priceSpecification"] !== undefined);
  const availability = offers.some((o) => typeof o["availability"] === "string");
  return { found: true, price, availability, brand: product["brand"] !== undefined };
}

export interface ProductFacts {
  readonly name?: string;
  /** Every offer price, in whole units (CLP has no cents). */
  readonly prices: readonly number[];
  readonly currency?: string;
  /** "InStock", "OutOfStock" and the like, without the schema.org prefix. */
  readonly availability: readonly string[];
  readonly description?: string;
}

const asNumber = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+(?:[.,]\d+)?\s*$/.test(v) ? Number(v.replace(",", ".")) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
};

/** Name, prices, currency, stock and description of the first Product node (JSON-LD only; microdata gives none). */
export function productFacts(html: string): ProductFacts | undefined {
  const product = jsonLdNodes(html).find((n) => typesOf(n).some((t) => t === "Product" || t === "ProductGroup"));
  if (product === undefined) return undefined;
  const offers: Record<string, unknown>[] = [];
  const collect = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(collect);
    if (typeof v === "object" && v !== null) offers.push(v as Record<string, unknown>);
  };
  collect(product["offers"]);
  if (Array.isArray(product["hasVariant"])) for (const variant of product["hasVariant"] as Record<string, unknown>[]) collect(variant?.["offers"]);
  const prices = new Set<number>();
  let currency: string | undefined;
  const availability = new Set<string>();
  for (const o of offers) {
    for (const k of ["price", "lowPrice", "highPrice"]) {
      const n = asNumber(o[k]);
      if (n !== undefined) prices.add(n);
    }
    const spec = o["priceSpecification"];
    for (const x of Array.isArray(spec) ? spec : [spec]) {
      const n = typeof x === "object" && x !== null ? asNumber((x as Record<string, unknown>)["price"]) : undefined;
      if (n !== undefined) prices.add(n);
    }
    if (typeof o["priceCurrency"] === "string") currency ??= o["priceCurrency"] as string;
    if (typeof o["availability"] === "string") availability.add((o["availability"] as string).replace(/^https?:\/\/schema\.org\//i, ""));
  }
  const name = typeof product["name"] === "string" ? decode(product["name"] as string) : undefined;
  const description = typeof product["description"] === "string" ? decode((product["description"] as string).replace(/<[^>]+>/g, " ")) : undefined;
  return { ...(name ? { name } : {}), prices: [...prices], ...(currency ? { currency } : {}), availability: [...availability], ...(description ? { description } : {}) };
}

/** The text a visitor sees, without scripts, styles or tags. */
export function visibleText(html: string): string {
  return decode(html
    .replace(/<(script|style|noscript|template|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#0*160;/gi, " ")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d: string) => String.fromCodePoint(Number(d))));
}

/** Peso amounts written on the page ("$12.990", "$ 12990", "$12.990,00"), in whole units. */
export function visiblePrices(html: string): number[] {
  const out = new Set<number>();
  for (const m of visibleText(html).matchAll(/\$\s?(\d{1,3}(?:[.\s]\d{3})+|\d{3,8})(?:,\d{1,2})?(?!\d)/g)) {
    const n = Number(m[1]!.replace(/[.\s]/g, ""));
    if (n > 0) out.add(n);
  }
  return [...out];
}

/** The text a reader without JavaScript sees. */
export function visibleWords(html: string): number {
  const text = html
    .replace(/<(script|style|noscript|template|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ");
  return text.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
}

function meta(html: string, attr: "name" | "property", key: string): string | undefined {
  const re = new RegExp(`<meta[^>]+${attr}=["']${key}["'][^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  return tag === undefined ? undefined : /content=["']([^"']*)["']/i.exec(tag)?.[1]?.trim();
}

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

function links(html: string, base: string): { href: string; text: string }[] {
  const out: { href: string; text: string }[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      out.push({ href: new URL(decode(m[1]!), base).href, text: decode(m[2]!.replace(/<[^>]+>/g, " ")).slice(0, 80) });
    } catch {
      // Not a URL.
    }
  }
  return out;
}

const PRODUCT_PATH = /\/(products?|productos?|p|item|articulo)\/[^/]+\/?$|\/[^/]+\/p\/?$/i;

/** A product page linked from the home: Shopify /products/, WooCommerce /producto/, VTEX /<slug>/p and the like. */
export function findProductUrl(html: string, origin: string): string | undefined {
  const host = new URL(origin).hostname.replace(/^www\./, "");
  return links(html, origin)
    .map((l) => l.href)
    .find((h) => {
      const u = new URL(h);
      return u.hostname.replace(/^www\./, "") === host && PRODUCT_PATH.test(u.pathname);
    });
}

/** The <loc> addresses of a sitemap. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decode(m[1]!));
}

/**
 * A product page from the sitemap, for homes that link none (products drawn
 * with JavaScript, or only categories on the home). In a sitemap index, the
 * child whose name says product (Shopify sitemap_products_1.xml, WooCommerce
 * product-sitemap.xml); in a plain sitemap, an address that looks like a product.
 */
export async function productFromSitemap(get: Get, origin: string, first: Fetched | undefined): Promise<string | undefined> {
  if (first === undefined || first.status !== 200) return undefined;
  const host = new URL(origin).hostname.replace(/^www\./, "");
  let body = first.body;
  let productList = false;
  if (/<sitemapindex/i.test(body.slice(0, 5_000))) {
    const child = sitemapLocs(body).find((l) => /product/i.test(l));
    if (child === undefined) return undefined;
    const got = await get(child);
    if (got === undefined || got.status !== 200) return undefined;
    body = got.body;
    productList = true;
  }
  const locs = sitemapLocs(body).filter((l) => {
    try {
      const u = new URL(l);
      return u.hostname.replace(/^www\./, "") === host && !/^\/?$/.test(u.pathname);
    } catch {
      return false;
    }
  });
  return locs.find((l) => PRODUCT_PATH.test(new URL(l).pathname)) ?? (productList ? locs[0] : undefined);
}

/**
 * What a page tells Google about snippets: meta robots, meta googlebot and the
 * X-Robots-Tag header (a header group for another bot is skipped). Google only
 * quotes a page in AI Overviews and AI Mode when it may show a snippet of it.
 */
export function snippetRules(p: Fetched): { nosnippet: boolean; maxSnippet: number | undefined; dataNosnippet: number } {
  const parts: string[] = [];
  for (const v of [meta(p.body, "name", "robots"), meta(p.body, "name", "googlebot")]) if (v !== undefined) parts.push(...v.split(","));
  let skip = false;
  for (const raw of (p.headers["x-robots-tag"] ?? "").split(",")) {
    const m = /^\s*([a-z][a-z0-9_-]*)\s*:\s*(.*)$/i.exec(raw);
    if (m !== null && !/^(max-snippet|max-image-preview|max-video-preview|unavailable_after)$/i.test(m[1]!)) {
      skip = m[1]!.toLowerCase() !== "googlebot";
      if (!skip) parts.push(m[2]!);
      continue;
    }
    if (!skip) parts.push(raw);
  }
  const rules = parts.map((x) => x.trim().toLowerCase()).filter((x) => x !== "");
  const max = rules.map((r) => /^max-snippet\s*:\s*(-?\d+)$/.exec(r)?.[1]).find((x) => x !== undefined);
  const maxSnippet = max === undefined ? undefined : Number(max);
  return {
    nosnippet: rules.includes("nosnippet") || rules.includes("none") || maxSnippet === 0,
    maxSnippet,
    dataNosnippet: (p.body.match(/\sdata-nosnippet\b/gi) ?? []).length,
  };
}

/** The canonical address a page declares, in a <link> tag or a Link header, made absolute. */
export function canonicalOf(p: Fetched): string | undefined {
  const tag = [...p.body.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /\brel=["']?canonical["'\s>]/i.test(t));
  const href = (tag === undefined ? undefined : /\bhref=["']([^"']+)["']/i.exec(tag)?.[1]) ?? /<([^>]+)>\s*;\s*rel="?canonical"?/i.exec(p.headers["link"] ?? "")?.[1];
  if (href === undefined) return undefined;
  try {
    return new URL(decode(href), p.url).href;
  } catch {
    return undefined;
  }
}

/**
 * The other addresses a visitor or Google could open the same home under. The
 * www twin only for a site at the root of its domain (tienda.cl, tienda.com.ar),
 * not for a subdomain such as app.tienda.cl, where nobody types www.
 */
export function homeVariants(origin: string): string[] {
  const u = new URL(origin);
  const bare = u.hostname.replace(/^www\./, "");
  const labels = bare.split(".");
  const root = labels.length === 2 || (labels.length === 3 && /^(com|co|net|org|gob|gov|edu)$/.test(labels[1]!));
  const twin = u.hostname.startsWith("www.") ? bare : root ? `www.${bare}` : undefined;
  return [...(twin !== undefined ? [`${u.protocol}//${twin}/`] : []), ...(u.protocol === "https:" ? [`http://${u.hostname}/`] : [])];
}

/** A store that sells and ships products: a product link, a cart or a store platform's marks. */
export function looksLikeStore(html: string, productUrl: string | undefined): boolean {
  return productUrl !== undefined || /cdn\.shopify\.com|woocommerce|vtexassets|jumpseller|add[-_ ]?to[-_ ]?cart|agregar al carro|a[ñn]adir al carrito|\/(cart|carrito)\b/i.test(html);
}

const SERVICE_INFO = /precios?|planes|tarifas|pricing|plans|preguntas frecuentes|\bfaq\b|c[oó]mo funciona|how it works/i;
const POLICY = /despacho|env[ií]os?|cambios?|devoluci|garant[ií]a|retiro/i;
const SOCIAL = /^https?:\/\/(www\.)?(instagram\.com|facebook\.com|tiktok\.com|youtube\.com|linkedin\.com|x\.com|twitter\.com)\/[^/?#]+/i;
const looksHtml = (body: string) => /^\s*(<!doctype|<html|<head|<body)/i.test(body);

export interface Pages {
  readonly home: Fetched;
  /** The same home under its other addresses (with or without www, http); `got` is undefined when it did not answer. */
  readonly variants?: readonly { readonly tried: string; readonly got?: Fetched }[];
  readonly asBot?: Fetched;
  readonly robots?: Fetched;
  readonly llms?: Fetched;
  readonly sitemap?: Fetched;
  readonly product?: Fetched;
}

/** The whole check from pages already read: deterministic, so the same site gives the same result. */
export function analyse(pages: Pages, at = new Date().toISOString()): Review {
  const { home } = pages;
  const finalUrl = new URL(home.url);
  const origin = finalUrl.origin;
  const domain = finalUrl.hostname.replace(/^www\./, "");
  const html = home.body;
  const title = decode(/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? "");
  const description = decode(meta(html, "name", "description") ?? meta(html, "property", "og:description") ?? "");
  const name = decode(meta(html, "property", "og:site_name") ?? title.split(/\s[|–—-]\s/)[0] ?? "") || domain;
  const homeLinks = links(html, origin);
  const checks: ReviewCheck[] = [];
  const add = (c: ReviewCheck) => checks.push(c);

  // 1. robots.txt: search bots decide whether you can be recommended; training bots are the owner's call.
  const robotsText = pages.robots !== undefined && pages.robots.status === 200 && !looksHtml(pages.robots.body) ? pages.robots.body : "";
  const bots: BotAccess[] = BOTS.map((b) => ({ ...b, allowed: !robotsBlocks(robotsText, b.bot) }));
  const shutSearch = bots.filter((b) => b.kind === "busqueda" && !b.allowed);
  const shutTraining = bots.filter((b) => b.kind === "entrenamiento" && !b.allowed);
  add({
    key: "bots",
    label: "Los buscadores de las IAs pueden entrar (robots.txt)",
    weight: 20,
    status: shutSearch.length === 0 ? "ok" : "falla",
    found: shutSearch.length === 0
      ? `Tu robots.txt deja entrar a los 8 buscadores que usan ChatGPT, Claude, Perplexity, Gemini y Copilot.${shutTraining.length > 0 ? ` Bloquea el entrenamiento de ${shutTraining.map((b) => b.bot).join(", ")}: es decisión tuya y no te saca de las respuestas.` : ""}`
      : `Tu robots.txt bloquea a ${shutSearch.map((b) => `${b.bot} (${b.owner})`).join(", ")}.`,
    fix: shutSearch.length === 0 ? "" : "Pega en tu robots.txt las líneas que te dejamos abajo. Sin eso, esa IA no puede leer tu tienda para recomendarla.",
  });

  // 2. noindex / noai.
  const robotsMeta = `${meta(html, "name", "robots") ?? ""} ${home.headers["x-robots-tag"] ?? ""}`.toLowerCase();
  const noindex = /noindex/.test(robotsMeta);
  const noai = /noai|noimageai/.test(robotsMeta);
  add({
    key: "noindex",
    label: "La página de inicio se puede indexar",
    weight: 10,
    status: noindex ? "falla" : noai ? "aviso" : "ok",
    found: noindex ? "Tu página de inicio dice noindex: los buscadores la sacan de sus resultados." : noai ? "Tu página dice noai: algunas IAs no la usarán." : "No tiene noindex ni noai.",
    fix: noindex ? "Quita el noindex de la etiqueta <meta name=\"robots\"> o de la cabecera X-Robots-Tag." : noai ? "Si quieres aparecer en las IAs, quita noai de la etiqueta robots." : "",
  });

  // 2b. Snippets: Google's AI answers quote only pages it may show a snippet of.
  const snippetPages = [home, ...(pages.product !== undefined && pages.product.status === 200 ? [pages.product] : [])];
  const snippets = snippetPages.map((p) => ({ p, s: snippetRules(p) }));
  const banned = snippets.find((x) => x.s.nosnippet);
  const short = snippets.find((x) => x.s.maxSnippet !== undefined && x.s.maxSnippet > 0 && x.s.maxSnippet < 50);
  const hidden = snippets.reduce((a, x) => a + x.s.dataNosnippet, 0);
  const where = (p: Fetched) => (p === home ? "tu página de inicio" : "la página de producto que revisamos");
  add({
    key: "snippet",
    label: "Google puede citar tu texto en sus respuestas con IA",
    weight: 10,
    status: banned !== undefined ? "falla" : short !== undefined ? "aviso" : "ok",
    found: (banned !== undefined
      ? `En ${where(banned.p)} hay una regla nosnippet (o max-snippet:0): Google no puede mostrar texto de ella, y sin eso no la usa en AI Overviews ni en el Modo IA.`
      : short !== undefined
        ? `En ${where(short.p)} hay max-snippet:${short.s.maxSnippet}: Google solo puede citar ${short.s.maxSnippet} caracteres de ella.`
        : "No tiene reglas nosnippet ni max-snippet que impidan a Google citarla.")
      + (hidden > 0 ? ` Además, ${hidden} ${hidden === 1 ? "parte está marcada" : "partes están marcadas"} data-nosnippet: Google no citará ese texto.` : ""),
    fix: banned !== undefined
      ? "Quita nosnippet (y max-snippet:0) de la etiqueta <meta name=\"robots\"> o <meta name=\"googlebot\">, o de la cabecera X-Robots-Tag."
      : short !== undefined ? "Sube max-snippet a -1 (sin límite) o quítalo, para que Google pueda citar una respuesta completa." : "",
  });

  // 3. The live answer to an AI bot: Cloudflare and other firewalls block them by default since 2025.
  if (pages.asBot !== undefined || home.status === 200) {
    const bot = pages.asBot;
    const blocked = bot === undefined || bot.status === 403 || bot.status === 429 || bot.status >= 500 || /cf-chl|challenge-platform|captcha/i.test(bot.body.slice(0, 20_000));
    add({
      key: "firewall",
      label: "Tu servidor le responde a un bot de IA",
      weight: 10,
      status: blocked ? "aviso" : "ok",
      found: blocked
        ? `Al pedir tu página como el bot de búsqueda de ChatGPT recibimos ${bot === undefined ? "ninguna respuesta" : `el código ${bot.status}`}, y como navegador, el ${home.status}.`
        : "Al pedir tu página como el bot de búsqueda de ChatGPT, respondió igual que a un navegador.",
      fix: blocked
        ? "Revisa tu firewall o Cloudflare (Seguridad › Bots): que deje pasar a los bots verificados de búsqueda de IA. Ojo: nuestra prueba no sale desde las direcciones de OpenAI, así que un firewall que verifica direcciones puede bloquearnos a nosotros y dejar pasar al bot real."
        : "",
    });
  }

  // 4. Readable without JavaScript.
  const words = visibleWords(html);
  add({
    key: "texto",
    label: "Se lee sin JavaScript",
    weight: 10,
    status: words >= 150 ? "ok" : words >= 50 ? "aviso" : "falla",
    found: `Tu página de inicio muestra ${words.toLocaleString("es-CL")} palabras sin ejecutar JavaScript.`,
    fix: words >= 150 ? "" : "Muchos bots de IA no ejecutan JavaScript: si tu tienda arma la página en el navegador, ven una página casi vacía. Usa una plantilla que entregue el HTML completo (render en el servidor).",
  });

  // 5. Product data: what an assistant needs to recommend a product (price, stock).
  if (pages.product !== undefined && pages.product.status === 200) {
    const p = productData(pages.product.body);
    const missing = [!p.price && "precio", !p.availability && "stock", !p.brand && "marca"].filter((x): x is string => typeof x === "string");
    add({
      key: "producto",
      label: "Tus productos dicen precio y stock en datos estructurados",
      weight: 15,
      status: !p.found ? "falla" : !p.price || !p.availability ? "aviso" : "ok",
      found: !p.found
        ? "La página de producto que revisamos no tiene datos estructurados de producto (schema.org Product)."
        : missing.length === 0 ? "La página de producto que revisamos tiene precio, stock y marca en datos estructurados." : `La página de producto que revisamos tiene datos de producto, pero le falta: ${missing.join(", ")}.`,
      fix: !p.found || !p.price || !p.availability ? "Agrega schema.org Product con offers (price, priceCurrency CLP y availability) en cada producto. En Shopify, WooCommerce y Jumpseller lo trae casi cualquier plantilla moderna o una app de SEO." : "",
    });

    // 5b. The price an AI reads (structured data) against the one a buyer sees: a stale one is
    // what three in four AI shoppers ran into (Mirakl / Harris Poll, December 2026).
    const facts = productFacts(pages.product.body);
    const seen = visiblePrices(pages.product.body);
    const fmt = (n: number) => `$${n.toLocaleString("es-CL")}`;
    if (facts !== undefined && facts.prices.length > 0 && seen.length > 0 && (facts.currency ?? "CLP").toUpperCase() === "CLP") {
      const same = facts.prices.some((a) => seen.some((b) => Math.abs(a - b) <= Math.max(1, a * 0.005)));
      add({
        key: "coherencia",
        label: "El precio que lee la IA es el mismo que ve el cliente",
        weight: 8,
        status: same ? "ok" : "falla",
        found: same
          ? `En la página de producto, el precio de los datos estructurados (${facts.prices.slice(0, 2).map(fmt).join(" / ")}) también está a la vista.`
          : `Los datos estructurados dicen ${facts.prices.slice(0, 2).map(fmt).join(" / ")}, pero la página muestra ${seen.slice(0, 3).map(fmt).join(", ")}. Una IA puede decirle al comprador un precio que no es.`,
        fix: same ? "" : "Revisa que tu plantilla o tu app de SEO tome el precio actual del producto (con descuento incluido). Suele pasar cuando el JSON-LD se escribió a mano o quedó en caché.",
      });
    } else if (facts !== undefined && facts.prices.length > 0) {
      add({ key: "coherencia", label: "El precio que lee la IA es el mismo que ve el cliente", weight: 8, status: "info", found: "No vimos el precio escrito en el HTML de la página (puede que lo muestre con JavaScript), así que no lo pudimos comparar.", fix: "" });
    }

    // 5c. A description in text: what an AI quotes when it explains why to buy it.
    const described = (facts?.description?.length ?? 0) >= 80;
    add({
      key: "descripcion",
      label: "Tus productos tienen una descripción en texto",
      weight: 4,
      status: described ? "ok" : facts === undefined ? "falla" : "aviso",
      found: described ? "La página de producto que revisamos trae una descripción en sus datos estructurados." : "La página de producto que revisamos no trae una descripción de al menos una frase en sus datos estructurados.",
      fix: described ? "" : "Escribe en cada producto 2 o 3 frases que respondan lo que pregunta un comprador: para qué sirve, para quién es y qué lo diferencia. Que la primera frase ya lo diga todo: es la que las IAs citan.",
    });
  } else {
    const failed = pages.product;
    add({
      key: "producto", label: "Tus productos dicen precio y stock en datos estructurados", weight: 15, status: "info",
      found: failed !== undefined
        ? `La página de producto que intentamos abrir (${new URL(failed.url).pathname.slice(0, 80)}) respondió con el código ${failed.status}${failed.status === 429 ? ", que significa \"demasiadas visitas\": tu plataforma frenó nuestra revisión" : ""}, así que no la pudimos revisar.`
        : "No encontramos un producto enlazado desde tu página de inicio ni en tu sitemap, así que no lo pudimos revisar.",
      fix: "",
    });
  }

  // 6. Who the store is.
  const homeNodes = jsonLdNodes(html);
  const entity = homeNodes.some((n) => typesOf(n).some((t) => /Organization|Store|LocalBusiness|WebSite/.test(t)));
  add({
    key: "entidad",
    label: "Dice quién eres en datos estructurados",
    weight: 5,
    status: entity ? "ok" : "falla",
    found: entity ? "Tu página de inicio tiene datos estructurados de la tienda (Organization, Store o WebSite)." : "Tu página de inicio no dice en datos estructurados qué tienda eres.",
    fix: entity ? "" : "Pega en tu página de inicio el bloque JSON-LD que te dejamos abajo.",
  });

  // 7. Shipping and returns, which buyers ask the assistants about; for a
  // service or an app, its prices and FAQ, which is what people ask instead.
  const kind = looksLikeStore(html, pages.product?.url ?? findProductUrl(html, origin)) ? "tienda" : "otro";
  const policyLinks = homeLinks.filter((l) => POLICY.test(l.text) || POLICY.test(new URL(l.href).pathname));
  const infoLinks = homeLinks.filter((l) => SERVICE_INFO.test(l.text) || SERVICE_INFO.test(new URL(l.href).pathname));
  const infoInPage = /<h[1-3][^>]*>[^<]*(precios?|planes|preguntas frecuentes|faq|c[oó]mo funciona|how it works|pricing)/i.test(html)
    || /(US|CL)?\$\s?\d{1,3}(?:[.,]\d{3})+|(US|CL)?\$\s?\d+[.,]\d{2}\b|€\s?\d+|\d+\s?€|\bCLP\s?\d/.test(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ""));
  if (kind === "otro") add({
    key: "politicas",
    label: "Precios y preguntas frecuentes a la vista",
    weight: 10,
    status: infoLinks.length > 0 || infoInPage ? "ok" : "falla",
    found: infoLinks.length > 0 ? `Tu inicio enlaza a: ${[...new Set(infoLinks.map((l) => l.text || new URL(l.href).pathname))].slice(0, 4).join(", ")}.`
      : infoInPage ? "Tu inicio muestra precios o una sección de planes, preguntas frecuentes o cómo funciona."
        : "Tu página de inicio no muestra ni enlaza precios, planes, preguntas frecuentes ni cómo funciona.",
    fix: infoLinks.length > 0 || infoInPage ? "" : "Pon a la vista cuánto cuesta y una sección de preguntas frecuentes en texto. Es lo que la gente le pregunta a la IA antes de elegir, y ella responde con lo que encuentra.",
  });
  else add({
    key: "politicas",
    label: "Despacho y cambios a la vista",
    weight: 10,
    status: policyLinks.length > 0 ? "ok" : "falla",
    found: policyLinks.length > 0 ? `Tu inicio enlaza a: ${[...new Set(policyLinks.map((l) => l.text || new URL(l.href).pathname))].slice(0, 4).join(", ")}.` : "Tu página de inicio no enlaza a despacho, envíos, cambios ni devoluciones.",
    fix: policyLinks.length > 0 ? "" : "Pon en el pie de página enlaces a despacho y a cambios y devoluciones, con plazos y costos en texto. Los compradores se los preguntan a la IA, y ella responde con lo que encuentra.",
  });

  // 8. Sitemap.
  const robotsSitemaps = [...robotsText.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]!);
  const sitemapOk = robotsSitemaps.length > 0 || (pages.sitemap !== undefined && pages.sitemap.status === 200 && /<(urlset|sitemapindex)/i.test(pages.sitemap.body.slice(0, 5_000)));
  add({
    key: "sitemap",
    label: "Tiene mapa del sitio (sitemap.xml)",
    weight: 5,
    status: sitemapOk ? "ok" : "falla",
    found: sitemapOk ? "Encontramos tu sitemap." : "No encontramos /sitemap.xml ni una línea Sitemap en tu robots.txt.",
    fix: sitemapOk ? "" : "Publica un sitemap.xml con tus productos y agrégalo al robots.txt (la línea Sitemap que te dejamos abajo).",
  });

  // 8b. Canonical: which address of the home is the official one.
  const canonical = canonicalOf(home);
  const canonUrl = canonical === undefined ? undefined : new URL(canonical);
  const canonOtherSite = canonUrl !== undefined && canonUrl.hostname.replace(/^www\./, "") !== domain;
  const canonOtherPage = canonUrl !== undefined && !canonOtherSite && (canonUrl.origin !== origin || !/^\/?$/.test(canonUrl.pathname));
  add({
    key: "canonical",
    label: "Dice cuál es su dirección oficial (canonical)",
    weight: 3,
    status: canonical === undefined ? "aviso" : canonOtherSite ? "falla" : canonOtherPage ? "aviso" : "ok",
    found: canonical === undefined ? "Tu página de inicio no tiene etiqueta canonical."
      : canonOtherSite ? `Tu página de inicio dice que su versión oficial está en otro sitio: ${canonical}. Google puede mostrar ese sitio en vez del tuyo.`
        : canonOtherPage ? `Tu página de inicio dice que su versión oficial es ${canonical}, que no es la dirección donde abre (${origin}/).`
          : `Tu página de inicio dice que su dirección oficial es ${canonical}.`,
    fix: canonical === undefined || canonOtherSite || canonOtherPage ? `Pon en el <head> de tu inicio: <link rel="canonical" href="${origin}/">. Así Google sabe cuál dirección mostrar y no reparte tu tienda entre varias.` : "",
  });

  // 8c. Duplicates: the other www/http addresses should send people to this one.
  if (pages.variants !== undefined && pages.variants.length > 0) {
    const loose = pages.variants.filter((v) => {
      const g = v.got;
      if (g === undefined || g.status >= 400) return false;
      if (new URL(g.url).origin === origin) return false;
      const c = canonicalOf(g);
      return c === undefined || new URL(c).origin !== origin;
    });
    add({
      key: "duplicados",
      label: "Una sola dirección (sin copias con y sin www)",
      weight: 4,
      status: loose.length === 0 ? "ok" : "aviso",
      found: loose.length === 0
        ? `Las otras direcciones de tu tienda (${pages.variants.map((v) => v.tried.replace(/\/$/, "")).join(", ")}) llevan a ${origin}, o no abren.`
        : `Tu tienda también abre en ${loose.map((v) => v.got!.url.replace(/\/$/, "")).join(" y ")} sin llevar a ${origin}: para Google son páginas repetidas.`,
      fix: loose.length === 0 ? "" : `Haz que esas direcciones redirijan (301) a ${origin}. Casi todas las plataformas lo hacen al elegir un "dominio principal".`,
    });
  }

  // 9. Title and description.
  const metaOk = title.length >= 10 && description.length >= 50;
  add({
    key: "meta",
    label: "Título y descripción claros",
    weight: 5,
    status: metaOk ? "ok" : title.length >= 10 ? "aviso" : "falla",
    found: `Título: "${title || "(vacío)"}". Descripción: ${description ? `"${description.slice(0, 160)}"` : "(no tiene)"}.`,
    fix: metaOk ? "" : "Escribe una descripción de 1 o 2 frases que diga qué vendes, en qué ciudad o país y por qué comprarte.",
  });

  // 9b. The main heading: the first thing an AI reads to know what the site is.
  const h1 = decode((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? "").replace(/<[^>]+>/g, " "));
  const h1Words = h1.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
  add({
    key: "h1",
    label: "Dice qué vendes en el título principal (h1)",
    weight: 3,
    status: h1Words >= 2 ? "ok" : "aviso",
    found: h1Words >= 2 ? `El título principal de tu inicio dice: "${h1.slice(0, 120)}".` : h1 === "" ? "Tu página de inicio no tiene un título principal (h1) en texto." : `El título principal de tu inicio dice solo "${h1.slice(0, 60)}".`,
    fix: h1Words >= 2 ? "" : "Pon arriba un título en texto que diga qué vendes y dónde, por ejemplo \"Alimento y accesorios para mascotas con despacho en todo Chile\". Las IAs responden con lo que encuentran primero.",
  });

  // 10. Direct contact.
  const contact = homeLinks.find((l) => /wa\.me|api\.whatsapp\.com|whatsapp:\/\//i.test(l.href)) ?? (/href=["']tel:/i.test(html) ? { href: "tel:", text: "teléfono" } : undefined);
  add({
    key: "contacto",
    label: "Contacto directo (WhatsApp o teléfono)",
    weight: 3,
    status: contact !== undefined ? "ok" : "aviso",
    found: contact !== undefined ? "Tu inicio tiene un enlace directo de WhatsApp o teléfono." : "No vimos un enlace de WhatsApp ni de teléfono en tu inicio.",
    fix: contact !== undefined ? "" : "Agrega un botón de WhatsApp: quien llega desde una IA suele tener una duda antes de comprar.",
  });

  // 11. HTTPS and speed.
  add({
    key: "https",
    label: "Usa HTTPS",
    weight: 3,
    status: finalUrl.protocol === "https:" ? "ok" : "falla",
    found: finalUrl.protocol === "https:" ? "Tu tienda abre con HTTPS." : "Tu tienda abre sin HTTPS.",
    fix: finalUrl.protocol === "https:" ? "" : "Activa HTTPS: casi todas las plataformas lo dan gratis.",
  });
  add({
    key: "velocidad",
    label: "Responde rápido",
    weight: 4,
    status: home.ms <= 800 ? "ok" : home.ms <= 1800 ? "aviso" : "falla",
    found: `Tu servidor tardó ${home.ms.toLocaleString("es-CL")} ms en empezar a responder (medido desde nuestro servidor).`,
    fix: home.ms <= 800 ? "" : "Los bots abandonan las páginas lentas. Revisa el plan de hosting, la caché o un CDN.",
  });

  // 11b. Basic security headers: they do not change recommendations, so they score nothing.
  const sec = ["strict-transport-security", "x-content-type-options"].filter((h) => home.headers[h] === undefined);
  add({
    key: "seguridad",
    label: "Cabeceras de seguridad básicas (opcional)",
    weight: 0,
    status: "info",
    found: sec.length === 0 ? "Tu sitio envía HSTS y X-Content-Type-Options." : `A tu sitio le falta: ${sec.map((h) => (h === "strict-transport-security" ? "HSTS (Strict-Transport-Security)" : "X-Content-Type-Options")).join(" y ")}.`,
    fix: sec.length === 0 ? "" : "No suma puntos ni cambia lo que dicen las IAs, pero protege a tus compradores. Casi todas las plataformas o Cloudflare lo activan con un clic.",
  });

  // 12. llms.txt: optional, worth zero points until an assistant is shown to use it.
  const llmsOk = pages.llms !== undefined && pages.llms.status === 200 && !looksHtml(pages.llms.body) && pages.llms.body.trim().length > 20;
  add({
    key: "llms",
    label: "Archivo llms.txt (opcional)",
    weight: 0,
    status: "info",
    found: llmsOk ? "Tienes /llms.txt." : "No tienes /llms.txt.",
    fix: llmsOk ? "" : "No suma puntos: ninguna IA grande ha dicho que lo use. Si igual lo quieres, abajo te dejamos uno listo.",
  });

  const productInfo = pages.product !== undefined && pages.product.status === 200 ? productFacts(pages.product.body) : undefined;
  const counted = checks.filter((c) => c.status !== "info" && c.weight > 0);
  const total = counted.reduce((a, c) => a + c.weight, 0);
  const earned = counted.reduce((a, c) => a + c.weight * (c.status === "ok" ? 1 : c.status === "aviso" ? 0.5 : 0), 0);
  const score = total === 0 ? 0 : Math.round((earned / total) * 100);

  return {
    domain, kind, url: origin, name, at, score, checks, bots,
    ...(pages.product !== undefined ? { productUrl: pages.product.url } : {}),
    ...(productInfo !== undefined ? { product: productInfo } : {}),
    files: {
      llmsTxt: llmsTxtFor(name, description, origin, policyLinks, robotsSitemaps[0] ?? (sitemapOk ? `${origin}/sitemap.xml` : undefined)),
      robotsTxt: robotsTxtFor(shutSearch, robotsSitemaps.length > 0 ? undefined : `${origin}/sitemap.xml`),
      jsonLd: jsonLdFor(name, origin, description, meta(html, "property", "og:image"), homeLinks.map((l) => l.href).filter((h) => SOCIAL.test(h)), contact?.href.startsWith("http") ? contact.href : undefined, kind),
    },
  };
}

function llmsTxtFor(name: string, description: string, origin: string, policies: readonly { href: string; text: string }[], sitemap: string | undefined): string {
  const lines = [`# ${name}`, "", `> ${description || `Tienda online en ${new URL(origin).hostname}.`}`, "", "## Páginas principales", `- [Inicio](${origin}/)`];
  for (const p of [...new Map(policies.map((x) => [x.href, x])).values()].slice(0, 6)) lines.push(`- [${p.text || new URL(p.href).pathname}](${p.href})`);
  if (sitemap !== undefined) lines.push("", "## Catálogo", `- [Mapa del sitio con todos los productos](${sitemap})`);
  return `${lines.join("\n")}\n`;
}

function robotsTxtFor(shut: readonly BotAccess[], sitemap: string | undefined): string {
  if (shut.length === 0 && sitemap === undefined) return "# Tu robots.txt ya deja entrar a los buscadores de las IAs. No necesitas cambiar nada.\n";
  const lines = ["# Agrega estas líneas a tu robots.txt (no borres las que ya tienes)."];
  for (const b of shut) lines.push("", `User-agent: ${b.bot}`, "Allow: /");
  if (sitemap !== undefined) lines.push("", `Sitemap: ${sitemap}`);
  return `${lines.join("\n")}\n`;
}

function jsonLdFor(name: string, origin: string, description: string, logo: string | undefined, social: readonly string[], whatsapp: string | undefined, kind: "tienda" | "otro"): string {
  const data: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": kind === "tienda" ? "OnlineStore" : "Organization",
    name,
    url: `${origin}/`,
    ...(description ? { description } : {}),
    ...(logo ? { logo: logo.startsWith("//") ? `https:${logo}` : logo } : {}),
    areaServed: { "@type": "Country", name: "Chile" },
    ...(social.length > 0 ? { sameAs: [...new Set(social)].slice(0, 6) } : {}),
    ...(whatsapp ? { contactPoint: { "@type": "ContactPoint", contactType: "customer service", url: whatsapp } } : {}),
  };
  return `<script type="application/ld+json">\n${JSON.stringify(data, null, 2)}\n</script>\n`;
}

const MAX_BODY = 1_500_000;

/** GET with redirects followed by hand: each hop must resolve to a public address. */
export function safeGet(resolve?: (h: string) => Promise<{ address: string }[]>): Get {
  return async (start, userAgent = BROWSER_UA) => {
    let url = start;
    for (let hop = 0; hop < 5; hop++) {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
      if (u.port !== "" && u.port !== "443" && u.port !== "80") return undefined;
      try {
        await assertPublicHost(u.hostname, resolve);
      } catch {
        return undefined;
      }
      const t0 = Date.now();
      let res: Response;
      try {
        res = await fetch(url, { redirect: "manual", headers: { "user-agent": userAgent, accept: "text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.8", "accept-language": "es-CL,es;q=0.9" }, signal: AbortSignal.timeout(8_000) });
      } catch {
        return undefined;
      }
      const ms = Date.now() - t0;
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location !== null) {
        await res.body?.cancel().catch(() => {});
        url = new URL(location, url).href;
        continue;
      }
      let body = "";
      try {
        const reader = res.body?.getReader();
        const decoder = new TextDecoder();
        let size = 0;
        while (reader !== undefined) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          body += decoder.decode(value, { stream: true });
          if (size > MAX_BODY) {
            await reader.cancel().catch(() => {});
            break;
          }
        }
      } catch {
        // Keep what arrived.
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k] = v));
      return { status: res.status, url, headers, body, ms };
    }
    return undefined;
  };
}

/** Reads the pages and analyses them. Throws BadUrl for an address that is not a public site or does not answer. */
export async function review(raw: string, get: Get = safeGet()): Promise<Review> {
  const start = normalizeUrl(raw);
  const home = await get(`${start.origin}/`);
  if (home === undefined || home.status >= 400 || home.body.trim() === "") {
    throw new BadUrl(home === undefined ? "Tu sitio no respondió. Revisa la dirección" : `Tu sitio respondió con el código ${home.status}`);
  }
  const origin = new URL(home.url).origin;
  const productUrl = findProductUrl(home.body, origin);
  const tries = homeVariants(origin);
  const [asBot, robots, llms, sitemap, linked, ...others] = await Promise.all([
    get(`${origin}/`, AI_BOT_UA),
    get(`${origin}/robots.txt`),
    get(`${origin}/llms.txt`),
    get(`${origin}/sitemap.xml`),
    productUrl === undefined ? Promise.resolve(undefined) : get(productUrl),
    ...tries.map((u) => get(u)),
  ]);
  let product = linked;
  if (productUrl === undefined) {
    // The sitemap robots.txt names, when it is not the one already read.
    const named = robots !== undefined && robots.status === 200 ? /^\s*sitemap\s*:\s*(\S+)/im.exec(robots.body)?.[1] : undefined;
    const first = sitemap !== undefined && sitemap.status === 200 ? sitemap : named !== undefined && named !== `${origin}/sitemap.xml` ? await get(named) : undefined;
    const fromSitemap = await productFromSitemap(get, origin, first);
    if (fromSitemap !== undefined) product = await get(fromSitemap);
  }
  const variants = tries.map((tried, i) => (others[i] === undefined ? { tried } : { tried, got: others[i]! }));
  return analyse({ home, variants, ...(asBot ? { asBot } : {}), ...(robots ? { robots } : {}), ...(llms ? { llms } : {}), ...(sitemap ? { sitemap } : {}), ...(product ? { product } : {}) });
}
