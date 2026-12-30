/**
 * The page of the free AI-readiness check, agentpey.com/chile/revision-ia: the
 * form, and the result on the same address (?sitio=...), readable with no
 * JavaScript. It uses the site's design system (/brand/agentpey.css), always
 * dark like the landing, and the result can be shared: a LinkedIn link that
 * needs no script, and, with JavaScript, an image drawn in the browser
 * (download or the phone's share sheet), a copied link and a PDF via print.
 */
import { escapeHtml, guideUrl, scriptJson } from "./guia.js";
import { CONTACT_SLUG, INTERESTS } from "./revision-contacto.js";
import type { GoogleView } from "./revision-google.js";
import { REVIEW_SLUG, type Review, type Status } from "./revision.js";

/** How many other sites one review compares against. */
export const MAX_COMPARE = 3;

const TITLE = "¿Las IAs pueden leer tu tienda? Revisión gratis";
const DESCRIPTION = "Escribe tu dominio y en segundos ve si ChatGPT, Claude, Perplexity y Gemini pueden entrar y leer tu tienda: robots.txt, bots de IA, si Google puede citarte, datos de producto, despacho y cambios. Gratis y sin registro, con los archivos para arreglarlo.";
const FULL_DIAGNOSIS = "https://panel.agentpey.com/diagnostico";
const ORIGIN = new URL(guideUrl()).origin;
const OG_IMAGE = `${ORIGIN}/brand/revision-ia-og.png`;

const ICON: Record<Status, string> = { ok: "✓", aviso: "!", falla: "✗", info: "·" };
const WORD: Record<Status, string> = { ok: "Bien", aviso: "Revisar", falla: "Falta", info: "Info" };
const PILL: Record<Status, string> = { ok: "ap-ok", aviso: "ap-warn", falla: "ap-bad", info: "ap-info" };

const pill = (st: Status) => `<span class="ap-pill ${PILL[st]} st-${st}"><span class="tag">${ICON[st]} ${WORD[st]}</span></span>`;

/** One line on what the score means, written so it reads right when shared. */
export function verdict(score: number): string {
  if (score >= 90) return "Las IAs pueden leer muy bien esta tienda";
  if (score >= 75) return "Las IAs la pueden leer, con puntos por mejorar";
  if (score >= 50) return "A las IAs les cuesta leer esta tienda";
  return "Las IAs casi no pueden leer esta tienda";
}
const tier = (score: number) => (score >= 90 ? "hi" : score >= 75 ? "mid" : "lo");

const LOGO = `<svg viewBox="0 0 512 512" aria-hidden="true"><defs><mask id="ap-cut" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512"><rect width="512" height="512" fill="#fff"/><path d="M378 112l54 54" stroke="#000" stroke-width="60"/></mask></defs><g mask="url(#ap-cut)" fill="none" stroke="currentColor" stroke-width="60"><path d="M72 416 196 96h86v320"/><path d="M136 282h146"/><path d="M282 112h96"/><path d="M432 166v84l-48 48H282"/></g></svg>`;

