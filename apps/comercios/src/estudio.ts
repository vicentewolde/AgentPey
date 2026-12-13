/**
 * The study "¿A qué tiendas manda a comprar la IA en Chile?", published at
 * agentpey.com/chile/estudio-ia-2026: a fixed page with aggregate numbers only
 * (no small store is named). The figures come from comercios.db (v1, Nov 2026)
 * and from the same 60 questions asked to several assistants (v2, Dec 2026).
 */
import { escapeHtml, guideUrl, longDate, scriptJson, STYLE } from "./guia.js";

export const STUDY_SLUG = "estudio-ia-2026";
export const STUDY_UPDATED = "2026-12-13";
const TITLE = "¿A qué tiendas manda a comprar la IA en Chile?";
const DESCRIPTION = "Estudio de AgentPey: en 1.929 respuestas de asistentes de IA a preguntas de compra en Chile, 3 de cada 4 mandaron a un gran marketplace y 1 de cada 9 al sitio de una pyme. Cada IA recomienda tiendas distintas.";

const V1_RUBROS: readonly [string, number, number, string][] = [
  ["Música y audio", 59, 24, "Falabella, Paris, Mercado Libre"],
  ["Tecnología y gaming", 170, 19, "Falabella, Mercado Libre, Paris"],
  ["Entretención y cultura", 82, 18, "Mercado Libre, Falabella, Buscalibre"],
  ["Alimentos y bebidas", 119, 15, "Jumbo, Lider, Falabella"],
  ["Deportes y outdoor", 143, 14, "Falabella, Lider, Mercado Libre"],
  ["Infantil y juguetería", 110, 14, "Falabella, Lider, Paris"],
  ["Hogar y decoración", 284, 11, "Falabella, Easy, Sodimac"],
  ["Salud y belleza", 255, 11, "Falabella, Mercado Libre, Lider"],
  ["Mascotas", 170, 11, "Mercado Libre, Lider, Easy"],
  ["Ferretería", 116, 7, "Sodimac, Easy, Falabella"],
  ["Moda y accesorios", 66, 5, "Falabella, Ripley, Mercado Libre"],
  ["Automotriz", 123, 4, "Easy, Mercado Libre, Lider"],
  ["Vestuario y calzado", 232, 1, "Falabella, Ripley, Lider"],
];

/** v2, the 18 questions answered by all four assistants: [name, big marketplace %, small store %, sites per answer, Falabella %]. */
const V2_ENGINES: readonly [string, number, number, string, number][] = [
  ["Claude", 100, 28, "6,3", 100],
  ["ChatGPT", 56, 39, "2,9", 22],
  ["Gemini", 72, 83, "7,9", 61],
  ["Perplexity", 72, 72, "7,2", 50],
];

