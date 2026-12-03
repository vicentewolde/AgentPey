/**
 * AgentPey Names, as pages a person can open: `agentpey.com/names` explains it, shows it working and looks a name up
 * through the federation server, and `agentpey.com/names/<name>` is one person's payment card — their name, their
 * account, a QR any wallet can scan, and a live check, run in the visitor's browser, that the domain, the name server
 * and the network all agree. Nothing here signs or moves funds; it only shows what `/federation` already answers, from
 * the same `names.json`. The look is AgentPey's design system (`/brand/agentpey.css`) plus a night sky of its own.
 */
import QRCode from "qrcode";

import { type NamesFile } from "./federation.js";

/** The domain these pages speak for; other domains host their own `stellar.toml`. */
export const NAMES_DOMAIN = "agentpey.com";
const NAME_PATH = /^\/names\/([a-z0-9._@+-]{1,64})\/?$/;
const HORIZON = "https://horizon.stellar.org";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

/** `GBMKMUYA…A2ILY7GN`: how wallets show an account, so it fits one line and matches what LOBSTR and Varial display. */
export function shortAccount(account: string): string {
  return `${account.slice(0, 8)}…${account.slice(-8)}`;
}

/** The account in groups of four, so the full key reads (and wraps) in clean chunks. */
function groupedAccount(account: string): string {
  return (account.match(/.{1,4}/g) ?? []).map((group) => `<span>${group}</span>`).join("");
}

