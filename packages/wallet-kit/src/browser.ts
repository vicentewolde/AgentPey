/**
 * The bundled entry (`dist/wallet-kit.js`): Stellar Wallets Kit with the offered wallets only, on testnet, exposed as
 * `window.AgentpeyWallet` for the signing screens, which are plain HTML.
 */
import { FreighterModule } from "@creit.tech/stellar-wallets-kit/modules/freighter";
import { LobstrModule } from "@creit.tech/stellar-wallets-kit/modules/lobstr";
import { xBullModule } from "@creit.tech/stellar-wallets-kit/modules/xbull";
import { StellarWalletsKit } from "@creit.tech/stellar-wallets-kit/sdk";
import { Networks } from "@creit.tech/stellar-wallets-kit/types";

import { WalletError } from "./errors.js";
import { describe } from "./messages.js";
import { createWallet, type KitLike } from "./wallet.js";
import { OFFERED_WALLETS, parseNeeds, walletsFor, type OfferedWalletId } from "./wallets.js";

/** The Reown project id, written in by `bundle.mjs` from `WALLETCONNECT_PROJECT_ID` at build time; "" without it. */
declare const __WALLETCONNECT_PROJECT_ID__: string;

/**
 * LOBSTR's extension answers "are you there?" by message, in up to 2 s, and the kit's picker gives every wallet 1 s:
 * a slow answer showed LOBSTR as not installed. The question is asked once, as the page loads, and the picker reads
 * the answer.
 */
class PatientLobstrModule extends LobstrModule {
  private presence: Promise<boolean> | undefined;
  override isAvailable(): Promise<boolean> {
    this.presence ??= super
      .isAvailable()
      .then((present) => {
        if (!present) this.presence = undefined; // asked again next time: the extension may load later
        return present;
      })
      .catch(() => {
        this.presence = undefined; // a failed question is not an answer: ask again next time
        return false;
      });
    return this.presence;
  }
}

const freighter = new FreighterModule();
const xbull = new xBullModule();
const lobstr = new PatientLobstrModule();

/** What this screen signs, from its script tag; the picker offers only the wallets that can sign all of it. */
const needs = parseNeeds(document.currentScript?.getAttribute("data-needs"));
/** Whether this screen offers WalletConnect (`data-walletconnect`): its Content-Security-Policy must let it reach the relay. */
const asksWalletConnect = document.currentScript?.hasAttribute("data-walletconnect") === true;

/**
 * The wallets' icons, from the same site and folder as this script (`/wallet-icons/`, or `/portal/wallet-icons/` on
 * the portal), instead of the kit's CDN: the picker loads nothing from another site.
 */
const scriptUrl = document.currentScript instanceof HTMLScriptElement && document.currentScript.src !== "" ? document.currentScript.src : location.href;
for (const [id, module] of [["freighter", freighter], ["xbull", xbull], ["lobstr", lobstr]] as const) {
  module.productIcon = new URL(`wallet-icons/${id}.png`, scriptUrl).href;
}
const modules: Partial<Record<OfferedWalletId, unknown>> = { freighter, xbull, lobstr };
const wantsWalletConnect = asksWalletConnect && __WALLETCONNECT_PROJECT_ID__ !== "" && walletsFor(needs).includes("wallet_connect");
if (walletsFor(needs).includes("lobstr")) void lobstr.isAvailable();

/** WalletConnect's square mark, drawn here (the picker loads no image from another site). */
const WALLETCONNECT_ICON =
  "data:image/svg+xml," +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#3B99FC"/><path d="M19.6 24.8c6.8-6.7 18-6.7 24.8 0l.8.8a.9.9 0 0 1 0 1.2l-2.8 2.7a.4.4 0 0 1-.6 0l-1.1-1.1c-4.8-4.7-12.5-4.7-17.3 0l-1.2 1.2a.4.4 0 0 1-.6 0l-2.8-2.7a.9.9 0 0 1 0-1.2zm30.6 5.7 2.5 2.4a.9.9 0 0 1 0 1.2L41.5 45a.9.9 0 0 1-1.2 0l-7.9-7.8a.2.2 0 0 0-.3 0L24.2 45a.9.9 0 0 1-1.2 0L11.8 34.1a.9.9 0 0 1 0-1.2l2.5-2.4a.9.9 0 0 1 1.2 0l7.9 7.8a.2.2 0 0 0 .3 0l7.9-7.8a.9.9 0 0 1 1.2 0l7.9 7.8a.2.2 0 0 0 .3 0l7.9-7.8a.9.9 0 0 1 1.2 0z" fill="#fff"/></svg>');

/** Freighter mobile and LOBSTR in WalletConnect's explorer (the ids Stellar Wallets Kit features). */
const FREIGHTER_WC_ID = "997a355c8f682468706a76cff1b004a7115f505fb962dac54b6e9b442dd1c380";
const LOBSTR_WC_ID = "76a3d548a08cf402f5c7d021f24fd2881d767084b387a5325df88bc3d4b6f21b";

/**
 * A phone or tablet. There, a browser extension is almost never present (except inside a wallet's own browser, like
 * Freighter mobile's), so an extension is offered only if it answers, and the wallet apps are reached by WalletConnect.
 */