export function studyHtml(): string {
  const pageUrl = guideUrl(STUDY_SLUG);
  const ld = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: TITLE,
    description: DESCRIPTION,
    datePublished: STUDY_UPDATED,
    dateModified: STUDY_UPDATED,
    inLanguage: "es-CL",
    url: pageUrl,
    author: { "@type": "Organization", name: "AgentPey", url: "https://agentpey.com" },
    publisher: { "@type": "Organization", name: "AgentPey", url: "https://agentpey.com" },
  };
  const rubroRows = V1_RUBROS.map(([r, n, p, top]) => `<tr><td>${escapeHtml(r)}</td><td>${n}</td><td>${p} %</td><td>${escapeHtml(top)}</td></tr>`).join("");
  const engineRows = V2_ENGINES.map(([e, big, pyme, sites, fal]) => `<tr><td>${e}</td><td>${big} %</td><td>${pyme} %</td><td>${sites}</td><td>${fal} %</td></tr>`).join("");
  return `<!doctype html>
<html lang="es-CL">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(TITLE)} · Estudio AgentPey 2026</title>
<meta name="description" content="${escapeHtml(DESCRIPTION)}">
<meta name="robots" content="index, follow, max-snippet:-1">
<link rel="canonical" href="${escapeHtml(pageUrl)}">
<meta property="og:type" content="article">
<meta property="og:title" content="${escapeHtml(TITLE)}">
<meta property="og:description" content="${escapeHtml(DESCRIPTION)}">
<meta property="og:url" content="${escapeHtml(pageUrl)}">
<meta property="article:modified_time" content="${STUDY_UPDATED}">
<script type="application/ld+json">${scriptJson(ld)}</script>
<style>${STYLE}</style>
</head>
<body>
<main>
<p class="eyebrow">Estudio AgentPey · <time datetime="${STUDY_UPDATED}">${longDate(STUDY_UPDATED)}</time></p>
<h1>${escapeHtml(TITLE)}</h1>
<p class="lead">Le hicimos a asistentes de IA (Claude, ChatGPT, Gemini y Perplexity) las preguntas que haría un comprador en Chile, sin nombrar ninguna tienda, y contamos a qué sitios los mandaron. Son 1.929 respuestas sobre 336 pymes con tienda online, de noviembre, y una segunda medición con 60 preguntas iguales para todas las IAs, de diciembre.</p>

<h2>Lo principal</h2>
<ul>
<li><strong>La IA mandó al comprador al sitio de la pyme en 1 de cada 9 respuestas</strong> (209 de 1.929, 11 %).</li>
<li><strong>En 3 de cada 4 respuestas (74 %) apareció al menos un gran marketplace o multitienda:</strong> Falabella, Mercado Libre, Paris o Ripley.</li>
<li><strong>Falabella apareció en más de la mitad de las respuestas</strong> (1.008 de 1.929). Le siguen Lider (699), Mercado Libre (686), Ripley (606), Paris (535), Easy (525) y Sodimac (420).</li>
<li><strong>Con preguntas generales de cada rubro, 117 de 127 respuestas (92 %)</strong> mandaron a un gran marketplace.</li>
<li><strong>Reseñas, medios y comparadores casi no aparecen:</strong> 2.914 menciones de marketplaces, contra 59 de comparadores, 48 de medios y 41 de sitios de reseñas.</li>
<li><strong>Cada IA recomienda tiendas distintas.</strong> Con las mismas preguntas, Gemini y Perplexity nombraron muchas más tiendas chicas que Claude, y las IAs casi nunca coincidieron en qué pyme recomendar.</li>
</ul>

<h2>Por rubro (noviembre, rubros con 40 o más respuestas)</h2>
<div class="table-wrap"><table><thead><tr><th>Rubro</th><th>Respuestas</th><th>Mandó al sitio de la pyme</th><th>Los que más aparecieron</th></tr></thead><tbody>${rubroRows}</tbody></table></div>

<h2>Las mismas preguntas en varias IAs (diciembre)</h2>
<p>60 preguntas de compra (12 rubros, 5 por rubro), iguales para todas. Claude y ChatGPT respondieron las 60; Gemini 27 y Perplexity 21, porque se acabó el cupo de sus planes gratis. La tabla compara las 18 preguntas que respondieron las cuatro. Grok quedó fuera: alcanzó solo 4 respuestas.</p>
<div class="table-wrap"><table><thead><tr><th>IA</th><th>Nombró un gran marketplace</th><th>Nombró una pyme de la muestra</th><th>Sitios por respuesta</th><th>Nombró Falabella</th></tr></thead><tbody>${engineRows}</tbody></table></div>
<ul>
<li><strong>El resultado depende mucho de la IA.</strong> Claude nombró a Falabella en todas las respuestas. Gemini nombró al menos una pyme de la muestra en 83 % de las respuestas, contra 28 % en Claude.</li>
<li><strong>No coinciden en qué pyme recomendar.</strong> En 10 de las 18 preguntas, ninguna pyme fue nombrada por más de una IA, y nunca coincidieron las cuatro. Estar en las respuestas de una IA no asegura estar en las de otra.</li>
<li><strong>Lo que se repite:</strong> Falabella, Mercado Libre, Paris, Lider, Sodimac y Ripley son los más nombrados en todas.</li>
</ul>

<h2>Qué puede hacer una pyme</h2>
<ol>
<li><strong>Que la IA pueda leer su catálogo:</strong> precio, stock, marca y despacho en datos estructurados de cada producto.</li>
<li><strong>Estar donde la IA busca:</strong> el mismo nombre de tienda en todas partes, y perfil y reseñas reales en Google y en los directorios de su rubro.</li>
<li><strong>Medir en varias IAs:</strong> las respuestas cambian de una IA a otra y de una semana a otra. Diagnóstico gratis en <a href="https://panel.agentpey.com/diagnostico">panel.agentpey.com/diagnostico</a>.</li>
</ol>

<h2 id="metodologia">Cómo se hizo</h2>
<ul>
<li><strong>Noviembre (12 al 21):</strong> 336 pymes chilenas con tienda online, de las listas públicas de participantes de Black Friday y Cyber. Para cada tienda, una IA escribió preguntas de compra a partir de su catálogo, sin nombrarla. Se respondieron con búsqueda web en Claude (API) y en modelos de OpenAI (Codex CLI con un plan de ChatGPT, que no es idéntico a la app); Gemini, en pocas preguntas (46). La mayoría de las respuestas es de Claude (1.479), luego ChatGPT (404). Además hubo 127 preguntas generales por rubro.</li>
<li><strong>Diciembre (12 y 13):</strong> 60 preguntas escritas a mano, iguales para todas las IAs. Claude y ChatGPT se consultaron por línea de comandos (Claude Code y Codex CLI), con una instrucción de asistente de compras. Gemini y Perplexity, en su sitio web, en modo temporal o incógnito, solo con la pregunta. No es una comparación perfecta.</li>
<li><strong>Qué cuenta como "mandó al sitio de la pyme":</strong> que la respuesta escriba su dominio o enlace a una página de su sitio. En diciembre, las grandes tiendas cuentan también si se nombran sin enlace. La clasificación de sitios (marketplace, medio, reseñas) es automática.</li>
<li><strong>Límites:</strong> es una muestra con fecha y no un ranking. Las respuestas de la IA cambian de una vez a otra, y la medición de diciembre es chica (18 preguntas en común).</li>
<li><strong>Relación con AgentPey:</strong> AgentPey ayuda a pymes a aparecer en las respuestas de la IA. No nombramos a ninguna pyme en este estudio y nadie pagó por aparecer.</li>
</ul>

<footer>
<p>Hecho por <a href="https://agentpey.com">AgentPey</a>. Puedes citar estos datos nombrando a AgentPey y enlazando a esta página. Tiendas por rubro: <a href="${escapeHtml(guideUrl())}">guías de AgentPey</a>.</p>
</footer>
</main>
</body>
</html>
`;
}
