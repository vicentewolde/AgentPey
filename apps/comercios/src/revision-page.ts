/**
 * The page of the free AI-readiness check, agentpey.com/chile/revision-ia: the
 * form, and the result on the same address (?sitio=...), readable with no
 * JavaScript. The small script only adds copy buttons to the generated files.
 */
import { escapeHtml, guideUrl, scriptJson, STYLE } from "./guia.js";
import { REVIEW_SLUG, type Review, type Status } from "./revision.js";

const TITLE = "¿Las IAs pueden leer tu tienda? Revisión gratis";
const DESCRIPTION = "Escribe tu dominio y en segundos ve si ChatGPT, Claude, Perplexity y Gemini pueden entrar y leer tu tienda: robots.txt, bots de IA, si Google puede citarte, datos de producto, despacho y cambios. Gratis y sin registro, con los archivos para arreglarlo.";
const FULL_DIAGNOSIS = "https://panel.agentpey.com/diagnostico";

const ICON: Record<Status, string> = { ok: "✓", aviso: "!", falla: "✗", info: "·" };
const WORD: Record<Status, string> = { ok: "Bien", aviso: "Revisar", falla: "Falta", info: "Info" };

const PAGE_STYLE = `
.review-form{margin:1.25rem 0}.review-form .vs-label{margin-top:.7rem;font-weight:500}.review-form label{display:block;font-weight:600;margin-bottom:.35rem}.review-form div{display:flex;gap:.5rem}
.review-form input{flex:1;min-width:0;font:inherit;padding:.6rem .7rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg)}
.review-form button,.copy{font:inherit;padding:.6rem 1rem;border:0;border-radius:8px;background:var(--accent);color:var(--bg);font-weight:600;cursor:pointer}
.score{display:flex;align-items:baseline;gap:.6rem;flex-wrap:wrap}.score b{font-size:3rem;line-height:1}
.checks{list-style:none;padding:0;margin:0}.checks li{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:0 0 10px}
.checks h3{display:flex;gap:.5rem;align-items:baseline}.tag{font-size:.78rem;font-weight:700;border-radius:999px;padding:1px 8px;border:1px solid var(--line);white-space:nowrap}
.st-ok .tag{color:#1f7a4d;border-color:#1f7a4d}.st-aviso .tag{color:#9a6a00;border-color:#9a6a00}.st-falla .tag{color:#b3261e;border-color:#b3261e}
@media (prefers-color-scheme:dark){.st-ok .tag{color:#7fd3a6;border-color:#7fd3a6}.st-aviso .tag{color:#f0c46a;border-color:#f0c46a}.st-falla .tag{color:#ff8a80;border-color:#ff8a80}}
.checks p{margin:.35em 0 0}pre{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;overflow-x:auto;font-size:.85rem;white-space:pre-wrap;word-break:break-word}
details{margin:0 0 12px}summary{cursor:pointer;font-weight:600}.copy{padding:.35rem .8rem;font-size:.9rem;margin-top:.4rem}`;

function form(value: string, vs = ""): string {
  return `<form class="review-form" method="get" action="${escapeHtml(guideUrl(REVIEW_SLUG))}">
<label for="sitio">Dirección de tu tienda</label>
<div><input id="sitio" name="sitio" value="${escapeHtml(value)}" placeholder="mitienda.cl" required maxlength="300" inputmode="url" autocomplete="url"><button>Revisar</button></div>
<label for="vs" class="vs-label">Compárala con otra tienda <span class="muted">(opcional, por ejemplo tu competencia)</span></label>
<div><input id="vs" name="vs" value="${escapeHtml(vs)}" placeholder="competencia.cl" maxlength="300" inputmode="url"></div>
</form>`;
}

/** Side by side: the same checks for the site and the one it is compared with. */
export function compareBlock(a: Review, b: Review): string {
  const theirs = new Map(b.checks.map((c) => [c.key, c]));
  const cell = (st: Status | undefined) => (st === undefined ? "—" : `<span class="st-${st}"><span class="tag">${ICON[st]} ${WORD[st]}</span></span>`);
  const rows = a.checks.filter((c) => c.weight > 0).map((c) => {
    const o = theirs.get(c.key);
    const label = o !== undefined && o.label !== c.label ? `${c.label} / ${o.label}` : c.label;
    return `<tr><td>${escapeHtml(label)}</td><td>${cell(c.status)}</td><td>${cell(o?.status)}</td></tr>`;
  }).join("");
  const ahead = b.checks.filter((o) => o.status === "ok" && a.checks.find((c) => c.key === o.key)?.status !== "ok" && o.weight > 0);
  return `<h2>Tú y ${escapeHtml(b.domain)}</h2>
<div class="score"><b>${a.score}</b><span>${escapeHtml(a.domain)}</span><b>${b.score}</b><span>${escapeHtml(b.domain)}</span></div>
<div class="table-wrap"><table><thead><tr><th>Revisión</th><th>${escapeHtml(a.domain)}</th><th>${escapeHtml(b.domain)}</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="muted">${ahead.length === 0 ? `En nada de esto ${escapeHtml(b.domain)} está mejor que tú.` : `${escapeHtml(b.domain)} está mejor en: ${escapeHtml(ahead.map((c) => c.label).join("; "))}. Abajo está qué hacer en cada punto.`} Ojo: esto mide si una IA puede leer cada sitio, no a cuál recomienda.</p>`;
}

