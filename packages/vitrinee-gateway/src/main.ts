import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { escrowReaders } from "@vitrinee/anchor";
import { MANIFEST_PATH, isVitrineeError, stellarAccountSchema, stellarContractIdSchema } from "@vitrinee/core";
import { z } from "zod";

import { createAdapter } from "./adapters.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { verifyStoreEscrow } from "./escrow.js";
import { seedComercioFromEnv, withPublicNames, type Comercio } from "./platform/comercios.js";
import { loadPlatformSettings, parseComercioNames, unknownBrakeSlugs, type PlatformSettings } from "./platform/config.js";
import { storeCatalogueReader } from "./platform/onboarding.js";
import { createPlatformApp } from "./platform/platform-app.js";
import { PostgresCheckoutSessions, PostgresComercioStore, PostgresEvidenceStore, PostgresOrderPersistence, createVitrineePool, migrate } from "./platform/postgres.js";
import { createSecretBox, deriveKey } from "./platform/secret-box.js";
import { testnet } from "./platform/stellar-network.js";
import { StorefrontPool } from "./platform/storefronts.js";
import { WalletSessions } from "./platform/wallet-session.js";

/**
 * The repo root: the nearest ancestor holding pnpm-workspace.yaml. `pnpm
 * gateway` runs with the cwd set to the *package*, so resolving against
 * process.cwd() alone would miss the .env.vitrinee.local and the deployments file
 * that both live at the root.
 */
function repoRoot(from = process.cwd()): string {
  let dir = from;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(resolve(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return from;
}

const root = repoRoot();

// Secrets live in .env.vitrinee.local, gitignored. Any real environment (Render) sets
// variables directly and has no file.
const envFile = resolve(root, ".env.vitrinee.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);

// The registry id is public and committed in deployments/vitrinee-testnet.json; the
// env var only overrides it.
if (process.env["RECEIPT_REGISTRY_ID"] === undefined || process.env["RECEIPT_REGISTRY_ID"] === "") {
  const deployments = resolve(root, "deployments/vitrinee-testnet.json");
  if (existsSync(deployments)) {
    const id = (JSON.parse(readFileSync(deployments, "utf8")) as { receiptRegistry?: { contractId?: string } | null }).receiptRegistry?.contractId;
    if (id !== undefined) process.env["RECEIPT_REGISTRY_ID"] = id;
  }
}

// AgentResolve (T127) is AgentPey's contract, so its id lives in AgentPey's
// deployments file; the env var only overrides it, as with the registry above.
const agentResolveDeploymentSchema = z.object({ agentResolve: z.object({ contractId: stellarContractIdSchema, arbiter: stellarAccountSchema.optional() }).nullish() });

/**
 * AgentResolve's arbiter, from AgentPey's deployments file: the one arbiter a store's escrow may name (T160). Empty
 * when the file is missing or does not name it, and then a store with an escrow does not open.
 */
function escrowArbiters(): string[] {
  const deployments = resolve(root, "deployments/testnet.json");
  if (!existsSync(deployments)) return [];
  const parsed = agentResolveDeploymentSchema.safeParse(JSON.parse(readFileSync(deployments, "utf8")));
  const arbiter = parsed.success ? parsed.data.agentResolve?.arbiter : undefined;
  return arbiter === undefined ? [] : [arbiter];
}

// A bad id must not keep a storefront from starting for a display-only
// feature: anything that is not a contract id is dropped, and the orders
// simply say nothing about disputes.
if (process.env["AGENT_RESOLVE_CONTRACT_ID"] === undefined || process.env["AGENT_RESOLVE_CONTRACT_ID"] === "") {
  const deployments = resolve(root, "deployments/testnet.json");
  if (existsSync(deployments)) {
    const parsed = agentResolveDeploymentSchema.safeParse(JSON.parse(readFileSync(deployments, "utf8")));
    if (parsed.success && parsed.data.agentResolve?.contractId !== undefined) process.env["AGENT_RESOLVE_CONTRACT_ID"] = parsed.data.agentResolve.contractId;
  }
} else if (!stellarContractIdSchema.safeParse(process.env["AGENT_RESOLVE_CONTRACT_ID"].trim()).success) {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), message: "AGENT_RESOLVE_CONTRACT_ID is not a contract id; orders will not show disputes" })}\n`);
  delete process.env["AGENT_RESOLVE_CONTRACT_ID"];
}

function useLocalFiles(): void {
  process.env["ORDERS_FILE"] ??= resolve(root, ".vitrinee/orders.json");
  process.env["MOCK_ORDERS_FILE"] ??= resolve(root, ".vitrinee/mock-store.json");
}

function log(message: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), message, ...fields })}\n`);
}