/** A colour of the person's own, the same on every visit: a hue taken from their account. */
function hueOf(account: string): number {
  let hash = 0;
  for (const char of account) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

function avatar(name: string, account: string, size: "lg" | "sm" = "lg"): string {
  const hue = hueOf(account);
  const letter = escapeHtml((name[0] ?? "?").toUpperCase());
  return `<span class="avatar ${size}" style="--h:${hue}" aria-hidden="true">${letter}</span>`;
}

/** The asterisk of a Stellar name, drawn as a six-point star; the real `*` stays in the text for copy and screen readers. */
const STAR_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5v19M3.8 7.25l16.4 9.5M3.8 16.75l16.4-9.5"/></svg>`;

/** `vicente ✱ agentpey.com`: the name loud, the star in colour, the domain quiet. */
function handle(name: string, domain: string, tag: "h1" | "p" = "p"): string {
  return `<${tag} class="handle" aria-label="${escapeHtml(`${name}*${domain}`)}"><span class="h-name">${escapeHtml(name)}</span><span class="h-star">${STAR_SVG}<span class="vh">*</span></span><span class="h-dom">${escapeHtml(domain)}</span></${tag}>`;
}

const STYLE = `
:root{--sky1:rgba(23,107,255,.16);--sky2:rgba(20,184,166,.14);--dot:rgba(29,29,31,.18);--glass:color-mix(in srgb,var(--ap-surface) 86%,transparent);--ring:conic-gradient(from var(--a),#176bff,#14b8a6,#8b5cf6,#176bff)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--sky1:rgba(41,151,255,.22);--sky2:rgba(109,242,192,.14);--dot:rgba(255,255,255,.7);--glass:color-mix(in srgb,var(--ap-surface) 78%,transparent)}}
:root[data-theme="dark"]{--sky1:rgba(41,151,255,.22);--sky2:rgba(109,242,192,.14);--dot:rgba(255,255,255,.7);--glass:color-mix(in srgb,var(--ap-surface) 78%,transparent)}
@property --a{syntax:"<angle>";inherits:false;initial-value:0deg}
body.ap{min-height:100vh;overflow-x:hidden;background:var(--ap-bg)}
.sky{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.sky i{position:absolute;border-radius:50%;filter:blur(70px)}
.sky .b1{width:56vmax;height:56vmax;left:-18vmax;top:-22vmax;background:var(--sky1);animation:drift 22s ease-in-out infinite alternate}
.sky .b2{width:48vmax;height:48vmax;right:-16vmax;bottom:-20vmax;background:var(--sky2);animation:drift 26s ease-in-out infinite alternate-reverse}
.sky .stars{position:absolute;inset:0;background-image:radial-gradient(1.5px 1.5px at 12% 18%,var(--dot),transparent 60%),radial-gradient(1px 1px at 28% 72%,var(--dot),transparent 60%),radial-gradient(1.5px 1.5px at 44% 34%,var(--dot),transparent 60%),radial-gradient(1px 1px at 63% 12%,var(--dot),transparent 60%),radial-gradient(1.5px 1.5px at 78% 58%,var(--dot),transparent 60%),radial-gradient(1px 1px at 88% 26%,var(--dot),transparent 60%),radial-gradient(1px 1px at 52% 88%,var(--dot),transparent 60%),radial-gradient(1.5px 1.5px at 7% 54%,var(--dot),transparent 60%),radial-gradient(1px 1px at 94% 84%,var(--dot),transparent 60%),radial-gradient(1px 1px at 36% 6%,var(--dot),transparent 60%);animation:twinkle 5s ease-in-out infinite alternate}
.sky .stars.s2{transform:translate(9%,13%) scale(1.15);animation-delay:-2.5s;opacity:.7}
@keyframes drift{to{transform:translate(8vmax,6vmax) scale(1.08)}}
@keyframes twinkle{from{opacity:.35}to{opacity:1}}
.page{position:relative;z-index:1}
.ap-main{padding-block:40px 64px;gap:32px}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-block:18px 0}
.top .ap-brand{font-size:1.05rem}
.pill{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ap-hair);background:var(--glass);border-radius:var(--ap-pill);padding:5px 12px;font-size:.8125rem;font-weight:600;color:var(--ap-ink-2);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
.pill .dotlive{width:7px;height:7px;border-radius:50%;background:var(--ap-ok);box-shadow:0 0 0 0 var(--ap-ok);animation:pulse 2s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--ap-ok) 60%,transparent)}100%{box-shadow:0 0 0 9px transparent}}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}

/* the name: vicente ✱ agentpey.com */
.handle{display:flex;flex-wrap:wrap;align-items:center;column-gap:.12em;margin:0;font-family:var(--ap-display);font-weight:700;letter-spacing:-.03em;line-height:1.05;font-size:clamp(2.1rem,6.4vw,3.6rem);color:var(--ap-ink);min-width:0}
.h-name{overflow-wrap:anywhere}
.h-star{position:relative;display:inline-grid;place-items:center;width:.72em;height:.72em;flex:none}
.h-star svg{width:100%;height:100%;fill:none;stroke:url(#starg);stroke-width:3.2;stroke-linecap:round;filter:drop-shadow(0 0 .12em color-mix(in srgb,var(--ap-accent) 70%,transparent));animation:spin 14s linear infinite}
.h-dom{color:var(--ap-ink-2);font-weight:600;font-size:.62em;letter-spacing:-.02em;white-space:nowrap}
.handle.sm{font-size:1.35rem;column-gap:.1em}
.handle.sm .h-dom{font-size:.8em}
@keyframes spin{to{transform:rotate(360deg)}}

/* avatar: the person's initial on a colour of their own */
.avatar{display:inline-grid;place-items:center;flex:none;border-radius:50%;color:#fff;font-family:var(--ap-display);font-weight:700;background:linear-gradient(135deg,hsl(var(--h) 85% 58%),hsl(calc(var(--h) + 70) 80% 48%));box-shadow:0 8px 24px -8px hsl(var(--h) 80% 50% / .7)}
.avatar.lg{width:64px;height:64px;font-size:28px}
.avatar.sm{width:40px;height:40px;font-size:18px}

/* the pass: a card with a slowly turning colour edge */
.pass{position:relative;border-radius:28px;padding:1.5px;background:var(--ring);animation:turn 8s linear infinite}
.pass::before{content:"";position:absolute;inset:-30px;z-index:-1;background:var(--ring);filter:blur(44px);opacity:.28;border-radius:inherit;animation:inherit}
.pass-in{border-radius:27px;background:var(--ap-surface);padding:clamp(20px,4vw,34px);display:grid;gap:26px;grid-template-columns:minmax(0,1fr) auto;align-items:center}
@keyframes turn{to{--a:360deg}}
.who{display:grid;gap:18px;min-width:0}
.who-top{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.badge{display:inline-flex;align-items:center;gap:6px;font-size:.875rem;font-weight:600;color:var(--ap-ok);background:var(--ap-ok-soft);border-radius:var(--ap-pill);padding:5px 12px 5px 9px}
.badge svg{width:16px;height:16px}
.acct{display:flex;align-items:center;gap:10px;background:var(--ap-bg);border:1px solid var(--ap-hair);border-radius:14px;padding:10px 10px 10px 14px;min-width:0}
.acct-l{font-size:.75rem;font-weight:600;color:var(--ap-ink-2);text-transform:uppercase;letter-spacing:.06em;flex:none}
.acct code{font-family:var(--ap-mono);font-size:1rem;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0;color:var(--ap-ink)}
.icon-btn{flex:none;display:inline-grid;place-items:center;width:36px;height:36px;border-radius:10px;border:0;background:transparent;color:var(--ap-ink-2);cursor:pointer}
.icon-btn:hover{background:var(--ap-surface-2);color:var(--ap-ink)}
.icon-btn svg{width:18px;height:18px}
.full{display:grid;grid-template-columns:repeat(auto-fill,minmax(3.4em,1fr));gap:4px 8px;font-family:var(--ap-mono);font-size:.875rem;color:var(--ap-ink-2);margin:-6px 0 0;padding:0 4px}
.full span{text-align:center}
.more{justify-self:start;background:none;border:0;padding:0;font:inherit;font-size:.875rem;color:var(--ap-link);cursor:pointer}
.acts{display:flex;flex-wrap:wrap;gap:10px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border-radius:var(--ap-pill);padding:12px 20px;font:600 .9375rem var(--ap-text);border:1px solid var(--ap-hair);background:var(--ap-surface);color:var(--ap-ink);cursor:pointer;text-decoration:none;transition:transform .15s ease,box-shadow .2s ease}
.btn:hover{transform:translateY(-1px);text-decoration:none}
.ap a.btn:hover{text-decoration:none}
.btn.primary{background:var(--ap-accent);border-color:var(--ap-accent);color:var(--ap-accent-ink);box-shadow:0 10px 26px -12px var(--ap-accent)}
.btn svg{width:17px;height:17px}
.qrbox{display:grid;gap:10px;justify-items:center}
.qr{position:relative;background:#fff;border-radius:20px;padding:12px;width:220px;max-width:100%;box-shadow:0 18px 40px -22px rgba(0,0,0,.5)}
.qr svg{display:block;width:100%;height:auto}
.qr::after{content:"";position:absolute;left:12px;right:12px;height:2px;top:12px;background:linear-gradient(90deg,transparent,#14b8a6,transparent);box-shadow:0 0 12px #14b8a6;animation:scan 3.2s ease-in-out infinite;border-radius:2px}
@keyframes scan{0%,100%{top:14px;opacity:0}10%,90%{opacity:1}50%{top:calc(100% - 16px)}}
.qr-cap{font-size:.8125rem;color:var(--ap-ink-2);font-weight:500}

/* the live check: three steps that turn green as the browser confirms them */
.sec-h{display:flex;align-items:baseline;justify-content:space-between;gap:8px 16px;flex-wrap:wrap}
.sec-h h2{font-size:clamp(1.3rem,2.6vw,1.6rem)}
.checks{list-style:none;margin:0;padding:0;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))}
.check{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px;align-items:start;background:var(--glass);border:1px solid var(--ap-hair);border-radius:18px;padding:16px;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transition:border-color .4s ease}
.check[data-s="ok"]{border-color:color-mix(in srgb,var(--ap-ok) 45%,var(--ap-hair))}
.mark{grid-row:span 3;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:var(--ap-surface-2);color:var(--ap-ink-2)}
.mark svg{width:16px;height:16px}
.check .spin{width:16px;height:16px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:spin .8s linear infinite}
.check[data-s="ok"] .mark{background:var(--ap-ok);color:#fff;animation:pop .4s cubic-bezier(.3,1.6,.5,1)}
.check[data-s="fail"] .mark{background:var(--ap-warn-soft);color:var(--ap-warn)}
.check b{font-weight:600;font-size:.9375rem}
.check p{color:var(--ap-ink-2);font-size:.875rem;line-height:1.4}
.check code{white-space:nowrap}
.check a{font-size:.875rem;font-weight:600}
@keyframes pop{from{transform:scale(.3)}to{transform:scale(1)}}
.note{color:var(--ap-ink-2);font-size:.875rem}

/* index: hero, the wallet demo, the lookup and the directory */
.hero{display:grid;gap:18px;text-align:center;justify-items:center;padding-top:16px}
.hero h1{font-size:clamp(2.4rem,7vw,4.2rem)}
.hero .ap-sub{max-width:40ch}
.demo{width:min(100%,460px);margin:6px auto 0;background:var(--glass);border:1px solid var(--ap-hair);border-radius:24px;padding:18px;display:grid;gap:12px;text-align:left;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);box-shadow:0 30px 60px -36px rgba(0,0,0,.55)}
.demo-h{display:flex;justify-content:space-between;align-items:center;font-size:.8125rem;color:var(--ap-ink-2);font-weight:600}
.demo-f{display:flex;align-items:center;gap:10px;background:var(--ap-bg);border:1px solid var(--ap-hair);border-radius:14px;padding:12px 14px;font-family:var(--ap-mono);font-size:1rem;min-height:48px;min-width:0}
.demo-f .lbl{font-family:var(--ap-text);color:var(--ap-ink-2);font-size:.8125rem;font-weight:600;flex:none}
.demo-f .typed{white-space:nowrap;overflow:hidden;min-width:0}
.caret{display:inline-block;width:2px;height:1.1em;background:var(--ap-accent);vertical-align:-.15em;animation:blink 1s steps(1) infinite}
@keyframes blink{50%{opacity:0}}
.demo-r{display:flex;align-items:center;gap:12px;border-radius:14px;padding:10px 12px;background:var(--ap-ok-soft);opacity:0;transform:translateY(6px);transition:opacity .35s ease,transform .35s ease;min-width:0}
.demo-r.on{opacity:1;transform:none}
.demo-r .t{display:grid;min-width:0}
.demo-r .t b{font-size:.875rem;color:var(--ap-ok)}
.demo-r .t code{font-family:var(--ap-mono);font-size:.875rem;color:var(--ap-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.find{display:grid;gap:14px}
.field{display:flex;align-items:center;flex-wrap:wrap;gap:10px;background:var(--ap-surface);border:1.5px solid var(--ap-hair);border-radius:18px;padding:8px 8px 8px 18px;transition:border-color .2s ease,box-shadow .2s ease}
.field:focus-within{border-color:var(--ap-accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--ap-accent) 20%,transparent)}
.field label{display:flex;align-items:center;flex:1 1 220px;min-width:0;font-family:var(--ap-display);font-size:1.25rem;font-weight:600}
.ap .field input{flex:1 1 0;width:0;min-width:4ch;border:0;border-radius:0;box-shadow:none;background:transparent;color:var(--ap-ink);font:inherit;outline:none;padding:6px 0;margin:0}
#out:empty{display:none}
.hit{display:flex;align-items:center;gap:14px;flex-wrap:wrap;background:var(--ap-surface);border:1px solid var(--ap-hair);border-radius:18px;padding:14px 16px;animation:rise .35s ease}
.hit .t{display:grid;gap:2px;flex:1;min-width:0}
.hit code{font-family:var(--ap-mono);font-size:.875rem;color:var(--ap-ink-2)}
.miss{color:var(--ap-ink-2);padding:4px 2px;animation:rise .35s ease}
@keyframes rise{from{opacity:0;transform:translateY(8px)}}
.people{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr))}
.person{display:flex;align-items:center;gap:14px;background:var(--glass);border:1px solid var(--ap-hair);border-radius:18px;padding:14px 16px;color:var(--ap-ink);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transition:transform .2s ease,border-color .2s ease}
.ap a.person:hover{transform:translateY(-2px);border-color:var(--ap-accent);text-decoration:none}
.person .t{display:grid;gap:2px;min-width:0}
.person code{font-family:var(--ap-mono);font-size:.8125rem;color:var(--ap-ink-2)}
.steps{list-style:none;margin:0;padding:0;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));counter-reset:s}
.steps li{background:var(--glass);border:1px solid var(--ap-hair);border-radius:18px;padding:18px;display:grid;gap:6px;counter-increment:s;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
.steps li::before{content:counter(s);width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--ap-accent-soft);color:var(--ap-accent);font-weight:700;font-size:.875rem}
.steps b{font-size:1rem}
.steps p{color:var(--ap-ink-2);font-size:.9rem}
.reveal{animation:rise .6s ease both}
.reveal.d1{animation-delay:.08s}.reveal.d2{animation-delay:.16s}.reveal.d3{animation-delay:.24s}
.toast{position:fixed;left:50%;bottom:calc(24px + env(safe-area-inset-bottom,0px));transform:translate(-50%,20px);background:var(--ap-ink);color:var(--ap-bg);border-radius:var(--ap-pill);padding:10px 18px;font-weight:600;font-size:.9rem;opacity:0;pointer-events:none;transition:opacity .25s ease,transform .25s ease;z-index:30;max-width:calc(100% - 32px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.toast.on{opacity:1;transform:translate(-50%,0)}
.burst{position:fixed;width:8px;height:8px;pointer-events:none;z-index:31;border-radius:2px;animation:fly .7s ease-out forwards}
@keyframes fly{to{transform:translate(var(--x),var(--y)) rotate(200deg);opacity:0}}
@media (max-width:640px){
  .pass-in{grid-template-columns:minmax(0,1fr)}
  .qrbox{order:2}
  .acts .btn{flex:1 1 auto}
  .avatar.lg{width:52px;height:52px;font-size:23px}
  .acct-l{display:none}
  .acct code{font-size:.9375rem}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}.demo-r{opacity:1;transform:none}}
`;

const ICON = {
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  seal: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1.8l2.6 1.9 3.2-.1 1 3 2.6 1.9-1 3.1 1 3-2.6 1.9-1 3.1-3.2-.1L12 22.2l-2.6-1.9-3.2.1-1-3.1-2.6-1.9 1-3-1-3.1 2.6-1.9 1-3 3.2.1z"/><path d="M8 12.3l2.7 2.7L16.2 9.4" fill="none" stroke="var(--ap-ok-soft)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  wallet: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h13v4"/><rect x="3" y="7" width="18" height="13" rx="2.5"/><circle cx="16.5" cy="13.5" r="1.3" fill="currentColor"/></svg>`,
  star: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/></svg>`,
};

const MARK = `<svg viewBox="0 0 512 512" aria-hidden="true"><defs><mask id="corte" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512"><rect width="512" height="512" fill="#fff"/><path d="M378 112l54 54" stroke="#000" stroke-width="60"/></mask></defs><g mask="url(#corte)" fill="none" stroke="currentColor" stroke-width="60"><path d="M72 416 196 96h86v320"/><path d="M136 282h146"/><path d="M282 112h96"/><path d="M432 166v84l-48 48H282"/></g></svg>`;

/** The shared client code: copying with a toast and a little burst of stars. Plain JS, no template literals. */
const CLIENT_COMMON = `
var toastEl=document.querySelector(".toast"),tt;
function toast(msg){toastEl.textContent=msg;toastEl.classList.add("on");clearTimeout(tt);tt=setTimeout(function(){toastEl.classList.remove("on")},1800);}
function burst(el){if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;var r=el.getBoundingClientRect(),cs=["#176bff","#14b8a6","#8b5cf6","#6df2c0","#2997ff"];
for(var i=0;i<14;i++){var p=document.createElement("i");p.className="burst";var a=Math.PI*2*i/14,d=40+Math.random()*40;p.style.left=(r.left+r.width/2)+"px";p.style.top=(r.top+r.height/2)+"px";p.style.background=cs[i%cs.length];p.style.setProperty("--x",Math.cos(a)*d+"px");p.style.setProperty("--y",Math.sin(a)*d+"px");document.body.appendChild(p);setTimeout(p.remove.bind(p),750);}}
function copyText(btn,text,label){var done=function(){toast(label);burst(btn);};
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(done,function(){fallback(text);done();});}else{fallback(text);done();}}
function fallback(text){var t=document.createElement("textarea");t.value=text;t.style.position="fixed";t.style.opacity="0";document.body.appendChild(t);t.select();try{document.execCommand("copy")}catch(e){}t.remove();}
`;

function page(title: string, description: string, body: string, script: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<link rel="icon" href="/brand/agentpey-favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@600;700&family=Inter:wght@400;500;600&display=swap">
<link rel="stylesheet" href="/brand/agentpey.css">
<style>${STYLE}</style>
</head>
<body class="ap">
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="starg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f7dff"/><stop offset=".55" stop-color="#14b8a6"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient></defs></svg>
<div class="sky" aria-hidden="true"><i class="b1"></i><i class="b2"></i><div class="stars"></div><div class="stars s2"></div></div>
<div class="page">
<header class="ap-wrap top">
  <a class="ap-brand" href="/names">${MARK}<span>AgentPey Names</span></a>
  <span class="pill"><span class="dotlive"></span>Live on Stellar</span>
</header>
<main class="ap-wrap ap-main">
${body}
</main>
<footer class="ap-wrap note" style="padding-block:0 40px;text-align:center">AgentPey only resolves names. It never holds funds. <a href="/">agentpey.com</a></footer>
</div>
<div class="toast" role="status" aria-live="polite"></div>
<script>${CLIENT_COMMON}${script}</script>
</body>
</html>`;
}

/** `agentpey.com/names`: what it is, a wallet showing it, a lookup that asks `/federation`, and who is registered here. */
export function namesIndexPage(file: NamesFile): string {
  const names = Object.entries(file.domains[NAMES_DOMAIN]?.names ?? {});
  const [demoName, demoAccount] = names[0] ?? ["vicente", "GBMKMUYAZEI7HWWU4MOOIUH2TUMW3NJZZBFNVKGWFPHBN3HGA2ILY7GN"];
  const people = names
    .map(([name, account]) => `<a class="person" href="/names/${encodeURIComponent(name)}">${avatar(name, account, "sm")}<span class="t">${handle(name, NAMES_DOMAIN).replace('class="handle"', 'class="handle sm"')}<code>${shortAccount(account)}</code></span></a>`)
    .join("");
  const body = `
<section class="hero">
  <span class="pill reveal">${ICON.star.replace("<svg", '<svg width="14" height="14"')}SEP-2 names for any Stellar wallet</span>
  <h1 class="reveal d1">Your domain is your <span class="ap-grad">payment name</span></h1>
  <p class="ap-sub reveal d2">Get paid at <strong>you*yourbrand.com</strong> instead of a 56-character address. Verified by the domain you already own.</p>
  <div class="demo reveal d3" aria-label="A wallet resolving ${escapeHtml(`${demoName}*${NAMES_DOMAIN}`)}">
    <div class="demo-h"><span>Send XLM or USDC</span><span>any Stellar wallet</span></div>
    <div class="demo-f"><span class="lbl">To</span><span class="typed" id="typed"></span><span class="caret"></span></div>
    <div class="demo-r" id="demoR">${avatar(demoName, demoAccount, "sm")}<span class="t"><b>✓ Found on ${NAMES_DOMAIN}</b><code>${shortAccount(demoAccount)}</code></span></div>
  </div>
</section>

<section class="find" aria-labelledby="try">
  <div class="sec-h"><h2 id="try">Look up a name</h2><span class="note">Asks the name server, like a wallet does. Typing just the name works too.</span></div>
  <form id="f" class="field" autocomplete="off">
    <label for="q"><input id="q" name="q" placeholder="${escapeHtml(`${demoName}*${NAMES_DOMAIN}`)}" spellcheck="false" autocapitalize="none" required></label>
    <button class="btn primary" type="submit">Look up</button>
  </form>
  <div id="out" aria-live="polite"></div>
</section>

${people === "" ? "" : `<section class="find" aria-labelledby="who"><div class="sec-h"><h2 id="who">On ${NAMES_DOMAIN}</h2><span class="note">${names.length} ${names.length === 1 ? "name" : "names"}</span></div><div class="people">${people}</div></section>`}

<section class="find" aria-labelledby="how">
  <div class="sec-h"><h2 id="how">How it works</h2></div>
  <ol class="steps">
    <li><b>Your domain says who answers</b><p>A small file on your site, <code>stellar.toml</code>, points wallets to your name server.</p></li>
    <li><b>The name server answers</b><p>A wallet asks for <code>you*yourbrand.com</code> and gets your account back.</p></li>
    <li><b>The wallet pays</b><p>LOBSTR, Varial and others do it already, with nothing to install.</p></li>
  </ol>
</section>`;
  const script = `
var full=${JSON.stringify(`${demoName}*${NAMES_DOMAIN}`)},ty=document.getElementById("typed"),dr=document.getElementById("demoR");
function demo(){ty.textContent="";dr.classList.remove("on");var i=0;
var t=setInterval(function(){i++;ty.textContent=full.slice(0,i);if(i>=full.length){clearInterval(t);setTimeout(function(){dr.classList.add("on")},450);setTimeout(demo,4800);}},85);}
if(matchMedia("(prefers-reduced-motion: reduce)").matches){ty.textContent=full;dr.classList.add("on");}else{setTimeout(demo,700);}
var f=document.getElementById("f"),q=document.getElementById("q"),out=document.getElementById("out");
var esc=function(s){return s.replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});};
f.addEventListener("submit",function(e){e.preventDefault();var v=q.value.trim().toLowerCase();if(!v)return;if(v.indexOf("*")<0)v+="*${NAMES_DOMAIN}";
out.innerHTML='<p class="miss">Looking up '+esc(v)+'…</p>';
fetch("/federation?type=name&q="+encodeURIComponent(v)).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j};});}).then(function(x){
if(!x.ok){out.innerHTML='<p class="miss"><strong>'+esc(v)+'</strong> is not registered yet.</p>';return;}
var a=x.j.stellar_address,id=x.j.account_id,p=a.split("*"),short=id.slice(0,8)+"…"+id.slice(-8);
var link=p[1]==="${NAMES_DOMAIN}"?'<a class="btn" href="/names/'+encodeURIComponent(p[0])+'">Open card →</a>':"";
out.innerHTML='<div class="hit"><span class="t"><span class="badge">${ICON.check.replace(/"/g, "\\'")} '+esc(a)+'</span><code>'+esc(short)+'</code></span>'+link+'</div>';
}).catch(function(){out.innerHTML='<p class="miss">The lookup failed. Try again.</p>';});});`;
  return page("AgentPey Names", "Your domain is your payment name on Stellar. Verified by the domain you already own.", body, script);
}

/** One person's card, or undefined when the name is not registered here. */
export async function namesProfilePage(file: NamesFile, name: string): Promise<string | undefined> {
  const account = file.domains[NAMES_DOMAIN]?.names[name];
  if (account === undefined) return undefined;
  const address = `${name}*${NAMES_DOMAIN}`;
  // The QR holds the bare account: every wallet's scanner reads it. The button offers a SEP-7 payment request too.
  const qr = await QRCode.toString(account, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#14161c", light: "#ffffff" } });
  const pay = `web+stellar:pay?destination=${account}`;
  const federation = `/federation?type=name&q=${encodeURIComponent(address)}`;
  const body = `
