// Bundles src/browser.ts into dist/wallet-kit.js: one self-hosted file per app, no CDN at page load (T143).
import { build } from "esbuild";

// The Reown (WalletConnect) project id is public: it goes into the bundle at build time, from Render's environment,
// never from git. Without it the bundle has no WalletConnect, and pages that ask for it offer the extensions only.
const projectId = process.env.WALLETCONNECT_PROJECT_ID ?? "";
if (projectId !== "" && !/^[0-9a-f]{32}$/.test(projectId)) throw new Error("WALLETCONNECT_PROJECT_ID is not a 32-character Reown project id");

const result = await build({
  entryPoints: ["src/browser.ts"],
  define: { __WALLETCONNECT_PROJECT_ID__: JSON.stringify(projectId) },
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  minify: true,
  outfile: "dist/wallet-kit.js",
  legalComments: "eof",
  metafile: true,
  logLevel: "warning",
});
const walletConnect = await build({
  entryPoints: ["src/walletconnect.ts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  minify: true,
  outfile: "dist/wallet-kit-walletconnect.js",
  legalComments: "eof",
  metafile: true,
  logLevel: "warning",
});
const kb = (r) => (Object.values(r.metafile.outputs).reduce((sum, output) => sum + output.bytes, 0) / 1024).toFixed(0);
console.log(`dist/wallet-kit.js ${kb(result)} KB, dist/wallet-kit-walletconnect.js ${kb(walletConnect)} KB, WalletConnect ${projectId === "" ? "off (no WALLETCONNECT_PROJECT_ID)" : "on"}`);