/** The single-store gateway, exactly as before T103: one merchant, from the environment. */
async function runSingleStore(): Promise<void> {
  useLocalFiles();
  // With ESCROW_CONTRACT_ID, the store opens only once its escrow checks out on chain (T160).
  const config = await verifyStoreEscrow(loadConfig(), { arbiters: escrowArbiters() });
  const adapter = createAdapter(config, log);
  const app = createApp({ config, adapter, log });
  const resumed = app.anchors.resume();
  app.orderEvents.resume();
  app.listen(config.port, () => {
    log("vitrinee gateway listening", {
      mode: "single-store",
      port: config.port,
      adapter: adapter.name,
      merchant: config.merchant.stellarAccount,
      escrow: config.escrow?.contract ?? null,
      signing: config.signing.account,
      receiptRegistry: config.receiptRegistryId,
      facilitator: config.facilitator.url,
      facilitatorKey: config.facilitator.apiKey === undefined ? "missing" : "set",
      anchorsResumed: resumed,
      manifest: MANIFEST_PATH,
    });
  });
}

/**
 * The multi-merchant platform (T103): comercios and orders in Vitrinee's own
 * schema (C-143), secrets sealed with the master key (VT-27), one store per
 * subdomain (C-142). The store the single-store gateway ran is registered as
 * the first comercio from the same variables, once. The portal host serves the
 * owners' portal (T105): wallet sign-in, registration with its four checks, and
 * the panel of orders.
 */
async function runPlatform(settings: PlatformSettings): Promise<void> {
  const pool = createVitrineePool(settings.databaseUrl);
  await migrate(pool);
  // The public names (T209) wrap the store once, so the directory, the portal and every storefront read the same name.
  const comercios = withPublicNames(new PostgresComercioStore(pool), parseComercioNames(process.env["COMERCIO_NAMES"]));
  const box = createSecretBox(settings.masterKey);
  const seeded = await seedComercioFromEnv(process.env, comercios, box, new Date());
  if (seeded !== undefined) log(seeded.created ? "seed comercio registered" : "seed comercio already registered", { slug: seeded.comercio.slug });

  const ordersFor = (comercio: Comercio) => new PostgresOrderPersistence(pool, comercio.id);
  const storefronts = new StorefrontPool({
    comercios,
    box,
    env: process.env,
    ordersFor,
    sessionsFor: (comercio) => new PostgresCheckoutSessions(pool, comercio.id),
    evidenceFor: (comercio) => new PostgresEvidenceStore(pool, comercio.id),
    escrowArbiters: escrowArbiters(),
    log,
  });
  const app = createPlatformApp({
    platformHost: settings.platformHost,
    storeHostSuffix: settings.storeHostSuffix,
    pool: storefronts,
    comercios,
    rootComercio: settings.rootComercio,
    portal: {
      sessions: new WalletSessions({ sessionKey: deriveKey(settings.masterKey, "portal-session") }),
      ordersFor,
      // The dispute notice reads each held order's escrow on chain (T163).
      escrows: escrowReaders({ rpcUrl: process.env["STELLAR_RPC_URL"] ?? "https://soroban-testnet.stellar.org", networkPassphrase: "Test SDF Network ; September 2015" }),
      onboarding: {
        box,
        stellar: testnet({ ...(process.env["STELLAR_HORIZON_URL"] ? { horizonUrl: process.env["STELLAR_HORIZON_URL"] } : {}) }),
        readCatalogue: storeCatalogueReader(),
      },
    },
    log,
  });
  const listed = await comercios.list();
  const unbraked = unknownBrakeSlugs(process.env, listed.map((c) => c.slug));
  if (unbraked.length > 0) log("a brake variable names a store that does not exist; check the slug", { slugs: unbraked });
  app.listen(settings.port, () => {
    log("vitrinee platform listening", {
      mode: "platform",
      port: settings.port,
      platformHost: settings.platformHost,
      storeHostSuffix: settings.storeHostSuffix ?? null,
      rootComercio: settings.rootComercio ?? null,
      escrows: Object.fromEntries(settings.escrows),
      comercios: listed.map((c) => c.slug),
      manifest: MANIFEST_PATH,
    });
  });
}

function fail(error: unknown): never {
  if (isVitrineeError(error)) {
    process.stderr.write(`${error.code}: ${error.message}\n`);
  } else {
    process.stderr.write(`startup failed: ${String(error)}\n`);
  }
  process.exit(1);
}

try {
  const settings = loadPlatformSettings(process.env);
  if (settings === undefined) runSingleStore().catch(fail);
  else runPlatform(settings).catch(fail);
} catch (error) {
  fail(error);
}
