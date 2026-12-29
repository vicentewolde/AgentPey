/**
 * A store's written permission to appear in AgentPey's app in ChatGPT.
 *
 * OpenAI's plugin guidelines (3.5) do not approve plugins that relay other
 * sites' data without authorization, so the app shows only stores that said
 * yes. The yes is asked at the end of the free quick diagnosis: the owner
 * leaves an email and accepts the conditions page; the request stays pending
 * until someone opens the confirmation link sent to that email. The link is
 * not sent from here (this service has no mail): `base permisos` in the CLI
 * lists the pending ones with their link, and a person sends it.
 *
 * Free, no commission, no paid ranking (guidelines 5.4: no ads). The same link
 * withdraws the permission at any time.
 */
import { randomBytes } from "node:crypto";

import { z } from "zod";

import { esc, page } from "./panel.js";

/** The conditions the owner accepts; bumped whenever their text changes, and stored with each permission. */
export const CONDITIONS_VERSION = "2026-12-05";
export const CONDITIONS_PATH = "/condiciones-app";
export const APP_UTM = "utm_source=chatgpt_app&utm_medium=referral&utm_campaign=agentpey_app";
const CONTACT = "vicente@agentpey.com";

export const PermisoSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{32}$/),
  domain: z.string().min(3),
  email: z.string().min(3),
  /** True when the email's host is the store's domain or a subdomain of it: otherwise a person checks before sending the link. */
  sameDomain: z.boolean(),
  status: z.enum(["pendiente", "confirmado", "retirado"]),
  conditions: z.string(),
  diagnosisId: z.string().optional(),
  createdAt: z.string(),
  confirmedAt: z.string().optional(),
  withdrawnAt: z.string().optional(),
});
export type Permiso = z.infer<typeof PermisoSchema>;

/** "ventas@mitienda.cl" and "mitienda.cl" (or "tienda.mitienda.cl"): yes. A mailbox on a broader parent domain ("x@myshopify.com" for "marca.myshopify.com"): no. */
export function emailOnDomain(email: string, domain: string): boolean {
  const host = email.split("@").at(-1)?.toLowerCase().replace(/^www\./, "") ?? "";
  const d = domain.toLowerCase().replace(/^www\./, "");
  return host === d || host.endsWith(`.${d}`);
}

export function newPermiso(domain: string, email: string, diagnosisId: string | undefined, now = new Date()): Permiso {
  return {
    token: randomBytes(16).toString("hex"),
    domain: domain.toLowerCase().replace(/^www\./, ""),
    email: email.trim(),
    sameDomain: emailOnDomain(email, domain),
    status: "pendiente",
    conditions: CONDITIONS_VERSION,
    ...(diagnosisId === undefined ? {} : { diagnosisId }),
    createdAt: now.toISOString(),
  };
}

/** The next state, or undefined when the action does not apply (confirming a withdrawn one starts over: a new request). */
export function transition(p: Permiso, action: "confirmar" | "retirar", now = new Date()): Permiso | undefined {
  if (action === "confirmar") return p.status === "pendiente" ? { ...p, status: "confirmado", confirmedAt: now.toISOString() } : undefined;
  return p.status === "retirado" ? undefined : { ...p, status: "retirado", withdrawnAt: now.toISOString() };
}

/** The store's own link with the app's UTM, so the store sees in its analytics what the app sent. */
export function withAppUtm(url: string): string {
  try {
    const u = new URL(url);
    for (const kv of APP_UTM.split("&")) {
      const [k, v] = kv.split("=") as [string, string];
      u.searchParams.set(k, v);
    }
    return u.toString();
  } catch {
    return url;
  }
}

export const permisoLink = (origin: string, token: string): string => `${origin}/permiso/${token}`;

/** The draft email a person sends with the confirmation link. */
export function confirmationEmail(p: Permiso, origin: string): { to: string; subject: string; body: string } {
  return {
    to: p.email,
    subject: `Confirma que ${p.domain} aparece en la app de AgentPey en ChatGPT`,
    body: [
      "Hola,",
      "",
      `Alguien pidió desde el diagnóstico gratis de AgentPey que los productos de ${p.domain} aparezcan en la app de AgentPey dentro de ChatGPT.`,
      "Para confirmarlo, abre este enlace y aprieta \"Confirmo\":",
      permisoLink(origin, p.token),
      "",
      "Es gratis y no cobramos comisión: la app muestra tus productos con su precio y manda a comprar a tu sitio. Con el mismo enlace puedes retirarte cuando quieras.",
      `Condiciones: ${origin}${CONDITIONS_PATH}`,
      "",
      "Si no fuiste tú, ignora este correo y no aparecerás.",
      "",
      "Vicente Wolde · AgentPey",
    ].join("\n"),
  };
}

