/**
 * The second bundled file (`dist/wallet-kit-walletconnect.js`, about 2 MB): Stellar Wallets Kit's WalletConnect module,
 * which brings Reown AppKit. Apart from `wallet-kit.js` so a page that does not offer WalletConnect never downloads
 * it: `browser.ts` adds it to the page only when the page asks for WalletConnect and the bundle has a project id.
 */
import { WalletConnectModule, WalletConnectTargetChain } from "@creit.tech/stellar-wallets-kit/modules/wallet-connect";

Object.assign(globalThis, { AgentpeyWalletConnect: { WalletConnectModule, TESTNET: WalletConnectTargetChain.TESTNET } });