const PAGE_STYLE = `
html{background:var(--ap-bg)}
body.ap{background:var(--ap-bg)}
.rv-main{padding-block:28px 72px}
.rv-sec{margin-top:clamp(48px,8vw,72px)}
.ap .rv-sec>h2{margin-bottom:8px}
.ap .rv-sec>.ap-muted{margin-bottom:18px;max-width:62ch}
.ap .rv-eyebrow{font-size:.8125rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--ap-ink-2)}
.ap .ap-grad{background:var(--ap-grad);-webkit-background-clip:text;background-clip:text;color:transparent}
.ap .nav-cta{padding:6px 16px;border-radius:var(--ap-pill);background:var(--ap-ink);color:var(--ap-bg)!important}
/* intro and form */
.rv-intro{text-align:center;padding-block:clamp(40px,10vw,96px) 8px}
.rv-intro h1{font-size:clamp(2.4rem,7vw,4.4rem);line-height:1.04;letter-spacing:-.03em}
.ap .rv-intro .ap-sub{margin:18px auto 0;max-width:40ch}
.ap-hide-label{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.review-form{display:grid;gap:12px;margin:28px auto 0;max-width:620px;text-align:left}
.review-form .rv-row{display:flex;gap:8px}
.review-form .rv-row input{flex:1;min-width:0;min-height:52px;border-radius:var(--ap-pill);padding-inline:20px;font-size:1.0625rem}
.review-form button{min-height:52px;padding-inline:26px}
.review-form label{font-size:.875rem;font-weight:600}
.review-form .vs-label{font-weight:500;color:var(--ap-ink-2)}
.rv-facts{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:22px}
/* the result card */
.rv-hero{position:relative;overflow:hidden;margin-top:12px;border-radius:28px;padding:clamp(24px,5vw,48px);background:radial-gradient(110% 80% at 100% 0%,rgba(41,151,255,.30),transparent 60%),radial-gradient(90% 70% at 0% 100%,rgba(109,242,192,.16),transparent 60%),#0b0b0d;box-shadow:inset 0 0 0 1px #232326}
.rv-hero-grid{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:24px 40px;align-items:center}
.rv-hero h1{font-size:clamp(2rem,5.6vw,3.6rem);line-height:1.04;letter-spacing:-.03em;margin-top:10px;overflow-wrap:anywhere}
.ap .rv-domain{margin-top:4px;color:var(--ap-ink-2);font-size:1.0625rem}
.ap .rv-verdict{margin-top:18px;font-family:var(--ap-display);font-weight:600;font-size:clamp(1.25rem,2.8vw,1.6rem);line-height:1.2;letter-spacing:-.02em;max-width:24ch}
.rv-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}
.rv-chips .ap-pill{font-size:.875rem;padding:5px 12px}
.rv-ring{position:relative;width:clamp(170px,30vw,220px);aspect-ratio:1}
.rv-ring svg{width:100%;height:100%;transform:rotate(-90deg)}
.rv-ring .track{stroke:#232326}
.rv-ring .bar{stroke:url(#rv-g);stroke-linecap:round;transition:stroke-dashoffset 1.2s cubic-bezier(.2,.7,.2,1)}
.rv-ring.lo .bar{stroke:#ff6961}.rv-ring.mid .bar{stroke:#ffb340}
.rv-ring-num{position:absolute;inset:0;display:grid;place-content:center;text-align:center}
.rv-ring-num b{font-family:var(--ap-display);font-weight:700;font-size:clamp(3.2rem,8vw,4.4rem);line-height:1;letter-spacing:-.04em;font-variant-numeric:tabular-nums}
.rv-ring-num span{color:var(--ap-ink-2);font-size:.9375rem;margin-top:4px}
.ap .rv-meta{margin-top:22px;color:var(--ap-ink-2);font-size:.8125rem;overflow-wrap:anywhere}
.rv-meta a{color:var(--ap-ink-2);text-decoration:underline;text-underline-offset:3px}
.rv-brand{position:absolute;top:clamp(18px,3vw,28px);right:clamp(18px,3vw,28px);display:flex;align-items:center;gap:6px;color:var(--ap-ink-2);font-family:var(--ap-display);font-weight:600;font-size:.875rem}
.rv-brand svg{width:16px;height:16px}
@media (max-width:640px){.rv-hero-grid{grid-template-columns:1fr;text-align:center}.rv-hero-grid>*{justify-self:center}.rv-chips{justify-content:center}.rv-verdict{margin-inline:auto}.rv-ring{order:-1;margin-top:18px}.rv-brand{left:0;right:0;justify-content:center}}
/* sharing */
.rv-share{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}
.rv-share .ap-btn{min-height:44px}
.rv-share .js-only{display:none}
.rv-sec .review-form{margin-left:0}
@media (max-width:560px){.rv-share{display:grid;grid-template-columns:1fr 1fr}.rv-share .rv-li{grid-column:1/-1}.rv-share .ap-btn{font-size:.9375rem;padding-inline:12px}}
.js .rv-share .js-only{display:inline-flex}
.ap .rv-share-note{margin-top:10px;font-size:.8125rem;color:var(--ap-ink-2)}
.rv-li{background:#0a66c2!important;color:#fff!important}
.rv-nets{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px}
.ap .rv-nets>span{font-size:.875rem;color:var(--ap-ink-2);margin-right:4px}
.rv-nets a{display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:0 16px;border-radius:var(--ap-pill);background:var(--ap-surface);color:var(--ap-ink);font-size:.9375rem;font-weight:600;text-decoration:none}
.rv-nets a:hover{background:var(--ap-surface-2)}
.rv-nets svg{width:16px;height:16px}
.rv-try{margin-top:22px;border-radius:var(--ap-radius);padding:clamp(20px,3.4vw,28px);background:radial-gradient(120% 140% at 100% 0,rgba(41,151,255,.28),transparent 60%),var(--ap-surface);display:grid;gap:10px}
.ap .rv-try h2{font-size:clamp(1.25rem,2.6vw,1.625rem)}
.ap .rv-try p{color:var(--ap-ink-2)}
.rv-try form{display:flex;gap:8px;flex-wrap:wrap}
.rv-try input{flex:1 1 220px;min-width:0;min-height:48px;border-radius:var(--ap-pill);padding-inline:18px;font-size:1rem}
.rv-try button{min-height:48px}
.rv-print-cta{display:none}
.rv-li svg{width:18px;height:18px}
/* what to fix first */
.rv-fix{list-style:none;padding:0;margin:0;display:grid;gap:12px;counter-reset:fix}
.rv-fix li{counter-increment:fix;display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 16px;background:var(--ap-surface);border-radius:var(--ap-radius);padding:20px 22px}
.rv-fix li::before{content:counter(fix);grid-row:span 3;display:grid;place-content:center;width:40px;height:40px;border-radius:50%;background:var(--ap-grad);color:#000;font-family:var(--ap-display);font-weight:700;font-size:1.125rem}
.rv-fix h3{font-size:1.125rem}
.rv-fix p{color:var(--ap-ink-2);font-size:.9375rem}
.rv-fix .rv-do{color:var(--ap-ink)}
.ap .rv-allgood{background:var(--ap-ok-soft);color:var(--ap-ink);border-radius:var(--ap-radius);padding:20px 22px}
/* every check */
.checks{list-style:none;padding:0;margin:0;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))}
.checks li{background:var(--ap-surface);border-radius:var(--ap-radius);padding:18px 20px;display:grid;gap:8px;align-content:start}
.checks h3{font-size:1.0625rem;line-height:1.25;display:grid;gap:8px;justify-items:start}
.checks p{color:var(--ap-ink-2);font-size:.9375rem;overflow-wrap:anywhere}
.checks .rv-do{color:var(--ap-ink)}
.checks li.st-falla{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ap-bad) 45%,transparent)}
.checks li.st-aviso{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ap-warn) 40%,transparent)}
.rv-group{margin-top:28px}
.rv-group h3.rv-gh{font-size:.8125rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--ap-ink-2);margin-bottom:12px}
/* compare */
.rv-bars{display:grid;gap:12px;margin:18px 0 22px}
.rv-bar{display:grid;grid-template-columns:minmax(0,12rem) minmax(0,1fr) 3ch;gap:14px;align-items:center}
.rv-bar span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rv-bar i{display:block;height:12px;border-radius:999px;background:var(--ap-surface-2);overflow:hidden}
.rv-bar i b{display:block;height:100%;border-radius:999px;background:var(--ap-ink-2)}
.rv-bar.me i b{background:var(--ap-grad)}
.rv-bar strong{font-family:var(--ap-display);font-variant-numeric:tabular-nums;text-align:right}
@media (max-width:560px){.rv-bar{grid-template-columns:minmax(0,1fr) 3ch}.rv-bar i{grid-column:1/-1;grid-row:2}}
.score{display:none}
.rv-cmp td:first-child{min-width:12rem}
@media (max-width:560px){.rv-cmp .wd{display:none}.rv-cmp .ap-table th,.rv-cmp .ap-table td{padding:10px 8px;font-size:.875rem}.rv-cmp td:first-child{min-width:0;width:55%}.rv-cmp th:not(:first-child){font-size:.6875rem;max-width:5.5rem;overflow-wrap:anywhere}.rv-cmp .rv-cell{padding:3px 8px}}
/* boxes, Google, contact */
.box{background:var(--ap-surface);border-radius:var(--ap-radius);padding:clamp(20px,3.4vw,28px);display:grid;gap:12px}
.box p{margin:0}
.box .ap-muted{font-size:.9375rem}
.rv-g-line{display:flex;gap:10px;align-items:flex-start}
.rv-g-line .ap-pill{flex:none;margin-top:2px}
.ask{justify-self:start}
details.rv-more{background:var(--ap-bg);border-radius:var(--ap-radius-sm);padding:12px 16px}
details.rv-more summary{cursor:pointer;font-weight:600}
.excerpt{white-space:pre-line;margin-top:10px!important;color:var(--ap-ink-2);font-size:.9375rem}
.offers{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));margin-bottom:12px}
.offers .box{gap:6px}
.offers .box strong{font-family:var(--ap-display);font-size:1.125rem;letter-spacing:-.015em}
.contact{gap:14px}
.contact .ap-choice{background:var(--ap-bg)}
.contact textarea{min-height:80px}
.contact button{justify-self:start}
.hp{position:absolute;left:-9999px}
.rv-cta{background:linear-gradient(135deg,#176bff,#0f4fd1);color:#fff;border-radius:var(--ap-radius);padding:clamp(22px,4vw,36px);display:grid;gap:12px}
.ap .rv-cta h2,.ap .rv-cta p{color:#fff}
.ap .rv-cta a.ap-btn{background:#fff;color:#000;justify-self:start}
/* files, bots, method */
details.rv-file{background:var(--ap-surface);border-radius:var(--ap-radius);padding:16px 20px;margin-bottom:12px}
details.rv-file summary{cursor:pointer;font-weight:600}
details.rv-file pre{margin:12px 0 0;padding:14px;border-radius:var(--ap-radius-sm);background:var(--ap-bg);font:.8125rem/1.5 var(--ap-mono);white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto}
details.rv-file p{margin-top:8px;color:var(--ap-ink-2);font-size:.9375rem}
.copy{margin-top:10px}
.rv-method ul{margin:0;padding-left:1.1rem;display:grid;gap:10px;color:var(--ap-ink-2);font-size:.9375rem}
.rv-method strong{color:var(--ap-ink)}
.rv-bots td:last-child{white-space:nowrap}
@media print{
  :root,:root[data-theme="dark"]{--ap-bg:#fff;--ap-surface:#f5f5f7;--ap-surface-2:#e8e8ed;--ap-ink:#1d1d1f;--ap-ink-2:#555;--ap-hair:#d2d2d7;--ap-ok-soft:#e8f6ee;--ap-ok:#1a7f45;--ap-warn-soft:#fff3e0;--ap-warn:#a35200;--ap-bad-soft:#fdecee;--ap-bad:#c4122f;--ap-accent-soft:#e8f0ff;--ap-link:#0a5bd9}
  html,body.ap{background:#fff!important}
  .ap-header,.rv-share,.rv-share-note,.rv-nets,.rv-try,.no-print,.review-form,.contact,.offers,#ayuda,.ask{display:none!important}
  .rv-print-cta{display:block;margin-top:32px;padding:18px 22px;border-radius:14px;background:#e8f0ff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;font-size:1rem;break-inside:avoid}
  .rv-hero{background:#0b0b0d!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;color:#f5f5f7}
  .rv-hero h1,.rv-hero .rv-verdict,.rv-ring-num b{color:#f5f5f7}
  .rv-fix li::before,.ap-pill,.rv-bar i b{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .rv-sec{margin-top:32px}.checks li,.rv-fix li,.box{break-inside:avoid}
  a{color:inherit}
}`;