function file(title: string, name: string, body: string, note: string): string {
  return `<details><summary>${escapeHtml(title)}</summary><p class="muted">${escapeHtml(note)}</p><pre id="${name}">${escapeHtml(body)}</pre><button class="copy" type="button" data-copy="${name}">Copiar</button></details>`;
}

function result(r: Review): string {
  const counted = r.checks.filter((c) => c.status !== "info" && c.weight > 0);
  const good = counted.filter((c) => c.status === "ok").length;
  const items = r.checks.map((c) => `<li class="st-${c.status}"><h3><span class="tag">${ICON[c.status]} ${WORD[c.status]}</span> ${escapeHtml(c.label)}</h3><p>${escapeHtml(c.found)}</p>${c.fix ? `<p><strong>Qué hacer:</strong> ${escapeHtml(c.fix)}</p>` : ""}</li>`).join("");
  const bots = r.bots.map((b) => `<tr><td>${escapeHtml(b.bot)}</td><td>${escapeHtml(b.owner)}</td><td>${b.kind === "busqueda" ? "Buscar y recomendar" : "Entrenar modelos"}</td><td>${b.allowed ? "Puede entrar" : "<strong>Bloqueado</strong>"}</td></tr>`).join("");
  return `
<h2>${escapeHtml(r.name)} <span class="muted">${escapeHtml(r.domain)}</span></h2>
<div class="score"><b>${r.score}</b><span>de 100 · ${good} de ${counted.length} revisiones bien</span></div>
<p class="muted">Revisado el ${escapeHtml(new Date(r.at).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "long", timeStyle: "short" }))}${r.productUrl ? `. Producto revisado: <a href="${escapeHtml(r.productUrl)}" rel="nofollow">${escapeHtml(new URL(r.productUrl).pathname.slice(0, 80))}</a>` : ""}.</p>
<p class="note">Que una IA pueda leer tu tienda no significa que te recomiende. En 16 tiendas chilenas que revisamos, las que la IA recomendó y las que nunca nombró sacaron puntajes técnicos parecidos. Para saber si te recomiendan de verdad, <a href="${FULL_DIAGNOSIS}">haz el diagnóstico gratis</a>: le preguntamos a las IAs como un comprador y te mostramos quién aparece en tu lugar.</p>
<ul class="checks">${items}</ul>
<h2>Qué bots de IA pueden entrar, según tu robots.txt</h2>
<p class="muted">Los de búsqueda deciden si puedes aparecer en las respuestas. Bloquear los de entrenamiento es decisión tuya: no te saca de las respuestas.</p>
<div class="table-wrap"><table><thead><tr><th>Bot</th><th>De quién</th><th>Para qué</th><th>Tu sitio</th></tr></thead><tbody>${bots}</tbody></table></div>
<h2>Archivos listos para pegar</h2>
<p class="muted">Hechos con lo que encontramos en tu sitio. Revísalos antes de publicarlos.</p>
${file("robots.txt", "f-robots", r.files.robotsTxt, "Líneas para agregar al robots.txt que ya tienes, en la raíz de tu sitio.")}
${file("Datos de tu tienda (JSON-LD)", "f-jsonld", r.files.jsonLd, "Pégalo dentro del <head> de tu página de inicio. En Shopify: Tienda online › Temas › Editar código › theme.liquid.")}
${file("llms.txt (opcional)", "f-llms", r.files.llmsTxt, "Súbelo como /llms.txt. Ninguna IA grande ha confirmado que lo use, así que no suma puntos.")}
<p><a href="${escapeHtml(guideUrl(REVIEW_SLUG))}">Revisar otra tienda</a></p>`;
}

