/**
 * Pages for store owners of one rubro ("¿La IA recomienda tu tienda de
 * mascotas?"), published at agentpey.com/chile/<slug>: what we saw when we
 * asked Google's AI answer real buying questions of that rubro, why a store
 * that reads well can still be left out, and the free review with the rubro
 * carried along. Only rubros where we have run the test get a page: every
 * figure on it comes from that run, with its date.
 */
import { escapeHtml, guideUrl, scriptJson, STYLE } from "./guia.js";
import { REVIEW_SLUG } from "./revision.js";

export interface RubroPage {
  readonly slug: string;
  /** The rubro as the review's contact form records it. */
  readonly rubro: string;
  readonly updated: string;
  readonly title: string;
  readonly description: string;
  readonly h1: string;
  readonly lead: string;
  /** What we did and saw, one fact per line, each with its source. */
  readonly findings: readonly string[];
  /** The buying questions we asked, as a buyer types them. */
  readonly questions: readonly string[];
  readonly steps: readonly { readonly title: string; readonly text: string }[];
  readonly closing: string;
}

/**
 * Mascotas: the 28-dic-2026 run (proyecto-vida/clientes/CORREOS-MASCOTAS-GOOGLE-2026-12-28.md):
 * one buying question per store, nine stores of our base with a public email,
 * asked to Google's AI answer through SerpApi; scores from /chile/revision-ia the same day.
 */
export const RUBRO_PAGES: readonly RubroPage[] = [
  {
    slug: "ia-para-tiendas-de-mascotas",
    rubro: "mascotas",
    updated: "2026-12-29",
    title: "¿La IA recomienda tu tienda de mascotas? Revísalo gratis",
    description: "Le hicimos a Google preguntas de compra de mascotas: su respuesta con IA nombró a 5 de 9 tiendas, y una de las que dejó fuera saca 100/100 técnico. Revisa gratis si las IAs pueden leer y recomendar tu tienda.",
    h1: "¿La IA recomienda tu tienda de mascotas?",
    lead: "Cada vez más gente pregunta a Google, ChatGPT o Gemini dónde comprar el antipulgas, la comida o el rascador. La IA responde con unos pocos nombres. Esto es lo que vimos al preguntarle por tiendas de mascotas en Chile.",
    findings: [
      "El 28 de diciembre de 2026 le hicimos a Google una pregunta de compra por cada una de 9 tiendas de mascotas de nuestra base.",
      "Su respuesta con IA nombró a 5 de esas 9 tiendas. A las otras 4 no las nombró.",
      "Una de las 4 que quedaron fuera saca 100 de 100 en nuestra revisión técnica: las IAs la pueden leer sin problema. Otra ofrece despacho gratis desde un monto más bajo que el de las tiendas que Google nombró en esa respuesta.",
      "O sea: que tu sitio se lea bien es el primer paso, pero no basta. Google arma su respuesta con las páginas que cita, así que también importa estar en esas páginas.",
    ],
    questions: [
      "Dónde comprar Bravecto online en Chile con despacho",
      "Tienda de mascotas online con despacho express en Santiago",
      "Tienda de mascotas online con despacho gratis en Chile",
      "Suscripción de alimento para gatos con envío mensual en Chile",
    ],
    steps: [
      { title: "1. Revisa si las IAs pueden leer tu tienda", text: "Gratis y en segundos: bots de IA, precio y stock en tus productos, despacho y cambios a la vista, y si el precio que lee la IA es el que ve tu cliente." },
      { title: "2. Pregúntale a Google por tu producto", text: "Al final de la revisión puedes ver qué dice la respuesta con IA de Google sobre tu producto: si te nombra, qué precio dice y si dice que hay stock." },
      { title: "3. Ve qué hacer primero", text: "Si quieres, te damos una asesoría gratis de 20 minutos con lo que más te conviene arreglar, y te ayudamos a dejar listo tu perfil de empresa en ChatGPT." },
    ],
    closing: "Antes competías por la primera página de Google. Ahora compites por ser uno de los pocos nombres que la IA menciona.",
  },
];

export function rubroPage(slug: string): RubroPage | undefined {
  return RUBRO_PAGES.find((p) => p.slug === slug);
}

export function rubroHtml(p: RubroPage): string {
  const url = guideUrl(p.slug);
  const ld = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: p.title,
    url,
    description: p.description,
    inLanguage: "es-CL",
    dateModified: p.updated,
    publisher: { "@type": "Organization", name: "AgentPey", url: "https://agentpey.com" },
  };
  return `<!doctype html>
<html lang="es-CL">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(p.title)}</title>
<meta name="description" content="${escapeHtml(p.description)}">
<meta name="robots" content="index, follow, max-snippet:-1">
<link rel="canonical" href="${escapeHtml(url)}">
<meta property="og:type" content="article">
<meta property="og:title" content="${escapeHtml(p.title)}">
<meta property="og:description" content="${escapeHtml(p.description)}">
<meta property="og:url" content="${escapeHtml(url)}">
<script type="application/ld+json">${scriptJson(ld)}</script>
<style>${STYLE}
.review-form{margin:1.25rem 0}.review-form label{display:block;font-weight:600;margin-bottom:.35rem}.review-form div{display:flex;gap:.5rem}
.review-form input{flex:1;min-width:0;font:inherit;padding:.6rem .7rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg)}
.review-form button{font:inherit;padding:.6rem 1rem;border:0;border-radius:8px;background:var(--accent);color:var(--bg);font-weight:600;cursor:pointer}
.box{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:0 0 12px}.box p{margin:.4em 0 0}
.closing{font-size:1.15rem;font-weight:600;margin:2em 0}</style>
</head>
<body>
<main>
<p class="eyebrow">AgentPey · para tiendas de ${escapeHtml(p.rubro)}</p>
<h1>${escapeHtml(p.h1)}</h1>
<p class="lead">${escapeHtml(p.lead)}</p>
<form class="review-form" method="get" action="${escapeHtml(guideUrl(REVIEW_SLUG))}">
<label for="sitio">Revisa tu tienda gratis</label>
<div><input id="sitio" name="sitio" placeholder="mitienda.cl" required maxlength="300" inputmode="url" autocomplete="url"><button>Revisar gratis</button></div>
<input type="hidden" name="rubro" value="${escapeHtml(p.rubro)}">
</form>
<h2>Lo que vimos</h2>
<ul>${p.findings.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>
<h2>Las preguntas que hicimos</h2>
<p class="muted">Hicimos una por tienda, como las escribe un comprador. Aquí van 4 de las 9. La respuesta de Google cambia de una búsqueda a otra: esto es lo que salió ese día.</p>
<ul>${p.questions.map((q) => `<li>${escapeHtml(q)}</li>`).join("")}</ul>
<h2>Cómo saber dónde estás tú</h2>
${p.steps.map((s) => `<div class="box"><h3>${escapeHtml(s.title)}</h3><p>${escapeHtml(s.text)}</p></div>`).join("")}
<p class="closing">${escapeHtml(p.closing)}</p>
<p><a href="${escapeHtml(guideUrl(REVIEW_SLUG))}?rubro=${encodeURIComponent(p.rubro)}">Ir a la revisión gratis</a> · <a href="${escapeHtml(guideUrl("mascotas"))}">Tiendas online para mascotas en Chile</a></p>
<footer><p>Hecho por <a href="https://agentpey.com">AgentPey</a>. Actualizado el ${escapeHtml(new Date(`${p.updated}T12:00:00Z`).toLocaleDateString("es-CL", { dateStyle: "long", timeZone: "America/Santiago" }))}.</p></footer>
</main>
</body>
</html>
`;
}
