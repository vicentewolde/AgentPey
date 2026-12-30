/**
 * Google's AI answer (AI Overviews) as one more engine of the quick diagnosis,
 * read through SerpApi: the AI block on top of a google.cl search, with the
 * sites it cites. Needs SERPAPI_API_KEY; without it the engine is left out.
 *
 * One question can cost two SerpApi searches: when the block only comes as a
 * page_token, it must be fetched right away with engine=google_ai_overview
 * (the token expires within a minute). Before each question the engine asks
 * SerpApi's account endpoint, which is free, whether two searches are left,
 * so it never runs past the plan.
 *
 * Untested against a live key until AgentPey has one: the response shape comes
 * from SerpApi's documentation (serpapi.com/ai-overview, read 28-dic-2026).
 */
import type { Engine, EngineAnswer } from "./diagnostico.js";

/** Google showed no AI answer for the question: it counts as neither yes nor no. */
export class NoAiAnswer extends Error {}
/** The plan has no searches left to spend (past the reserve). */
export class NoQuota extends Error {}

interface Block {
  readonly type?: string;
  readonly title?: string;
  readonly snippet?: string;
  readonly list?: readonly Block[];
  readonly text_blocks?: readonly Block[];
  readonly snippet_links?: readonly { link?: string }[];
}

interface Overview {
  readonly text_blocks?: readonly Block[];
  readonly references?: readonly { title?: string; link?: string; source?: string }[];
  readonly page_token?: string;
  readonly error?: string;
}

/**
 * Google's screen-reader markers that SerpApi keeps in the text ("[Inicio del
 * resaltado]", "Ir al cuadro de diálogo del panel de producto…"), and the space
 * they leave before punctuation.
 */
export function cleanOverviewText(t: string): string {
  return t
    .replace(/\[(?:inicio|fin) del resaltado\]|\[(?:start|end) of highlight\]/gi, "")
    .replace(/\s*(?:Ir al cuadro de diálogo|Abre el cuadro de diálogo|Go to the dialog|Open the dialog)[^.\n]*\.?/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([.,;:)])/g, "$1")
    .replace(/\( +/g, "(")
    .trim();
}

/** The text and the cited links of an ai_overview block; undefined when it holds no text. */
export function readOverview(o: Overview | undefined): EngineAnswer | undefined {
  if (o === undefined || o.text_blocks === undefined || o.text_blocks.length === 0) return undefined;
  const lines: string[] = [];
  const urls = new Set<string>();
  const walk = (blocks: readonly Block[]) => {
    for (const b of blocks) {
      for (const t of [b.title, b.snippet]) if (typeof t === "string" && cleanOverviewText(t) !== "") lines.push(cleanOverviewText(t));
      for (const l of b.snippet_links ?? []) if (typeof l.link === "string") urls.add(l.link);
      if (b.list !== undefined) walk(b.list);
      if (b.text_blocks !== undefined) walk(b.text_blocks);
    }
  };
  walk(o.text_blocks);
  for (const r of o.references ?? []) {
    if (typeof r.link === "string") urls.add(r.link);
    if (typeof r.title === "string" && cleanOverviewText(r.title) !== "") lines.push(cleanOverviewText(r.title));
  }
  return { engine: "google", text: lines.join("\n"), urls: [...urls] };
}

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

/** `keepLeft`: searches it never spends, so another user of the same plan (the quick diagnosis) keeps them. */
export function googleAiEngine(apiKey: string, http: Fetch = (u) => fetch(u, { signal: AbortSignal.timeout(60_000) }), keepLeft = 0): Engine {
  const call = async (params: Record<string, string>): Promise<Record<string, unknown>> => {
    const url = `https://serpapi.com/search.json?${new URLSearchParams({ ...params, api_key: apiKey })}`;
    const res = await http(url);
    if (!res.ok) throw new Error(`SerpApi respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as Record<string, unknown>;
    if (typeof data["error"] === "string") throw new Error(`SerpApi: ${data["error"]}`);
    return data;
  };
  return {
    name: "google",
    async ask(question) {
      const account = await http(`https://serpapi.com/account.json?${new URLSearchParams({ api_key: apiKey })}`);
      if (!account.ok) throw new Error(`SerpApi (cuenta) respondió ${account.status}`);
      const left = ((await account.json()) as { total_searches_left?: number; plan_searches_left?: number });
      if ((left.total_searches_left ?? left.plan_searches_left ?? 0) < 2 + keepLeft) throw new NoQuota("SerpApi: no quedan búsquedas este mes");

      const data = await call({ engine: "google", q: question, google_domain: "google.cl", gl: "cl", hl: "es" });
      let overview = data["ai_overview"] as Overview | undefined;
      if (overview?.page_token !== undefined && (overview.text_blocks?.length ?? 0) === 0) {
        const more = await call({ engine: "google_ai_overview", page_token: overview.page_token });
        overview = (more["ai_overview"] as Overview | undefined) ?? (more as Overview);
      }
      const answer = readOverview(overview);
      if (answer === undefined) throw new NoAiAnswer("Google no mostró respuesta con IA");
      return answer;
    },
  };
}
