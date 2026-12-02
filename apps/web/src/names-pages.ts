/**
 * AgentPey Names, as pages a person can open: `agentpey.com/names` explains it and looks a name up through the
 * federation server, and `agentpey.com/names/<name>` is one person's payment card — their name, their account, a QR
 * any wallet can scan, and where to check it on the network. Nothing here signs or moves funds; it only shows what
 * `/federation` already answers, from the same `names.json`.
 */
import QRCode from "qrcode";

import { type NamesFile } from "./federation.js";

/** The domain these pages speak for; other domains host their own `stellar.toml`. */
export const NAMES_DOMAIN = "agentpey.com";
const NAME_PATH = /^\/names\/([a-z0-9._@+-]{1,64})\/?$/;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

const STYLE = `
:root{--bg:#f6f7fb;--card:#fff;--ink:#14161c;--muted:#5f6470;--line:#e3e6ee;--accent:#176bff;--accent2:#14b8a6;--ok:#12a150;--chip:#eef4ff}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0b0d12;--card:#141821;--ink:#f2f3f5;--muted:#a1a7b3;--line:#262b36;--ok:#3ccf7c;--chip:#16233d;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#0b0d12;--card:#141821;--ink:#f2f3f5;--muted:#a1a7b3;--line:#262b36;--ok:#3ccf7c;--chip:#16233d;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--accent)}
.w{max-width:560px;margin:0 auto;padding-block:28px 56px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
.brand{font:600 13px Inter,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);text-decoration:none}
h1{font:700 clamp(28px,7vw,40px)/1.1 "Inter Tight",Inter,sans-serif;letter-spacing:-.02em;margin:14px 0 8px;text-wrap:balance}
.star{background:linear-gradient(90deg,var(--accent),var(--accent2));-webkit-background-clip:text;background-clip:text;color:transparent}
.lead{color:var(--muted);margin:0 0 22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:22px;display:grid;gap:16px}
.name{font:700 clamp(22px,6vw,30px)/1.2 "Inter Tight",Inter,sans-serif;word-break:break-all;margin:0}
.ok{display:inline-flex;align-items:center;gap:6px;color:var(--ok);font-weight:600;font-size:14px}
.qr{background:#fff;border-radius:14px;padding:12px;width:min(260px,100%);justify-self:center}
.qr svg{display:block;width:100%;height:auto}
.label{font:600 12px Inter,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 4px}
.addr{font:14px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;background:var(--chip);border-radius:10px;padding:10px 12px;margin:0}
.row{display:flex;flex-wrap:wrap;gap:8px}
.btn{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:999px;padding:9px 16px;font:600 14px Inter,sans-serif;cursor:pointer;text-decoration:none}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
form{display:flex;gap:8px;flex-wrap:wrap}
input{flex:1 1 220px;min-width:0;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:12px;padding:11px 14px;font:16px Inter,sans-serif}
#out{min-height:24px}
.note{color:var(--muted);font-size:14px;margin:0}
ol{margin:0;padding-left:20px;color:var(--muted)}
`;