const onPhone = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** Adds the WalletConnect file (same folder as this script) to the page, and builds its module; `undefined` if it cannot. */
async function loadWalletConnect(): Promise<unknown> {
  const src = new URL("wallet-kit-walletconnect.js", scriptUrl).href;
  const loaded = await new Promise<boolean>((resolve) => {
    const tag = document.createElement("script");
    tag.src = src;
    tag.async = true;
    tag.onload = () => resolve(true);
    tag.onerror = () => resolve(false);
    setTimeout(() => resolve(false), 15000);
    document.head.appendChild(tag);
  });
  const found = (globalThis as { AgentpeyWalletConnect?: { WalletConnectModule: new (params: unknown) => { productIcon: string; productName: string }; TESTNET: string } }).AgentpeyWalletConnect;
  if (!loaded || found === undefined) return undefined;
  try {
    const module = new found.WalletConnectModule({
      projectId: __WALLETCONNECT_PROJECT_ID__,
      metadata: { name: "AgentPey", description: "AgentPey", url: location.origin, icons: [new URL("/favicon.svg", location.origin).href] },
      allowedChains: [found.TESTNET],
      // No email or social sign-in, no swaps or on-ramp, no analytics: only "connect a wallet".
      appKitOptions: {
        features: { email: false, socials: false, swaps: false, onramp: false, analytics: false },
        // Only Stellar wallets: WalletConnect's explorer lists EVM wallets first (MetaMask, Trust…), and Freighter was
        // not even on the first screen. These two are the only ones shown, Freighter first, with no "All wallets".
        featuredWalletIds: [FREIGHTER_WC_ID, LOBSTR_WC_ID],
        includeWalletIds: [FREIGHTER_WC_ID, LOBSTR_WC_ID],
        allWallets: "HIDE",
        enableWalletGuide: false,
      },
    });
    module.productIcon = WALLETCONNECT_ICON;
    if (onPhone) module.productName = "Freighter or LOBSTR (app)";
    return module;
  } catch {
    return undefined;
  }
}

const within = (ms: number, check: () => Promise<boolean>): Promise<boolean> =>
  Promise.race([check().catch(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);

/**
 * The kit starts once, with the wallets this page offers. With WalletConnect it waits for its file first; every call
 * below waits for the start, so a page can call `connect()` as soon as it likes.
 */
const ready: Promise<readonly OfferedWalletId[]> = (async () => {
  if (wantsWalletConnect) {
    const walletConnect = await loadWalletConnect();
    if (walletConnect !== undefined) modules.wallet_connect = walletConnect;
  }
  let here = walletsFor(needs).filter((id) => modules[id] !== undefined);
  if (onPhone) {
    // On a phone, "Freighter (Install)" sent people to download the desktop extension. Keep an extension only when it
    // is really there (a wallet's in-app browser); xBull's web wallet needs its extension here too.
    const present = await Promise.all(
      here.map(async (id) => {
        if (id === "wallet_connect") return true;
        if (id === "xbull") return "xBullSDK" in globalThis;
        const module = modules[id] as { isAvailable(): Promise<boolean> };
        return within(1500, () => module.isAvailable());
      }),
    );
    here = here.filter((_, i) => present[i]);
  }
  StellarWalletsKit.init({
    modules: here.map((id) => modules[id]) as Parameters<typeof StellarWalletsKit.init>[0]["modules"],
    network: Networks.TESTNET,
    authModal: { showInstallLabel: !onPhone, hideUnsupportedWallets: onPhone },
  });
  return here;
})();

const kit: KitLike = {
  authModal: async () => {
    const here = await ready;
    // On a phone with no extension, WalletConnect is the only way in: open it directly (its list shows Freighter and
    // LOBSTR, which open the app), instead of a picker with a single row.
    if (onPhone && here.length === 1 && here[0] === "wallet_connect") {
      StellarWalletsKit.setWallet("wallet_connect");
      return StellarWalletsKit.fetchAddress();
    }
    return StellarWalletsKit.authModal();
  },
  get selectedModule() {
    return StellarWalletsKit.selectedModule;
  },
  signMessage: async (message, opts) => (await ready, StellarWalletsKit.signMessage(message, opts)),
  signTransaction: async (xdr, opts) => (await ready, StellarWalletsKit.signTransaction(xdr, opts)),
  disconnect: async () => (await ready, StellarWalletsKit.disconnect()),
};
const wallet = createWallet(kit);
const offeredHere = walletsFor(needs).filter((id) => id !== "wallet_connect" || wantsWalletConnect);


/**
 * Which wallets' extensions this page can see right now, with more patience than the picker (3 s each). For the lab:
 * an extension that does not inject itself into the page (some skip `http://localhost`) shows here as `false`.
 * xBull is reported as its extension's presence (`window.xBullSDK`); without it, xBull opens its web wallet instead.
 */
async function detect(): Promise<Record<string, boolean>> {
  const [freighterSeen, lobstrSeen] = await Promise.all([within(3000, () => freighter.isAvailable()), within(3000, () => lobstr.isAvailable())]);
  const started = await ready;
  return { freighter: freighterSeen, xbullExtension: "xBullSDK" in globalThis, lobstr: lobstrSeen, walletConnect: started.includes("wallet_connect") };
}

Object.assign(globalThis, { AgentpeyWallet: { ...wallet, ready, offered: OFFERED_WALLETS.filter((w) => offeredHere.includes(w.id)), needs, WalletError, describe, detect } });