<section class="pass reveal" aria-label="Payment card of ${escapeHtml(address)}">
  <div class="pass-in">
    <div class="who">
      <div class="who-top">${avatar(name, account)}<span class="badge">${ICON.seal} Verified by ${NAMES_DOMAIN}</span></div>
      ${handle(name, NAMES_DOMAIN, "h1")}
      <p class="note" style="margin-top:-8px">Type this name in any Stellar wallet where you would paste an address.</p>
      <div class="acct"><span class="acct-l">Account</span><code title="${escapeHtml(account)}">${shortAccount(account)}</code><button class="icon-btn" type="button" id="copyAddr" aria-label="Copy the full account">${ICON.copy}</button></div>
      <button class="more" type="button" id="more" aria-expanded="false" aria-controls="full">Show full account</button>
      <p class="full" id="full" hidden>${groupedAccount(account)}</p>
      <div class="acts">
        <button class="btn primary" type="button" id="copy">${ICON.copy} Copy name</button>
        <a class="btn" href="${escapeHtml(pay)}">${ICON.wallet} Pay in wallet app</a>
      </div>
    </div>
    <div class="qrbox">
      <div class="qr" role="img" aria-label="QR code of the account">${qr}</div>
      <span class="qr-cap">Scan with any Stellar wallet</span>
    </div>
  </div>
