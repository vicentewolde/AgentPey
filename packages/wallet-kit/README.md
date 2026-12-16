# @agentpey/wallet-kit

The one wallet layer AgentPey's signing screens use (T143, `R-23`): Stellar Wallets Kit behind three calls,
`connect()`, `signMessage()` (SEP-53, the signature always handed back as base64 of its 64 bytes) and
`signTransaction()`, on Stellar testnet and for the connected account. Private to the monorepo.

Each screen loads it from its own origin, never from a CDN, and says on the script tag what it signs:

```html
<script src="/wallet-kit.js" data-needs="message transaction"></script>
```

The picker offers only the wallets that can sign all of it. A screen that declares nothing gets the strictest
list (message and transaction). Today: Freighter and xBull everywhere; LOBSTR and Hana only where nothing but a
message is signed (LOBSTR signs testnet transactions for mainnet; Hana is not tested yet).

## WalletConnect (phone wallets)

Freighter mobile, LOBSTR and other WalletConnect wallets sign from a phone. A page offers them with one more attribute:

```html
<script src="/wallet-kit.js" data-needs="message transaction" data-walletconnect></script>
```

`wallet-kit.js` then adds `/wallet-kit-walletconnect.js` (about 2 MB, Reown AppKit) to that page only, and the picker
shows "WalletConnect": a QR code on a computer, a list of apps on a phone. Every request names `stellar:testnet`.
Pages without the attribute never load it. `AgentpeyWallet.ready` resolves with the wallets offered once the kit
has started; `detect()` reports `walletConnect`.

It needs two things:

1. **A Reown project id** (public, free): cloud.reown.com → new AppKit project → add the site's domain
   (`https://agentpey.com`) → copy the Project ID. Set it as `WALLETCONNECT_PROJECT_ID` in Render (web service,
   Environment) and redeploy: it is written into the bundle at build time. Never in git. Without it, no page offers
   WalletConnect. Locally:

   ```bash
   WALLETCONNECT_PROJECT_ID=<id> pnpm --filter @agentpey/wallet-kit run bundle
   ```

2. **A Content-Security-Policy that lets the page reach WalletConnect**, on the pages that ask for it:

   ```
   connect-src 'self' https://*.walletconnect.org wss://*.walletconnect.org https://*.walletconnect.com wss://*.walletconnect.com https://*.reown.com wss://*.reown.com https://api.web3modal.org;
   img-src 'self' data: blob: https://*.walletconnect.com https://*.reown.com https://api.web3modal.org;
   font-src 'self' https://fonts.reown.com;
   frame-src https://verify.walletconnect.org https://verify.walletconnect.com
   ```

Not yet checked on a real phone: whether Freighter mobile's `stellar_signMessage` answer verifies as SEP-53 on the
server.

## Build the bundle

`pnpm build` builds it, as Render does at deploy. To build only this:

```bash
pnpm --filter @agentpey/wallet-kit run bundle
```

It writes `dist/wallet-kit.js` (about 190 KB). Without it, `/wallet-kit.js` answers 503, the screens say the
wallet connection did not load, and the MCP sign-in page is not shown.

## Test

```bash
pnpm --filter @agentpey/wallet-kit test
```

## Check a wallet

On a local server (`pnpm run web`), `http://localhost:8787/wallet-lab.html` signs a SEP-53 message and a test
transaction with the wallet you pick, and shows whether the server verifies each. The test transaction has
sequence 0, so no network accepts it. The lab is a 404 on agentpey.com.