function form(value: string, vs = "", rubro = "", big = true): string {
  return `<form class="review-form" method="get" action="${escapeHtml(guideUrl(REVIEW_SLUG))}">
<label for="sitio"${big ? ' class="ap-hide-label"' : ""}>Dirección de tu tienda</label>
<div class="rv-row"><input id="sitio" name="sitio" value="${escapeHtml(value)}" placeholder="mitienda.cl" required maxlength="300" inputmode="url" autocomplete="url"><button class="ap-btn">Revisar</button></div>
<label for="vs" class="vs-label">Compárala con tu competencia <span class="ap-muted">(opcional, hasta ${MAX_COMPARE} sitios separados por coma)</span></label>
<div class="rv-row"><input id="vs" name="vs" value="${escapeHtml(vs)}" placeholder="competencia.cl, otra.cl" maxlength="300" inputmode="url"></div>
${rubro !== "" ? `<input type="hidden" name="rubro" value="${escapeHtml(rubro)}">` : ""}
</form>`;
}

/** Side by side: the same checks for the site and the ones it is compared with. */
export function compareBlock(a: Review, others: Review | readonly Review[]): string {
  const list = Array.isArray(others) ? (others as readonly Review[]) : [others as Review];
  const theirs = list.map((b) => new Map(b.checks.map((c) => [c.key, c])));
  const cell = (st: Status | undefined) => (st === undefined ? "—" : `<span class="ap-pill ${PILL[st]} rv-cell" title="${WORD[st]}">${ICON[st]}<span class="wd"> ${WORD[st]}</span></span>`);
  const rows = a.checks.filter((c) => c.weight > 0).map((c) => {
    const os = theirs.map((m) => m.get(c.key));
    const labels = [...new Set([c.label, ...os.filter((o) => o !== undefined).map((o) => o!.label)])];
    return `<tr><td>${escapeHtml(labels.join(" / "))}</td><td>${cell(c.status)}</td>${os.map((o) => `<td>${cell(o?.status)}</td>`).join("")}</tr>`;
  }).join("");
  const notes = list.map((b) => {
    const ahead = b.checks.filter((o) => o.status === "ok" && a.checks.find((c) => c.key === o.key)?.status !== "ok" && o.weight > 0);
    return ahead.length === 0 ? `En nada de esto ${escapeHtml(b.domain)} está mejor que tú.` : `${escapeHtml(b.domain)} está mejor en: ${escapeHtml(ahead.map((c) => c.label).join("; "))}.`;
  });
  const title = list.length === 1 ? `Tú y ${escapeHtml(list[0]!.domain)}` : "Tú y tu competencia";
  const bar = (r: Review, me: boolean) => `<div class="rv-bar${me ? " me" : ""}"><span>${escapeHtml(r.domain)}</span><i><b style="width:${Math.max(2, Math.min(100, r.score))}%"></b></i><strong>${r.score}</strong></div>`;
  return `<section class="rv-sec" id="comparar"><h2>${title}</h2>
<div class="rv-bars">${bar(a, true)}${list.map((b) => bar(b, false)).join("")}</div>
<div class="ap-table-wrap rv-cmp"><table class="ap-table"><thead><tr><th>Revisión</th><th>${escapeHtml(a.domain)}</th>${list.map((b) => `<th>${escapeHtml(b.domain)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>
<p class="ap-muted" style="margin-top:14px">${notes.join(" ")} Abajo está qué hacer en cada punto. Ojo: esto mide si una IA puede leer cada sitio, no a cuál recomienda.</p></section>`;
}

const peso = (n: number) => `$${n.toLocaleString("es-CL")}`;
const line = (st: Status, html: string) => `<p class="rv-g-line">${pill(st)}<span>${html}</span></p>`;

/** "What Google says about your product": the button that asks, or the answer next to what the site says. */
export function googleBlock(r: Review, opts: { available: boolean; view?: GoogleView; error?: string; askUrl: string }): string {
  const head = `<h2 id="google">¿Qué dice Google de tu producto?</h2>`;
  const wrap = (body: string) => `<section class="rv-sec">${head}<p class="ap-muted">Le preguntamos a la respuesta con IA de Google dónde comprar tu producto, como lo haría un comprador.</p>${body}</section>`;
  if (opts.view === undefined && opts.error === undefined) {
    if (!opts.available || r.product?.name === undefined) return "";
    return wrap(`<div class="box"><p>Preguntamos dónde comprar <strong>${escapeHtml(r.product.name.slice(0, 80))}</strong> y vemos si te nombra, qué precio dice y si dice que hay stock. Lo comparamos con lo que dice tu página.</p>
<p class="ap-muted">Tres de cada cuatro personas que compraron con IA tuvieron un problema, sobre todo productos agotados y precios viejos (encuesta de Harris Poll para Mirakl, diciembre de 2026).</p>
<a class="ask ap-btn" href="${escapeHtml(opts.askUrl)}#google" rel="nofollow">Preguntarle a Google</a></div>`);
  }
  if (opts.view === undefined) return wrap(`<p class="ap-note ap-warn">${escapeHtml(opts.error!)}</p>`);
  const v = opts.view;
  const when = new Date(v.at).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "long", timeStyle: "short" });
  if (!v.answered) return wrap(`<div class="box"><p>Pregunta: <em>${escapeHtml(v.question)}</em></p><p>Google no mostró una respuesta con IA para esta pregunta (${escapeHtml(when)}). Eso pasa con productos muy específicos; la respuesta cambia de una búsqueda a otra.</p></div>`);
  const lines: string[] = [];
  lines.push(v.mentioned ? line("ok", "<strong>Google te nombró</strong> en su respuesta.") : line("falla", `<strong>Google no te nombró.</strong>${v.cited.length > 0 ? ` Citó a: ${escapeHtml(v.cited.slice(0, 6).join(", "))}.` : ""}`));
  if (v.mentioned) {
    if (v.priceMatch === true) lines.push(line("ok", `El precio que dice (${escapeHtml(v.pricesSaid.map(peso).join(", "))}) coincide con tu página.`));
    else if (v.priceMatch === false) lines.push(line("falla", `<strong>Dice ${escapeHtml(v.pricesSaid.map(peso).join(", "))}, pero tu página dice ${escapeHtml(v.sitePrices.map(peso).join(" / "))}.</strong> Un comprador puede llegar esperando otro precio.`));
    else if (v.pricesSaid.length > 0) lines.push(line("info", `Dice ${escapeHtml(v.pricesSaid.map(peso).join(", "))}. No pudimos leer el precio de tu página para compararlo.`));
    else lines.push(line("info", `No dijo un precio tuyo${v.sitePrices.length > 0 ? ` (tu página dice ${escapeHtml(v.sitePrices.map(peso).join(" / "))})` : ""}.`));
    if (v.stockSaid !== undefined && v.siteStock !== undefined) lines.push(v.stockSaid === v.siteStock ? line("ok", `Sobre el stock dice lo mismo que tu página (${v.stockSaid}).`) : line("falla", `<strong>Dice que está ${v.stockSaid}, pero tu página dice ${v.siteStock}.</strong>`));
  }
  const fix = !v.mentioned
    ? "Para que te nombre no basta con que tu sitio se lea bien: Google arma la respuesta con las páginas que cita. Que tu producto tenga precio, stock y despacho en texto, y que estés en los sitios que cita (comparadores, Mercado Libre, medios del rubro)."
    : v.priceMatch === false || (v.stockSaid !== undefined && v.siteStock !== undefined && v.stockSaid !== v.siteStock)
      ? "Revisa que el precio y el stock de tus datos estructurados se actualicen solos, y que tus listados en otros sitios (Mercado Libre, comparadores) digan lo mismo que tu tienda."
      : "";
  return wrap(`<div class="box"><p class="ap-muted">Pregunta: <em>${escapeHtml(v.question)}</em> (${escapeHtml(when)})</p>${lines.join("")}${fix ? `<p><strong>Qué hacer:</strong> ${escapeHtml(fix)}</p>` : ""}
<details class="rv-more"><summary>Lo que respondió Google</summary><p class="excerpt">${escapeHtml(v.excerpt)}</p></details>
<p class="ap-muted">La respuesta de Google cambia de una búsqueda a otra: esto es lo que salió esta vez, no una regla.</p></div>`);
}

/** The request for help at the end of a result: a plain form that works without JavaScript. */
export function contactBlock(r: Review, rubro = ""): string {
  const boxes = (Object.entries(INTERESTS) as [string, string][]).map(([k, label], i) => `<label class="ap-choice"><input type="checkbox" name="quiero" value="${k}"${i === 0 ? " checked" : ""}> <span>${escapeHtml(label)}</span></label>`).join("");
  return `<section class="rv-sec no-print"><h2 id="ayuda">¿Te ayudamos a arreglarlo?</h2>
<p class="ap-muted">Gratis. Te responde una persona, no un robot.</p>
<div class="offers">
<div class="box"><strong>Asesoría gratis de 20 minutos</strong><p class="ap-muted">Vemos juntos tu revisión y te decimos qué arreglar primero para que las IAs te recomienden.</p></div>
<div class="box"><strong>Tu perfil de empresa en ChatGPT</strong><p class="ap-muted">ChatGPT ya deja a las empresas reclamar su ficha. Te ayudamos a dejarla lista y con los datos correctos.</p></div>
<div class="box"><strong>Que Google y las IAs te nombren</strong><p class="ap-muted">Te mostramos qué sitios cita la IA en tu rubro y dónde te conviene estar.</p></div>
</div>
<form class="contact box" method="post" action="${escapeHtml(guideUrl(CONTACT_SLUG))}">
<input type="hidden" name="sitio" value="${escapeHtml(r.domain)}"><input type="hidden" name="puntaje" value="${r.score}">
${rubro !== "" ? `<input type="hidden" name="rubro" value="${escapeHtml(rubro)}">` : ""}
<p><strong>¿Qué te gustaría?</strong></p>${boxes}
<div class="ap-field"><label class="ap-label" for="c-email">Tu correo</label><input id="c-email" name="email" type="email" required maxlength="200" placeholder="tu@${escapeHtml(r.domain)}" autocomplete="email"></div>
<div class="ap-field"><label class="ap-label" for="c-msg">Algo que quieras contarnos <span class="ap-muted">(opcional)</span></label><textarea id="c-msg" name="mensaje" rows="2" maxlength="1000"></textarea></div>
<label class="hp" aria-hidden="true">No llenar <input name="web" tabindex="-1" autocomplete="off"></label>
<button class="ap-btn">Quiero que me contacten</button>
<p class="ap-muted">Es gratis. Usamos tu correo solo para responderte; no lo compartimos ni te sumamos a listas.</p>
</form></section>`;
}

function head(title: string, extra = ""): string {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/svg+xml" href="${ORIGIN}/brand/agentpey-favicon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@600;700&family=Inter:wght@400;500;600&display=swap">
<link rel="stylesheet" href="${ORIGIN}/brand/agentpey.css">
<script>document.documentElement.classList.add("js");</script>
${extra}<style>${PAGE_STYLE}</style>`;
}

function header(): string {
  return `<div class="ap-header"><div class="ap-wrap">
<a class="ap-brand" href="${ORIGIN}/">${LOGO} AgentPey</a>
<div class="ap-bar"><nav class="ap-nav" aria-label="AgentPey"><a class="ap-hide-sm" href="${escapeHtml(guideUrl(REVIEW_SLUG))}">Revisar otra tienda</a><a class="nav-cta" href="${FULL_DIAGNOSIS}">Diagnóstico gratis</a></nav></div>
</div></div>`;
}

/** The page after the contact form: thanks, or the error with a way back. */
export function contactDoneHtml(opts: { ok: boolean; email?: string; error?: string; sitio?: string }): string {
  const back = opts.sitio !== undefined && opts.sitio !== "" ? `${guideUrl(REVIEW_SLUG)}?sitio=${encodeURIComponent(opts.sitio)}` : guideUrl(REVIEW_SLUG);
  return `<!doctype html>
<html lang="es-CL" data-theme="dark"><head>${head(`${opts.ok ? "Listo, te contactamos" : "No pudimos enviar tu solicitud"} · AgentPey`, '<meta name="robots" content="noindex">\n')}</head>
<body class="ap">${header()}<main class="ap-wrap rv-main"><div class="rv-intro">
${opts.ok
    ? `<h1>Listo, te escribimos <span class="ap-grad">pronto</span></h1><p class="ap-sub">Recibimos tu solicitud${opts.email ? ` y te responderemos a <strong>${escapeHtml(opts.email)}</strong>` : ""}, en general en menos de dos días hábiles.</p>`
    : `<h1>No pudimos enviar tu solicitud</h1><p class="ap-note ap-bad" style="margin-top:18px">${escapeHtml(opts.error ?? "Algo falló")}</p>`}
<p style="margin-top:28px"><a class="ap-btn" href="${escapeHtml(back)}">Volver a la revisión</a></p>
</div></main></body></html>
`;
}

function file(title: string, name: string, body: string, note: string): string {
  return `<details class="rv-file"><summary>${escapeHtml(title)}</summary><p>${escapeHtml(note)}</p><pre id="${name}">${escapeHtml(body)}</pre><button class="copy ap-btn ap-btn-secondary ap-btn-sm" type="button" data-copy="${name}">Copiar</button></details>`;
}

/** The checks to fix first: the missing ones, then the ones to review, heaviest first. */
function toFix(r: Review) {
  const rank = (s: Status) => (s === "falla" ? 0 : 1);
  return r.checks.filter((c) => c.weight > 0 && (c.status === "falla" || c.status === "aviso")).sort((a, b) => rank(a.status) - rank(b.status) || b.weight - a.weight);
}

const LINKEDIN_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.34V9h3.42v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13zM7.12 20.45H3.56V9h3.56v11.45zM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z"/></svg>`;

const NET_ICON = {
  whatsapp: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.3-.4.8-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3z"/></svg>`,
  x: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M18.2 2.3h3.4l-7.4 8.4 8.7 11.5h-6.8l-5.3-7-6.1 7H1.3l7.9-9L.9 2.3h7l4.8 6.4 5.5-6.4zm-1.2 17.9h1.9L7 4.2H5z"/></svg>`,
  facebook: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M24 12a12 12 0 1 0-13.9 11.9v-8.4h-3V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v3h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>`,
};

/** Plain share links (they work without JavaScript): WhatsApp, X, Facebook and email. */
export function shareLinks(text: string, url: string): string {
  const t = encodeURIComponent(text), u = encodeURIComponent(url);
  return [
    ["WhatsApp", NET_ICON.whatsapp, `https://wa.me/?text=${t}%20${u}`],
    ["X", NET_ICON.x, `https://x.com/intent/post?text=${t}&url=${u}`],
    ["Facebook", NET_ICON.facebook, `https://www.facebook.com/sharer/sharer.php?u=${u}`],
    ["Correo", NET_ICON.mail, `mailto:?subject=${encodeURIComponent("Revisión para IA")}&body=${t}%20${u}`],
  ].map(([name, icon, href]) => `<a href="${escapeHtml(href!)}"${name === "Correo" ? "" : ' target="_blank" rel="noopener"'}>${icon} ${name}</a>`).join("");
}