</section>

<section class="find reveal d2" aria-labelledby="ver">
  <div class="sec-h"><h2 id="ver">Checked live, right now</h2><span class="note">Your browser asks each source directly.</span></div>
  <ol class="checks">
    <li class="check" id="c1" data-s="wait"><span class="mark"><span class="spin"></span></span><b>The domain names its server</b><p>agentpey.com publishes a <code>stellar.toml</code> pointing to its name server.</p><a href="/.well-known/stellar.toml">View the file ↗</a></li>
    <li class="check" id="c2" data-s="wait"><span class="mark"><span class="spin"></span></span><b>The server answers this name</b><p><strong>${escapeHtml(name)}</strong> resolves to <code>${shortAccount(account)}</code>.</p><a href="${escapeHtml(federation)}">See the answer ↗</a></li>
    <li class="check" id="c3" data-s="wait"><span class="mark"><span class="spin"></span></span><b>The account is on Stellar</b><p>It exists on the public network and can receive payments.</p><a href="https://stellar.expert/explorer/public/account/${escapeHtml(account)}" target="_blank" rel="noopener">Open in StellarExpert ↗</a></li>
  </ol>
</section>`;
  const script = `
var ACCT=${JSON.stringify(account)},NAME=${JSON.stringify(address)};
document.getElementById("copy").addEventListener("click",function(e){copyText(e.currentTarget,NAME,"Copied "+NAME);});
document.getElementById("copyAddr").addEventListener("click",function(e){copyText(e.currentTarget,ACCT,"Copied the full account");});
var more=document.getElementById("more"),full=document.getElementById("full");
more.addEventListener("click",function(){var open=full.hidden;full.hidden=!open;more.setAttribute("aria-expanded",String(open));more.textContent=open?"Hide full account":"Show full account";});
var OK=${JSON.stringify(ICON.check)};
function mark(id,ok){var el=document.getElementById(id);el.dataset.s=ok?"ok":"fail";el.querySelector(".mark").innerHTML=ok?OK:"!";}
function step(id,delay,run){return new Promise(function(res){setTimeout(function(){run().then(function(ok){mark(id,ok);res();},function(){mark(id,false);res();});},delay);});}
step("c1",500,function(){return fetch("/.well-known/stellar.toml").then(function(r){return r.text().then(function(t){return r.ok&&t.indexOf("FEDERATION_SERVER")>=0&&t.indexOf(ACCT)>=0;});});})
.then(function(){return step("c2",350,function(){return fetch(${JSON.stringify(federation)}).then(function(r){return r.json().then(function(j){return r.ok&&j.account_id===ACCT;});});});})
.then(function(){return step("c3",350,function(){return fetch(${JSON.stringify(`${HORIZON}/accounts/`)}+ACCT).then(function(r){return r.ok;});});});`;
  return page(`${address} · AgentPey Names`, `Pay ${address} from any Stellar wallet. Verified by ${NAMES_DOMAIN}.`, body, script);
}

/** The page for a name nobody has here yet, served with 404. */
export function namesMissingPage(name: string): string {
  const body = `
<section class="hero">
  <h1 class="reveal">${escapeHtml(name)}<span class="ap-grad">*</span>${NAMES_DOMAIN}</h1>
  <p class="ap-sub reveal d1">This name is not registered yet.</p>
  <a class="btn primary reveal d2" href="/names">Look up another name</a>
</section>`;
  return page(`${name}*${NAMES_DOMAIN} · AgentPey Names`, "This name is not registered yet.", body, "");
}

/** `/names/<name>` → the name, lower-cased; anything else → undefined. */
export function namesProfileName(pathname: string): string | undefined {
  return NAME_PATH.exec(pathname.toLowerCase())?.[1];
}
