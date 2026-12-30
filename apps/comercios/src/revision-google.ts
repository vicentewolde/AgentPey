/**
 * "¿Qué dice Google de tu producto?", an optional step of the free review
 * (revision.ts): one buying question about the product the review read,
 * asked to Google's AI answer (google-ia.ts, SerpApi free plan), and what it
 * says about the store compared with what the store's own page says:
 * whether it names the store, the price it gives and whether it says in stock.
 *
 * Three in four people who bought with an AI assistant ran into a problem,
 * mostly products out of stock and old prices (Mirakl / Harris Poll, December
 * 2026). This is that problem, seen from the store's side.
 *
 * It spends one or two searches of a plan with 250 a month shared with the
 * quick diagnosis, so the server asks only on request, keeps a reserve and
 * caches each domain's answer (server.ts).
 */
import type { Engine } from "./diagnostico.js";
import { NoAiAnswer } from "./google-ia.js";
import { visiblePrices, type Review } from "./revision.js";

export type Stock = "disponible" | "agotado";

export interface GoogleView {
  readonly question: string;
  readonly at: string;
  /** False when Google showed no AI answer for the question. */
  readonly answered: boolean;
  /** The answer names the store or cites its site. */
  readonly mentioned: boolean;
  /** Peso amounts the answer gives next to the store's name. */
  readonly pricesSaid: readonly number[];
  readonly sitePrices: readonly number[];
  /** Undefined when one of the two sides gives no price. */
  readonly priceMatch?: boolean;
  readonly stockSaid?: Stock;
  readonly siteStock?: Stock;
  /** The sites the answer cites, without www. */
  readonly cited: readonly string[];
  /** The start of the answer, as Google wrote it. */
  readonly excerpt: string;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The product name, without the store's own name and trimmed, as a buyer would type it. */
export function questionFor(r: Review): string | undefined {
  const raw = r.product?.name?.trim();
  if (raw === undefined || raw.length < 3) return undefined;
  const name = raw.split(/\s[|–—-]\s/)[0]!.replace(/\s+/g, " ").slice(0, 80).trim();
  return `¿Dónde comprar ${name} en Chile y a qué precio?`;
}

/** What the site's structured data says about stock: in stock if any offer is, sold out only if every offer is. */
export function siteStock(availability: readonly string[]): Stock | undefined {
  if (availability.some((a) => /InStock|LimitedAvailability|OnlineOnly|PreOrder|BackOrder/i.test(a))) return "disponible";
  if (availability.length > 0 && availability.every((a) => /OutOfStock|SoldOut|Discontinued/i.test(a))) return "agotado";
  return undefined;
}

/** Reads what the answer says about the store: the lines that name it, their prices and stock words. */
export function compareAnswer(r: Review, question: string, text: string, urls: readonly string[], at: string): GoogleView {
  const stem = fold(r.domain.split(".")[0] ?? r.domain);
  const brand = fold(r.name);
  const names = [stem, brand].filter((x) => x.length >= 4);
  const lines = text.split(/\n+/).map((l) => l.trim()).filter((l) => l !== "");
  const own = lines.filter((l) => names.some((n) => fold(l).includes(n)));
  const hosts = urls.map((u) => {
    try {
      return new URL(u).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  }).filter((h) => h !== "");
  const citesSite = hosts.some((h) => h === r.domain || h.endsWith(`.${r.domain}`));
  const pricesSaid = [...new Set(own.flatMap((l) => visiblePrices(l)))];
  const sitePrices = r.product?.prices ?? [];
  const ownText = own.join(" ").toLowerCase();
  const stockSaid: Stock | undefined = /agotad|sin stock|no disponible|sin existencias/.test(ownText) ? "agotado" : /en stock|disponible|con stock/.test(ownText) ? "disponible" : undefined;
  const site = siteStock(r.product?.availability ?? []);
  return {
    question, at, answered: true,
    mentioned: own.length > 0 || citesSite,
    pricesSaid, sitePrices,
    ...(pricesSaid.length > 0 && sitePrices.length > 0 ? { priceMatch: pricesSaid.some((a) => sitePrices.some((b) => Math.abs(a - b) <= Math.max(1, b * 0.005))) } : {}),
    ...(stockSaid !== undefined ? { stockSaid } : {}),
    ...(site !== undefined ? { siteStock: site } : {}),
    cited: [...new Set(hosts)].slice(0, 8),
    excerpt: shorten(text.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim(), 600),
  };
}

/** At most `max` characters, cut at a word and ended with "…" when cut. */
function shorten(t: string, max: number): string {
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.(-]+$/, "")}…`;
}

/** Asks Google's AI answer the question; NoQuota and other errors are the caller's (the page says the step is paused). */
export async function askGoogle(r: Review, engine: Engine, at = new Date().toISOString()): Promise<GoogleView | undefined> {
  const question = questionFor(r);
  if (question === undefined) return undefined;
  try {
    const answer = await engine.ask(question);
    return compareAnswer(r, question, answer.text, answer.urls, at);
  } catch (error) {
    if (error instanceof NoAiAnswer) return { question, at, answered: false, mentioned: false, pricesSaid: [], sitePrices: r.product?.prices ?? [], cited: [], excerpt: "" };
    throw error;
  }
}