function result(r: Review, shareUrl: string, compare: string, extra: string, vsList: readonly Review[]): string {
  const counted = r.checks.filter((c) => c.status !== "info" && c.weight > 0);
  const n = (s: Status) => counted.filter((c) => c.status === s).length;
  const good = n("ok");
  const when = new Date(r.at).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "long", timeStyle: "short" });
  const C = 2 * Math.PI * 52;
  const ring = `<div class="rv-ring ${tier(r.score)}" role="img" aria-label="${r.score} de 100"><svg viewBox="0 0 120 120"><defs><linearGradient id="rv-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2997ff"/><stop offset="1" stop-color="#6df2c0"/></linearGradient></defs><circle class="track" cx="60" cy="60" r="52" fill="none" stroke-width="10"/><circle class="bar" cx="60" cy="60" r="52" fill="none" stroke-width="10" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - r.score / 100)).toFixed(1)}"/></svg><div class="rv-ring-num"><b>${r.score}</b><span>de 100</span></div></div>`;
  const chips = [
    `<span class="ap-pill ap-ok">✓ ${good} bien</span>`,
    n("aviso") > 0 ? `<span class="ap-pill ap-warn">! ${n("aviso")} por revisar</span>` : "",
    n("falla") > 0 ? `<span class="ap-pill ap-bad">✗ ${n("falla")} faltan</span>` : "",
  ].join("");
  const fixes = toFix(r);
  const fixList = fixes.length === 0
    ? `<p class="rv-allgood"><strong>No encontramos nada importante que arreglar.</strong> Las IAs pueden entrar y leer tu tienda. El siguiente paso es saber si te recomiendan.</p>`
    : `<ol class="rv-fix">${fixes.slice(0, 3).map((c) => `<li><h3>${escapeHtml(c.label)}</h3><p>${escapeHtml(c.found)}</p>${c.fix ? `<p class="rv-do"><strong>Qué hacer:</strong> ${escapeHtml(c.fix)}</p>` : ""}</li>`).join("")}</ol>`;
  const item = (c: Review["checks"][number]) => `<li class="st-${c.status}"><h3>${pill(c.status)} ${escapeHtml(c.label)}</h3><p>${escapeHtml(c.found)}</p>${c.fix ? `<p class="rv-do"><strong>Qué hacer:</strong> ${escapeHtml(c.fix)}</p>` : ""}</li>`;
  const groups: [string, readonly Review["checks"][number][]][] = [
    ["Por arreglar", r.checks.filter((c) => c.status === "falla" || c.status === "aviso")],
    ["Lo que está bien", r.checks.filter((c) => c.status === "ok")],
    ["Para que sepas", r.checks.filter((c) => c.status === "info")],
  ];
  const bots = r.bots.map((b) => `<tr><td>${escapeHtml(b.bot)}</td><td>${escapeHtml(b.owner)}</td><td>${b.kind === "busqueda" ? "Buscar y recomendar" : "Entrenar modelos"}</td><td>${b.allowed ? '<span class="ap-pill ap-ok">Puede entrar</span>' : '<span class="ap-pill ap-bad"><strong>Bloqueado</strong></span>'}</td></tr>`).join("");
  const linkedin = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareUrl)}`;
  const shareText = `¿Las IAs pueden leer ${r.domain}? Sacó ${r.score}/100 en la revisión para IA de AgentPey. Revisa tu tienda gratis:`;
  const nets = shareLinks(shareText, shareUrl);
  const card = {
    name: r.name, domain: r.domain, score: r.score, verdict: verdict(r.score), ok: good, aviso: n("aviso"), falla: n("falla"), date: when.replace(/ a las .*$/, ""),
    rows: [...fixes.slice(0, 3).map((c) => ({ s: c.status, t: c.label })), ...r.checks.filter((c) => c.status === "ok" && c.weight > 0).sort((a, b) => b.weight - a.weight).map((c) => ({ s: c.status, t: c.label }))].slice(0, 4),
    vs: vsList.map((v) => ({ domain: v.domain, score: v.score })),
    url: "agentpey.com/chile/revision-ia",
  };
  return `