function page(title: string, description: string, body: string, script = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="icon" href="/brand/agentpey-favicon.svg" type="image/svg+xml">
<style>${STYLE}</style>
</head>
<body>
<div class="w">
<a class="brand" href="/names">AgentPey Names</a>
${body}
</div>
${script === "" ? "" : `<script>${script}</script>`}
</body>
</html>`;
}

/** `agentpey.com/names`: what it is, and a lookup that asks `/federation` like any wallet does. */
export function namesIndexPage(): string {
  const body = `
<h1>Your domain is your <span class="star">payment name</span> on Stellar</h1>
<p class="lead">Get paid at <strong>ventas*yourbrand.com</strong> from any Stellar wallet, verified by the domain you already own. AgentPey only resolves names: it never holds funds.</p>
<div class="card">
  <form id="f" autocomplete="off">
    <input id="q" name="q" placeholder="vicente*agentpey.com" aria-label="A Stellar name" required>
    <button class="btn primary" type="submit">Look up</button>
  </form>
  <div id="out" aria-live="polite"></div>
  <p class="note">Try it in a wallet: type the name where you would paste an address. It works in LOBSTR, Vary and others, with no change to them.</p>
</div>`;
  const script = `
const f=document.getElementById("f"),q=document.getElementById("q"),out=document.getElementById("out");
const esc=s=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
f.addEventListener("submit",async e=>{e.preventDefault();let v=q.value.trim().toLowerCase();if(v&&!v.includes("*"))v+="*${NAMES_DOMAIN}";
out.textContent="Looking up…";
try{const r=await fetch("/federation?type=name&q="+encodeURIComponent(v));const j=await r.json();
if(!r.ok){out.innerHTML='<p class="note">'+esc(v)+' is not registered.</p>';return;}
const [n,d]=j.stellar_address.split("*");const link=d==="${NAMES_DOMAIN}"?' <a href="/names/'+encodeURIComponent(n)+'">Open its page</a>':"";
out.innerHTML='<p class="ok">✓ '+esc(j.stellar_address)+'</p><p class="addr">'+esc(j.account_id)+'</p><p class="note">'+link+'</p>';}
catch{out.innerHTML='<p class="note">The lookup failed; try again.</p>';}});`;
  return page("AgentPey Names", "Your domain is your payment name on Stellar.", body, script);
}

/** One person's card, or undefined when the name is not registered here. */
export async function namesProfilePage(file: NamesFile, name: string): Promise<string | undefined> {
  const account = file.domains[NAMES_DOMAIN]?.names[name];
  if (account === undefined) return undefined;
  const address = `${name}*${NAMES_DOMAIN}`;
  // The QR holds the bare account: every wallet's scanner reads it. The button offers a SEP-7 payment request too.
  const qr = await QRCode.toString(account, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#14161c", light: "#ffffff" } });
  const pay = `web+stellar:pay?destination=${account}`;
  const body = `
<h1>Pay <span class="star">${escapeHtml(address)}</span></h1>
<p class="lead">Type this name in any Stellar wallet, or scan the code.</p>
<div class="card">
  <div>
    <p class="name">${escapeHtml(address)}</p>
    <span class="ok">✓ Verified by agentpey.com</span>
  </div>
  <div class="qr" role="img" aria-label="QR code of the account">${qr}</div>
  <div>
    <p class="label">Stellar account</p>
    <p class="addr" id="addr">${escapeHtml(account)}</p>
  </div>
  <div class="row">
    <button class="btn primary" type="button" id="copy">Copy name</button>
    <button class="btn" type="button" id="copyAddr">Copy account</button>
    <a class="btn" href="${escapeHtml(pay)}">Open in wallet</a>
  </div>
  <div>
    <p class="label">Check it yourself</p>
    <ol>
      <li><a href="/.well-known/stellar.toml">agentpey.com/.well-known/stellar.toml</a> names this domain's name server and lists the account.</li>
      <li><a href="/federation?type=name&amp;q=${encodeURIComponent(address)}">The name server</a> answers this name with this account.</li>
      <li><a href="https://stellar.expert/explorer/public/account/${escapeHtml(account)}" rel="noopener">StellarExpert</a> shows the account on the network.</li>
    </ol>
  </div>
</div>`;
  const script = `
const copy=(id,text)=>document.getElementById(id).addEventListener("click",async e=>{const b=e.currentTarget,t=b.textContent;
try{await navigator.clipboard.writeText(text);b.textContent="Copied";}catch{const r=document.createRange();r.selectNodeContents(document.getElementById("addr"));const s=getSelection();s.removeAllRanges();s.addRange(r);}
setTimeout(()=>b.textContent=t,1500);});
copy("copy",${JSON.stringify(address)});copy("copyAddr",${JSON.stringify(account)});`;
  return page(`${address} · AgentPey Names`, `Pay ${address} on Stellar.`, body, script);
}

/** `/names/<name>` → the name, lower-cased; anything else → undefined. */
export function namesProfileName(pathname: string): string | undefined {
  return NAME_PATH.exec(pathname.toLowerCase())?.[1];
}