/** The page: the form alone, the form with an error, or the form and a result. */
export function reviewHtml(opts: { value?: string; review?: Review; error?: string; vsValue?: string; vs?: Review; vsError?: string } = {}): string {
  const pageUrl = guideUrl(REVIEW_SLUG);
  const ld = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "Revisión de tiendas para IA de AgentPey",
    url: pageUrl,
    description: DESCRIPTION,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    inLanguage: "es-CL",
    offers: { "@type": "Offer", price: 0, priceCurrency: "CLP" },
    publisher: { "@type": "Organization", name: "AgentPey", url: "https://agentpey.com" },
  };
  const title = opts.review === undefined ? TITLE : `${opts.review.domain}: ${opts.review.score}/100${opts.vs !== undefined ? ` vs ${opts.vs.domain}: ${opts.vs.score}/100` : ""} · Revisión para IA de AgentPey`;
  return `<!doctype html>
<html lang="es-CL">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(DESCRIPTION)}">
${opts.review !== undefined || opts.error !== undefined ? '<meta name="robots" content="noindex">' : '<meta name="robots" content="index, follow, max-snippet:-1">'}
<link rel="canonical" href="${escapeHtml(pageUrl)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(TITLE)}">
<meta property="og:description" content="${escapeHtml(DESCRIPTION)}">
<meta property="og:url" content="${escapeHtml(pageUrl)}">
<script type="application/ld+json">${scriptJson(ld)}</script>
<style>${STYLE}${PAGE_STYLE}</style>
</head>
<body>
<main>
<p class="eyebrow">AgentPey · gratis y sin registro</p>
<h1>¿Las IAs pueden leer tu tienda?</h1>
<p class="lead">Escribe tu dominio. En unos segundos revisamos si los buscadores de ChatGPT, Claude, Perplexity y Gemini pueden entrar, si tus productos dicen precio y stock de forma que una IA los entienda, y si el despacho y los cambios están a la vista. Te dejamos los archivos para arreglar lo que falte.</p>
${form(opts.value ?? "", opts.vsValue ?? "")}
${opts.error !== undefined ? `<p class="note">${escapeHtml(opts.error)}</p>` : ""}
${opts.vsError !== undefined ? `<p class="note">No pudimos revisar ${escapeHtml(opts.vsValue ?? "la otra tienda")}: ${escapeHtml(opts.vsError)}</p>` : ""}
${opts.review !== undefined && opts.vs !== undefined ? compareBlock(opts.review, opts.vs) : ""}
${opts.review !== undefined ? result(opts.review) : `<p class="muted">Leemos solo páginas públicas: tu inicio, robots.txt, llms.txt, sitemap.xml y un producto. No usamos IA para esto y no guardamos tu correo porque no te lo pedimos.</p>
<p class="muted">Importa: en una encuesta de Harris Poll para Mirakl (diciembre de 2026, en EE.UU., Reino Unido, Francia y Alemania), la mitad de quienes compraron por internet en Black Friday usó un asistente de IA, y el 47% dijo que sería menos fiel a una tienda si la IA le encontrara una mejor alternativa. <a href="https://www.mirakl.com/news/holiday-season-2026-half-online-shoppers-used-ai-but-three-in-four-ai-shoppers-hit-problem/" rel="nofollow">Fuente</a>.</p>
<p>¿Quieres saber si la IA <em>recomienda</em> tu tienda, no solo si la puede leer? <a href="${FULL_DIAGNOSIS}">Diagnóstico gratis con preguntas reales a las IAs</a>.</p>`}
<h2 id="metodologia">Cómo lo revisamos</h2>
<ul>
<li><strong>Bots de IA:</strong> leemos tu robots.txt y vemos qué bots de búsqueda y de entrenamiento deja entrar. Solo cuenta como bloqueo un "Disallow: /" para todo el sitio.</li>
<li><strong>Firewall:</strong> pedimos tu página una vez como navegador y otra con el nombre del bot de búsqueda de ChatGPT, y comparamos las respuestas. No salimos desde las direcciones de OpenAI, así que es un aviso, no una certeza.</li>
<li><strong>Datos de producto:</strong> abrimos un producto enlazado desde tu inicio y buscamos schema.org Product con precio, stock y marca.</li>
<li><strong>Tiendas y otros sitios:</strong> si tu sitio no parece una tienda (no tiene carrito ni productos), en vez de despacho y cambios revisamos que muestre precios y preguntas frecuentes.</li>
<li><strong>Comparar:</strong> si escribes otra tienda, revisamos las dos igual y te mostramos en qué está mejor cada una.</li>
<li><strong>El puntaje</strong> suma las revisiones con su peso: bots de búsqueda 20, datos de producto 15, indexable 10, firewall 10, texto sin JavaScript 10, despacho y cambios 10, y el resto entre 3 y 5. Lo que no pudimos revisar queda fuera del cálculo. El llms.txt no suma.</li>
</ul>
<footer><p>Hecho por <a href="https://agentpey.com">AgentPey</a>. También publicamos un <a href="${escapeHtml(guideUrl("estudio-ia-2026"))}">estudio sobre a qué tiendas manda la IA en Chile</a>.</p></footer>
</main>
<script>
document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent); b.textContent = "Copiado"; } catch { b.textContent = "Selecciona y copia"; }
}));
</script>
</body>
</html>
`;
}