<section class="rv-hero" id="resultado">
<p class="rv-brand">${LOGO} AgentPey</p>
<div class="rv-hero-grid">
<div>
<p class="rv-eyebrow">Revisión para IA</p>
<h1>${escapeHtml(r.name)}</h1>
<p class="rv-domain">${escapeHtml(r.domain)}</p>
<p class="rv-verdict">${escapeHtml(verdict(r.score))}</p>
<div class="rv-chips">${chips}</div>
</div>
${ring}
</div>
<p class="rv-meta">${r.score} de 100 · ${good} de ${counted.length} revisiones bien · Revisado el ${escapeHtml(when)}${r.productUrl ? ` · Producto revisado: <a href="${escapeHtml(r.productUrl)}" rel="nofollow">${escapeHtml(new URL(r.productUrl).pathname.slice(0, 80))}</a>` : ""}</p>
</section>
<div class="rv-share" aria-label="Compartir">
<a class="ap-btn rv-li" href="${escapeHtml(linkedin)}" target="_blank" rel="noopener">${LINKEDIN_ICON} Compartir en LinkedIn</a>
<button class="ap-btn ap-btn-secondary js-only" type="button" data-act="image">Descargar imagen</button>
<button class="ap-btn ap-btn-secondary js-only" type="button" data-act="share" hidden>Compartir imagen</button>
<button class="ap-btn ap-btn-secondary js-only" type="button" data-act="link">Copiar enlace</button>
<button class="ap-btn ap-btn-secondary js-only" type="button" data-act="pdf">Guardar PDF</button>
</div>
<div class="rv-nets" aria-label="Compartir en otras redes"><span>También en</span>${nets}</div>
<p class="rv-share-note">Consejo: sube la imagen (sirve para LinkedIn, Instagram, X o WhatsApp), etiqueta a la tienda o a quien quieras que la vea, y deja el enlace en un comentario.</p>
<section class="rv-try" aria-labelledby="rv-try-h"><h2 id="rv-try-h">¿Y tu tienda? Revísala gratis</h2><p>Escribe la dirección y en menos de un minuto ves lo mismo para tu sitio. Sin registro.</p>
<form method="get" action="${escapeHtml(guideUrl(REVIEW_SLUG))}"><label for="sitio-try" class="ap-hide-label">Dirección de tu tienda</label><input id="sitio-try" name="sitio" placeholder="mitienda.cl" required maxlength="300" inputmode="url" autocomplete="url"><button class="ap-btn">Revisar mi tienda gratis</button></form></section>
<script type="application/json" id="rv-card">${scriptJson({ ...card, link: shareUrl })}</script>
${compare}
<section class="rv-sec"><h2>Lo primero que arreglaría</h2><p class="ap-muted">Ordenado por lo que más pesa para que una IA pueda leer y citar tu tienda.</p>${fixList}</section>
<section class="rv-sec"><div class="rv-cta"><h2>Leerte no es lo mismo que recomendarte</h2><p class="note">Que una IA pueda leer tu tienda no significa que te recomiende. En 16 tiendas chilenas que revisamos, las que la IA recomendó y las que nunca nombró sacaron puntajes técnicos parecidos. Para saber si te recomiendan de verdad, haz el diagnóstico gratis: le preguntamos a las IAs como un comprador y te mostramos quién aparece en tu lugar.</p><a class="ap-btn" href="${FULL_DIAGNOSIS}">Hacer el diagnóstico gratis</a></div></section>
${extra}
<section class="rv-sec"><h2>Todas las revisiones</h2><p class="ap-muted">${counted.length} revisiones que suman puntaje y ${r.checks.length - counted.length} informativas.</p>
${groups.filter(([, cs]) => cs.length > 0).map(([t, cs]) => `<div class="rv-group"><h3 class="rv-gh">${t} · ${cs.length}</h3><ul class="checks">${cs.map(item).join("")}</ul></div>`).join("")}
</section>
<section class="rv-sec"><h2>Qué bots de IA pueden entrar</h2>
<p class="ap-muted">Según tu robots.txt. Los de búsqueda deciden si puedes aparecer en las respuestas. Bloquear los de entrenamiento es decisión tuya: no te saca de las respuestas.</p>
<div class="ap-table-wrap rv-bots"><table class="ap-table"><thead><tr><th>Bot</th><th>De quién</th><th>Para qué</th><th>Tu sitio</th></tr></thead><tbody>${bots}</tbody></table></div></section>
<section class="rv-sec no-print"><h2>Archivos listos para pegar</h2>
<p class="ap-muted">Hechos con lo que encontramos en tu sitio. Revísalos antes de publicarlos.</p>
${file("robots.txt", "f-robots", r.files.robotsTxt, "Líneas para agregar al robots.txt que ya tienes, en la raíz de tu sitio.")}
${file("Datos de tu tienda (JSON-LD)", "f-jsonld", r.files.jsonLd, "Pégalo dentro del <head> de tu página de inicio. En Shopify: Tienda online › Temas › Editar código › theme.liquid.")}
${file("llms.txt (opcional)", "f-llms", r.files.llmsTxt, "Súbelo como /llms.txt. Ninguna IA grande ha confirmado que lo use, así que no suma puntos.")}
</section>
<p class="rv-print-cta"><strong>¿Y tu tienda? Revísala gratis en agentpey.com/chile/revision-ia</strong><br>Sin registro. En menos de un minuto ves si las IAs pueden leerla.</p>`;
}

const METHOD = `<section class="rv-sec rv-method"><h2 id="metodologia">Cómo lo revisamos</h2><div class="box" style="margin-top:14px"><ul>
<li><strong>Bots de IA:</strong> leemos tu robots.txt y vemos qué bots de búsqueda y de entrenamiento deja entrar. Solo cuenta como bloqueo un "Disallow: /" para todo el sitio.</li>
<li><strong>Firewall:</strong> pedimos tu página una vez como navegador y otra con el nombre del bot de búsqueda de ChatGPT, y comparamos las respuestas. No salimos desde las direcciones de OpenAI, así que es un aviso, no una certeza.</li>
<li><strong>Datos de producto:</strong> abrimos un producto enlazado desde tu inicio (o, si no hay, uno de tu sitemap) y buscamos schema.org Product con precio, stock y marca.</li>
<li><strong>Tiendas y otros sitios:</strong> si tu sitio no parece una tienda (no tiene carrito ni productos), en vez de despacho y cambios revisamos que muestre precios y preguntas frecuentes.</li>
<li><strong>Precio a la vista:</strong> comparamos el precio de los datos estructurados del producto con los precios escritos en la página. Si no coinciden, una IA puede decir un precio que no es.</li>
<li><strong>Comparar:</strong> si escribes hasta ${MAX_COMPARE} tiendas de tu competencia, revisamos todas igual y te mostramos en qué está mejor cada una.</li>
<li><strong>Qué dice Google (opcional):</strong> si lo pides, le preguntamos a la respuesta con IA de Google dónde comprar el producto que revisamos, y comparamos si te nombra, el precio y el stock con lo que dice tu página. Es una sola búsqueda y la respuesta cambia de una vez a otra.</li>
<li><strong>El puntaje</strong> suma las revisiones con su peso: bots de búsqueda 20, datos de producto 15, indexable 10, firewall 10, texto sin JavaScript 10, despacho y cambios 10, precio a la vista 8, y el resto entre 3 y 5. Lo que no pudimos revisar queda fuera del cálculo. El llms.txt y las cabeceras de seguridad no suman.</li>
</ul></div></section>`;

/**
 * The browser part: copy buttons, and the share card drawn on a canvas
 * (1080×1350, the portrait size LinkedIn and Instagram show biggest), saved
 * as a PNG or handed to the phone's share sheet; "Guardar PDF" opens every
 * detail and prints.
 */
const SCRIPT = `
(() => {
const $ = (s) => document.querySelector(s);
document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent); b.textContent = "Copiado"; } catch { b.textContent = "Selecciona y copia"; }
}));
const el = $("#rv-card"); if (!el) return;
const d = JSON.parse(el.textContent);
const W = 1080, H = 1350;
function wrap(ctx, text, max) { const words = text.split(" "); const out = []; let cur = ""; for (const w of words) { const t = cur ? cur + " " + w : w; if (ctx.measureText(t).width > max && cur) { out.push(cur); cur = w; } else cur = t; } if (cur) out.push(cur); return out; }
async function draw() {
  try { await Promise.all([document.fonts.load('700 120px "Inter Tight"'), document.fonts.load('600 40px "Inter Tight"'), document.fonts.load('500 30px "Inter"')]); } catch {}
  const c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  x.fillStyle = "#000"; x.fillRect(0, 0, W, H);
  let g = x.createRadialGradient(W, 0, 0, W, 0, 900); g.addColorStop(0, "rgba(41,151,255,.45)"); g.addColorStop(1, "rgba(41,151,255,0)"); x.fillStyle = g; x.fillRect(0, 0, W, H);
  g = x.createRadialGradient(0, H, 0, 0, H, 800); g.addColorStop(0, "rgba(109,242,192,.22)"); g.addColorStop(1, "rgba(109,242,192,0)"); x.fillStyle = g; x.fillRect(0, 0, W, H);
  const D = '"Inter Tight", "Inter", system-ui, sans-serif', T = '"Inter", system-ui, sans-serif';
  // brand
  x.save(); x.translate(72, 64); x.scale(44 / 512, 44 / 512); x.strokeStyle = "#f5f5f7"; x.lineWidth = 60; x.lineJoin = "miter";
  for (const p of ["M72 416 196 96h86v320", "M136 282h146", "M282 112h96", "M432 166v84l-48 48H282"]) x.stroke(new Path2D(p));
  x.strokeStyle = "#000"; x.lineWidth = 64; x.stroke(new Path2D("M378 112l54 54")); x.restore();
  x.fillStyle = "#f5f5f7"; x.font = "600 38px " + D; x.textBaseline = "middle"; x.fillText("AgentPey", 130, 88);
  x.fillStyle = "#86868b"; x.font = "600 26px " + T; x.textAlign = "right"; x.fillText("REVISIÓN PARA IA", W - 72, 88); x.textAlign = "left";
  // question
  x.textBaseline = "alphabetic"; x.fillStyle = "#86868b"; x.font = "500 34px " + T; x.fillText("¿Las IAs pueden leer esta tienda?", 72, 210);
  x.fillStyle = "#f5f5f7"; let size = 92; x.font = "700 " + size + "px " + D; while (x.measureText(d.name).width > W - 144 && size > 52) { size -= 4; x.font = "700 " + size + "px " + D; }
  x.fillText(d.name, 72, 210 + size + 10);
  x.fillStyle = "#86868b"; x.font = "500 34px " + T; x.fillText(d.domain, 72, 210 + size + 64);
  // ring
  const cx = W / 2, cy = 640, r = 170;
  x.lineWidth = 30; x.strokeStyle = "#1f1f22"; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.stroke();
  const rg = x.createLinearGradient(cx - r, cy - r, cx + r, cy + r); rg.addColorStop(0, "#2997ff"); rg.addColorStop(1, "#6df2c0");
  x.strokeStyle = d.score >= 90 ? rg : d.score >= 75 ? "#ffb340" : "#ff6961"; x.lineCap = "round";
  x.beginPath(); x.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.01, d.score / 100)); x.stroke();
  x.textAlign = "center"; x.fillStyle = "#f5f5f7"; x.font = "700 150px " + D; x.textBaseline = "middle"; x.fillText(String(d.score), cx, cy - 8);
  x.fillStyle = "#86868b"; x.font = "500 32px " + T; x.fillText("de 100", cx, cy + 82);
  // verdict
  x.textBaseline = "alphabetic"; x.fillStyle = "#f5f5f7"; x.font = "600 46px " + D;
  wrap(x, d.verdict, W - 160).slice(0, 2).forEach((l, i) => x.fillText(l, cx, 905 + i * 56));
  x.textAlign = "left";
  // rows
  let y = 1010; const col = { ok: "#30d158", aviso: "#ffb340", falla: "#ff6961" }, ic = { ok: "✓", aviso: "!", falla: "✗" };
  const rows = d.vs.length > 0 ? [{ s: "ok", t: d.domain + ": " + d.score }].concat(d.vs.slice(0, 3).map((v) => ({ s: v.score > d.score ? "falla" : "ok", t: "vs " + v.domain + ": " + v.score }))) : d.rows;
  for (const row of rows.slice(0, 4)) {
    x.fillStyle = col[row.s] || "#86868b"; x.beginPath(); x.arc(92, y - 11, 18, 0, Math.PI * 2); x.fill();
    x.fillStyle = "#000"; x.font = "700 22px " + T; x.textAlign = "center"; x.fillText(ic[row.s] || "·", 92, y - 3); x.textAlign = "left";
    x.fillStyle = "#e5e5ea"; x.font = "500 30px " + T; let t = row.t; while (x.measureText(t).width > W - 200 && t.length > 10) t = t.slice(0, -2); if (t !== row.t) t = t.replace(/\\s*\\S*$/, "") + "…";
    x.fillText(t, 128, y); y += 58;
  }
  // footer
  x.fillStyle = "#1c1c1e"; x.fillRect(0, H - 110, W, 110);
  x.fillStyle = "#f5f5f7"; x.font = "600 32px " + D; x.textBaseline = "middle"; x.fillText("Revisa la tuya gratis", 72, H - 55);
  const fg = x.createLinearGradient(W - 560, 0, W - 72, 0); fg.addColorStop(0, "#2997ff"); fg.addColorStop(1, "#6df2c0"); x.fillStyle = fg; x.font = "600 30px " + T; x.textAlign = "right"; x.fillText(d.url, W - 72, H - 55);
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}
const fileName = () => "revision-ia-" + d.domain.replace(/[^a-z0-9.-]/gi, "") + ".png";
const share = document.querySelector('[data-act="share"]');
try { if (navigator.canShare && navigator.canShare({ files: [new File([new Blob(["x"], { type: "image/png" })], "x.png", { type: "image/png" })] })) share.hidden = false; } catch {}
document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
  const act = b.dataset.act, label = b.textContent;
  try {
    if (act === "link") { await navigator.clipboard.writeText(d.link); b.textContent = "Enlace copiado"; }
    else if (act === "pdf") { document.querySelectorAll("details").forEach((x) => x.open = true); window.print(); }
    else {
      b.textContent = "Preparando…"; const blob = await draw();
      if (act === "share") { await navigator.share({ files: [new File([blob], fileName(), { type: "image/png" })], title: d.name + ": " + d.score + "/100", text: "¿Las IAs pueden leer " + d.domain + "? " + d.link }); b.textContent = label; }
      else { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = fileName(); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); b.textContent = "Imagen descargada"; }
    }
  } catch { b.textContent = label; }
  setTimeout(() => { b.textContent = label; }, 2500);
}));
})();`;

/** The page: the form alone, the form with an error, or the form and a result. */
export function reviewHtml(opts: { value?: string; review?: Review; error?: string; vsValue?: string; vs?: Review | readonly Review[]; vsError?: string; google?: { available: boolean; view?: GoogleView; error?: string }; rubro?: string } = {}): string {
  const vsList: readonly Review[] = opts.vs === undefined ? [] : Array.isArray(opts.vs) ? (opts.vs as readonly Review[]) : [opts.vs as Review];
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
  const r = opts.review;
  const title = r === undefined ? TITLE : `${r.domain}: ${r.score}/100${vsList.map((v) => ` vs ${v.domain}: ${v.score}/100`).join("")} · Revisión para IA de AgentPey`;
  const rubro = opts.rubro ?? "";
  const askUrl = r === undefined ? "" : `${pageUrl}?${new URLSearchParams({ sitio: opts.value ?? r.domain, ...(opts.vsValue ? { vs: opts.vsValue } : {}), ...(rubro ? { rubro } : {}), google: "1" })}`;
  const shareUrl = r === undefined ? pageUrl : `${pageUrl}?${new URLSearchParams({ sitio: r.domain, ...(vsList.length > 0 ? { vs: vsList.map((v) => v.domain).join(",") } : {}) })}`;
  const extra = r === undefined ? "" : `${googleBlock(r, { available: opts.google?.available ?? false, ...(opts.google?.view ? { view: opts.google.view } : {}), ...(opts.google?.error ? { error: opts.google.error } : {}), askUrl })}${contactBlock(r, rubro)}`;
  const ogTitle = r === undefined ? TITLE : `${r.name}: ${r.score}/100 en la revisión para IA`;
  const ogDesc = r === undefined ? DESCRIPTION : `${verdict(r.score)}. ¿Pueden ChatGPT, Gemini y Google leer tu tienda? Revísala gratis en AgentPey.`;
  const meta = `<meta name="description" content="${escapeHtml(DESCRIPTION)}">
