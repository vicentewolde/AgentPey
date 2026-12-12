/**
 * The source map: which kinds of sites the AI assistants read when they
 * answered a buyer's question instead of the store. Assistants recommend what
 * other sites say (marketplaces, price comparators, review and directory sites,
 * media, social networks) as much as what the store says about itself, so the
 * diagnosis turns the cited hosts into a list of places where the store is
 * missing, each with one concrete step. Free and earned presence only: the
 * steps never suggest buying links or mentions.
 */
export type SourceKind = "marketplace" | "comparador" | "resenas" | "medio" | "redes" | "tienda";

const GOOGLE_REVIEWS = /^(maps\.google\.[a-z.]+|g\.page|business\.google\.com)$/;

const KNOWN: readonly [RegExp, SourceKind][] = [
  [GOOGLE_REVIEWS, "resenas"],
  [/(^|\.)(mercadolibre|mercadolivre|falabella|paris|ripley|amazon|aliexpress|temu|shein|linio|dafiti|yapo|ebay|etsy)\./, "marketplace"],
  [/(^|\.)(solotodo|knasta|pricerunner|idealo|kelkoo|comparaonline)\./, "comparador"],
  [/(^|\.)(reclamos|trustpilot|tripadvisor|yelp|superprof|tusclasesparticulares|preply|italki|doctoralia|clutch|capterra|g2|opiniones|reviews)\./, "resenas"],
  [/(^|\.)(youtube|youtu|instagram|facebook|tiktok|reddit|x|twitter|linkedin|pinterest|threads|whatsapp)\./, "redes"],
  [/(^|\.)(latercera|emol|biobiochile|cooperativa|t13|24horas|cnnchile|elmostrador|df|lacuarta|lun|chilevision|meganoticias|publimetro|fayerwayer|xataka|wikipedia|medium|blogspot|wordpress|substack|forbes|elpais|infobae|clarin|bbc)\./, "medio"],
  [/(^|[.-])(blog|revista|noticias|news|magazine|guia|guias)([.-]|$)/, "medio"],
];

/** Search engines and the like: where the assistant searched, not a source to be present in. */
const IGNORED = /(^|\.)(google|bing|duckduckgo|yahoo|brave|search|gstatic|googleusercontent|bit|t)\.[a-z.]+$|(^|\.)(openai|chatgpt|anthropic|claude|perplexity)\.[a-z]+$/;

/** Second-level suffixes under which a site has three labels (mercadolibre.com.co, bbc.co.uk). */
const TWO_LEVEL = /\.(com|co|net|org|gob|gov|edu|ac)\.[a-z]{2}$/;

/** The site a host belongs to: "listado.mercadolibre.cl" → "mercadolibre.cl", "articulo.mercadolibre.com.co" → "mercadolibre.com.co". */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, "");
  if (GOOGLE_REVIEWS.test(h)) return h;
  const labels = h.split(".");
  const keep = TWO_LEVEL.test(h) ? 3 : 2;
  return labels.length <= keep ? h : labels.slice(-keep).join(".");
}

export function sourceKind(host: string): SourceKind {
  const h = host.toLowerCase().replace(/^www\./, "");
  for (const [re, kind] of KNOWN) if (re.test(h)) return kind;
  return "tienda";
}

export const KIND_TEXT: Record<SourceKind, { label: string; action: string; short: string }> = {
  marketplace: {
    label: "Marketplaces",
    action: "La IA manda a comprar ahí. Si ya vendes en alguno, que tu tienda use el mismo nombre en todas partes; si no, evalúa publicar tus productos más buscados.",
    short: "mismo nombre de tienda en todas partes, o publicar ahí lo más buscado",
  },
  comparador: {
    label: "Comparadores de precio",
    action: "La IA compara precios ahí. Revisa si tu tienda puede aparecer con su catálogo y precios al día.",
    short: "aparecer con catálogo y precios al día",
  },
  resenas: {
    label: "Reseñas y directorios",
    action: "Ten un perfil completo con tu sitio y pídele reseñas reales a tus clientes, también en tu Perfil de Empresa de Google.",
    short: "perfil completo y reseñas reales de clientes",
  },
  medio: {
    label: "Medios, blogs y guías",
    action: "La IA repite lo que dicen. Una nota, una lista o una guía donde aparezca tu tienda pesa en sus respuestas: ofréceles un dato o una guía útil, sin pagar por la mención.",
    short: "una nota, lista o guía donde aparezca tu tienda, sin pagar por la mención",
  },
  redes: {
    label: "Redes y videos",
    action: "La IA usa videos y publicaciones. Que tus perfiles enlacen a tu sitio y que tus videos digan el nombre de tu tienda y de tus productos.",
    short: "perfiles que enlacen a tu sitio y videos que nombren tu tienda",
  },
  tienda: {
    label: "Otras tiendas",
    action: "Tu competencia directa. Mira qué muestran sus fichas (precio, stock, despacho) que la IA sí entiende.",
    short: "ver qué muestran sus fichas que la IA entiende",
  },
};

/** The order in which the groups are shown: where a small store can act first. */
const ORDER: readonly SourceKind[] = ["resenas", "medio", "comparador", "marketplace", "redes", "tienda"];

export interface SourceGroup {
  readonly kind: SourceKind;
  readonly label: string;
  readonly action: string;
  /** The step in a few words, for the one-page report. */
  readonly short: string;
  /** Hosts of this kind and how many answers cited each, most cited first. */
  readonly hosts: readonly { domain: string; count: number }[];
}

/** Cited hosts of one answer, without the store's own domain, search engines or repeats. */
export function answerSources(storeDomain: string, urls: readonly string[]): string[] {
  const own = storeDomain.toLowerCase().replace(/^www\./, "");
  const hosts = new Set<string>();
  for (const url of urls) {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      continue;
    }
    if (host === own || host.endsWith(`.${own}`)) continue;
    if (IGNORED.test(host) && !GOOGLE_REVIEWS.test(host)) continue;
    hosts.add(siteOf(host));
  }
  return [...hosts];
}

/** Groups every answer's sources by kind; a host counts once per answer. */
export function sourceMap(answers: readonly (readonly string[])[], perGroup = 6): SourceGroup[] {
  const counts = new Map<string, number>();
  for (const hosts of answers) for (const h of new Set(hosts)) counts.set(h, (counts.get(h) ?? 0) + 1);
  const byKind = new Map<SourceKind, { domain: string; count: number }[]>();
  for (const [domain, count] of counts) {
    const kind = sourceKind(domain);
    byKind.set(kind, [...(byKind.get(kind) ?? []), { domain, count }]);
  }
  return ORDER.filter((k) => byKind.has(k)).map((kind) => ({
    kind,
    ...KIND_TEXT[kind],
    hosts: byKind.get(kind)!.sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain)).slice(0, perGroup),
  }));
}

/**
 * Where a store of a rubro should be present: the sites (not stores) that the
 * AI cited across every answer of the rubro, its stores' questions and the
 * general ones. Counted once per answer; the rubro's own stores left out.
 */
export function rubroPresence(answers: readonly { readonly urls: readonly string[] }[], storeDomains: readonly string[], perGroup = 4): SourceGroup[] {
  const own = new Set(storeDomains.map(siteOf));
  const sources = answers.map((a) => answerSources("", a.urls).filter((h) => !own.has(h)));
  return sourceMap(sources, perGroup).filter((g) => g.kind !== "tienda");
}