/** The conditions page the owner accepts. */
export function conditionsPage(): string {
  return page("Condiciones de la app de AgentPey en ChatGPT", `
<section class="ap-stack"><span class="ap-eyebrow">AgentPey · versión ${CONDITIONS_VERSION}</span>
<h1>Aparecer en la app de AgentPey en ChatGPT</h1>
<p class="ap-muted">Lo que aceptas al pedir que tu tienda aparezca.</p></section>
<section class="ap-card ap-stack">
<h2>Qué mostramos</h2>
<p>El nombre de tu tienda y tu dominio, y de tus productos con stock: el nombre, la marca, el precio publicado en tu sitio (en pesos), el enlace a su página y la fecha en que leímos el precio. Leemos tu catálogo público cada semana, respetando tu robots.txt.</p>
<h2>Cómo funciona</h2>
<p>Cuando alguien busca un producto en la app de AgentPey dentro de ChatGPT, le mostramos los de las tiendas que dieron permiso y lo mandamos a comprar a tu sitio. La compra, el pago y el despacho son tuyos: AgentPey no vende ni cobra nada de esa venta. Los enlaces llevan <code>utm_source=chatgpt_app</code> para que veas en tus estadísticas las visitas que te llegan.</p>
<h2>Qué cuesta</h2>
<p>Nada. No cobramos comisión ni por aparecer. El orden de los resultados lo decide la búsqueda (precio y coincidencia con lo que se busca), nunca un pago.</p>
<h2>Cómo salirse</h2>
<p>Con el mismo enlace de confirmación que te llega por correo, o escribiendo a <a href="mailto:${CONTACT}">${CONTACT}</a>. Tus productos dejan de aparecer en la app al día siguiente, como máximo.</p>
<h2>Quién puede aceptarlo</h2>
<p>Solo el dueño de la tienda o alguien autorizado por él. Por eso confirmamos con un correo y, si no es del dominio de la tienda, lo revisamos a mano antes de activar nada.</p>
<p class="ap-small ap-muted">La app depende de que OpenAI la publique para Chile; mientras tanto se usa en demostraciones. Te avisaremos cuando esté disponible.</p>
</section>`);
}

/** The block at the end of a quick diagnosis result: ask to appear. */
export function optInBlock(diagnosisId: string, domain: string): string {
  return `
<section class="ap-card ap-stack" id="app">
<h2>Aparece en la app de AgentPey en ChatGPT</h2>
<p>Estamos armando una app dentro de ChatGPT que busca productos en tiendas chilenas y manda a comprar a su sitio. Es gratis y solo muestra tiendas que dan permiso.</p>
<form class="ap-stack" id="pf">
  <input type="hidden" name="diagnostico" value="${esc(diagnosisId)}">
  <label class="ap-stack"><b>Correo de ${esc(domain)}</b><input class="ap-field" name="email" type="email" required maxlength="200" placeholder="contacto@${esc(domain)}" autocomplete="email"></label>
  <label><input type="checkbox" name="acepto" value="si" required> Soy el dueño de ${esc(domain)} o estoy autorizado, y acepto las <a href="${CONDITIONS_PATH}" target="_blank">condiciones</a>. Puedo retirarme cuando quiera.</label>
  <button class="ap-btn" id="pb">Quiero aparecer</button>
  <p class="ap-small ap-muted" id="pm" aria-live="polite">Te mandaremos un enlace para confirmar.</p>
</form>
<script>
const pf = document.getElementById("pf"), pb = document.getElementById("pb"), pm = document.getElementById("pm");
pf.addEventListener("submit", async (e) => {
  e.preventDefault(); pb.disabled = true; pm.textContent = "Enviando…";
  try {
    const r = await fetch("/api/permiso", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(pf))) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "No se pudo enviar");
    pf.innerHTML = "<p><b>Listo.</b> Te escribiremos a ese correo con el enlace para confirmar.</p>";
  } catch (err) { pm.textContent = err.message; pb.disabled = false; }
});
</script>
</section>`;
}

/** The confirmation link's page: confirm when pending, withdraw when confirmed. */
export function permisoPage(p: Permiso): string {
  const head = `<section class="ap-stack"><span class="ap-eyebrow">AgentPey · app en ChatGPT</span><h1>${esc(p.domain)}</h1></section>`;
  const form = (action: "confirmar" | "retirar", label: string) => `
<form method="post" action="/permiso/${esc(p.token)}/${action}"><button class="ap-btn">${label}</button></form>`;
  if (p.status === "pendiente") {
    return page("Confirmar · AgentPey", `${head}<section class="ap-card ap-stack">
<p>Confirma que los productos de <b>${esc(p.domain)}</b> aparezcan en la app de AgentPey en ChatGPT, según las <a href="${CONDITIONS_PATH}">condiciones</a>. Es gratis y puedes retirarte cuando quieras desde esta misma página.</p>
${form("confirmar", "Confirmo")}</section>`);
  }
  if (p.status === "confirmado") {
    return page("Tu permiso · AgentPey", `${head}<section class="ap-card ap-stack">
<p><b>Confirmado.</b> Tus productos aparecen en la app de AgentPey en ChatGPT. Guarda este enlace: con él puedes retirarte.</p>
${form("retirar", "Retirar mi tienda")}</section>`);
  }
  return page("Tu permiso · AgentPey", `${head}<section class="ap-card ap-stack">
<p><b>Retirado.</b> Tus productos ya no aparecen en la app. Si quieres volver, haz el <a href="/diagnostico">diagnóstico gratis</a> y pídelo de nuevo.</p></section>`);
}