${r !== undefined || opts.error !== undefined ? '<meta name="robots" content="noindex">' : '<meta name="robots" content="index, follow, max-snippet:-1">'}
<link rel="canonical" href="${escapeHtml(pageUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="AgentPey">
<meta property="og:title" content="${escapeHtml(ogTitle)}">
<meta property="og:description" content="${escapeHtml(ogDesc)}">
<meta property="og:url" content="${escapeHtml(shareUrl)}">
<meta property="og:image" content="${OG_IMAGE}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="627">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${scriptJson(ld)}</script>
`;
  const errors = `${opts.error !== undefined ? `<p class="ap-note ap-bad note" style="margin-top:18px">${escapeHtml(opts.error)}</p>` : ""}
${opts.vsError !== undefined ? `<p class="ap-note ap-warn note" style="margin-top:18px">No pudimos revisar ${escapeHtml(vsList.length > 0 ? "una de las otras tiendas" : opts.vsValue ?? "la otra tienda")}: ${escapeHtml(opts.vsError)}</p>` : ""}`;
  const intro = `<div class="rv-intro">
<p class="rv-eyebrow">AgentPey · gratis y sin registro</p>
<h1 style="margin-top:12px">¿Las <span class="ap-grad">IAs</span> pueden leer tu tienda?</h1>
<p class="ap-sub">En segundos revisamos si ChatGPT, Claude, Perplexity y Gemini pueden entrar, si tus productos dicen precio y stock, y si el despacho y los cambios están a la vista.</p>
${form(opts.value ?? "", opts.vsValue ?? "", rubro)}
${errors}
<div class="rv-facts"><span class="ap-pill">Gratis</span><span class="ap-pill">Sin registro</span><span class="ap-pill">Archivos listos para arreglarlo</span></div>
</div>
<section class="rv-sec ap-read" style="margin-inline:auto;display:grid;gap:14px">
<p class="ap-muted">Leemos solo páginas públicas: tu inicio, robots.txt, llms.txt, sitemap.xml y un producto. No usamos IA para esto y no te pedimos registro. Si al final nos dejas tu correo para que te ayudemos, lo usamos solo para responderte.</p>
<p class="ap-muted">Importa: en una encuesta de Harris Poll para Mirakl (diciembre de 2026, en EE.UU., Reino Unido, Francia y Alemania), la mitad de quienes compraron por internet en Black Friday usó un asistente de IA, y el 47% dijo que sería menos fiel a una tienda si la IA le encontrara una mejor alternativa. <a href="https://www.mirakl.com/news/holiday-season-2026-half-online-shoppers-used-ai-but-three-in-four-ai-shoppers-hit-problem/" rel="nofollow">Fuente</a>.</p>
<p>¿Quieres saber si la IA <em>recomienda</em> tu tienda, no solo si la puede leer? <a href="${FULL_DIAGNOSIS}">Diagnóstico gratis con preguntas reales a las IAs</a>.</p>
</section>`;
  const body = r === undefined
    ? intro
    : `${errors}
${result(r, shareUrl, vsList.length > 0 ? compareBlock(r, vsList) : "", extra, vsList)}
<section class="rv-sec no-print"><h2>Revisar otra tienda</h2><p class="ap-muted">O compara esta con tu competencia.</p>${form(opts.value ?? "", opts.vsValue ?? "", rubro, false)}</section>`;
  return `<!doctype html>
<html lang="es-CL" data-theme="dark">
<head>
${head(title, meta)}
</head>
<body class="ap">
${header()}
<main class="ap-wrap rv-main">
${body}
${METHOD}
<footer class="ap-footer" style="margin-top:56px"><p>Hecho por <a href="https://agentpey.com">AgentPey</a>. También publicamos un <a href="${escapeHtml(guideUrl("estudio-ia-2026"))}">estudio sobre a qué tiendas manda la IA en Chile</a>.</p></footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
