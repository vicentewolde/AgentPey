/**
 * One store per comercio, built on demand and kept warm (T103, C-142).
 *
 * Each comercio gets a store made by the same `createApp` the single-store
 * gateway always used, from that comercio's own config: its payout account,
 * its signing key, its store credentials, its orders. That is the point of
 * this design: the checkout, the x402 middleware, the receipt and the anchor
 * are not rewritten for many merchants. Each store still has one fixed
 * `payTo`, which is what the x402 middleware expects.
 *
 * A store is rebuilt when its comercio's row changes (`updatedAt`), and a
 * comercio that is disabled or gone answers as unknown. Lookups are cached for
 * a few seconds, so a busy store does not cost a query per request.
 */
import type { StoreAdapter } from "@vitrinee/adapters";

import { createAdapter } from "../adapters.js";
import { createApp, type AppDeps, type VitrineeApp } from "../app.js";
import type { GatewayConfig } from "../config.js";
import { verifyStoreEscrow } from "../escrow.js";
import type { EvidenceStore } from "../evidence-store.js";
import { OrderStore, type OrderPersistence } from "../orders.js";
import type { CheckoutSessionPersistence } from "../ucp/sessions.js";
import { openComercioSecrets, type Comercio, type ComercioStore } from "./comercios.js";
import { comercioConfig } from "./config.js";
import type { SecretBox } from "./secret-box.js";

type Log = (message: string, fields?: Record<string, unknown>) => void;

export interface StorefrontPoolOptions {
  comercios: ComercioStore;
  box: SecretBox;
  /** The platform's environment: facilitator, registry, network, FX. No merchant values. */
  env: NodeJS.ProcessEnv;
  ordersFor: (comercio: Comercio) => OrderPersistence;
  /** Where each store keeps its UCP checkout sessions (T122). Memory when absent. */
  sessionsFor?: (comercio: Comercio) => CheckoutSessionPersistence;
  /** Where each store keeps its disputes' files (T184). Memory when absent. */
  evidenceFor?: (comercio: Comercio) => EvidenceStore;
  /** Tests inject a fake facilitator, registry and Horizon per store. */
  appDeps?: (comercio: Comercio, config: GatewayConfig) => Partial<Omit<AppDeps, "config" | "adapter" | "orders">>;
  createAdapter?: (config: GatewayConfig) => StoreAdapter;
  /** Checks a store's escrow on chain before it opens (T160). Tests inject a fake. */
  verifyEscrow?: (config: GatewayConfig) => Promise<GatewayConfig>;
  /** The arbiters a store's escrow may name, for the default check: AgentResolve's (T160). */
  escrowArbiters?: readonly string[];
  lookupTtlMs?: number;
  now?: () => number;
  log?: Log;
}

/** The most slug lookups remembered at once. */
const MAX_LOOKUPS = 1_000;

interface Built {
  comercioId: string;
  updatedAt: string;
  app: VitrineeApp;
}

export class StorefrontPool {
  private readonly built = new Map<string, Promise<Built>>();
  /** Rebuilds under way, by slug, so concurrent requests share one. */
  private readonly rebuilds = new Map<string, Promise<Built>>();
  private readonly lookups = new Map<string, { at: number; comercio: Comercio | undefined }>();
  private readonly ttl: number;
  private readonly clock: () => number;
  private readonly log: Log;

  constructor(private readonly options: StorefrontPoolOptions) {
    this.ttl = options.lookupTtlMs ?? 5_000;
    this.clock = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
  }

  /** The store for `slug`, or `undefined` for a slug that names no active comercio. */
  async get(slug: string): Promise<VitrineeApp | undefined> {
    const comercio = await this.lookup(slug);
    if (comercio === undefined || comercio.status !== "active") {
      // A store taken off the air stops its timers too: only its routing used to stop (REVISION-29DIC VIT-20).
      const gone = this.built.get(slug);
      if (gone !== undefined) {
        this.built.delete(slug);
        const app = await gone.catch(() => undefined);
        if (app !== undefined) await this.retire(app.app);
      }
      return undefined;
    }
    const cached = this.built.get(slug);
    if (cached !== undefined) {
      const current = await cached.catch(() => undefined);
      if (current !== undefined && current.comercioId === comercio.id && current.updatedAt === comercio.updatedAt) return current.app;
      // Two requests that see the same stale store share one rebuild: otherwise each builds its own app, with its own
      // order store and timers, and the first one is left running for good (REVISION-29DIC VIT-20).
      const rebuilding = this.rebuilds.get(slug);
      if (rebuilding !== undefined) return (await rebuilding).app;
      const replacement = (async (): Promise<Built> => {
        // The store changed: its old app stops delivering webhooks, and the one in flight finishes before the new
        // app loads the orders, so it never writes over them nor sends the same delivery twice (T147).
        if (current !== undefined) await this.retire(current.app);
        const building = this.build(comercio);
        this.built.set(slug, building);
        // A failed build is not cached: the next request tries again.
        building.catch(() => {
          if (this.built.get(slug) === building) this.built.delete(slug);
        });
        return building;
      })();
      this.rebuilds.set(slug, replacement);
      try {
        return (await replacement).app;
      } finally {
        if (this.rebuilds.get(slug) === replacement) this.rebuilds.delete(slug);
      }
    }
    const building = this.build(comercio);
    this.built.set(slug, building);
    // A failed build is not cached: the next request tries again.
    building.catch(() => {
      if (this.built.get(slug) === building) this.built.delete(slug);
    });
    return (await building).app;
  }

  /** Stops what a store runs by itself, and waits for the delivery in flight. */
  private async retire(app: VitrineeApp): Promise<void> {
    app.orderEvents.stop();
    app.anchors.stop();
    await app.orderEvents.idle();
  }

  private async lookup(slug: string): Promise<Comercio | undefined> {
    const hit = this.lookups.get(slug);
    if (hit !== undefined && this.clock() - hit.at < this.ttl) return hit.comercio;
    const comercio = await this.options.comercios.getBySlug(slug);
    // Bounded (REVISION-29DIC VIT-05): the wildcard DNS lets anyone ask for any slug, so the oldest answers make room.
    this.lookups.delete(slug);
    if (this.lookups.size >= MAX_LOOKUPS) this.lookups.delete(this.lookups.keys().next().value as string);
    this.lookups.set(slug, { at: this.clock(), comercio });
    return comercio;
  }

  private async build(comercio: Comercio): Promise<Built> {
    const secrets = openComercioSecrets(comercio, this.options.box);
    // A store with an escrow opens only once its contract checks out on chain (T160); a failure is not cached.
    const verify = this.options.verifyEscrow ?? ((c: GatewayConfig) => verifyStoreEscrow(c, { arbiters: this.options.escrowArbiters ?? [] }));
    const config = await verify(comercioConfig(this.options.env, comercio, secrets));
    const adapter = this.options.createAdapter?.(config) ?? createAdapter(config, this.log);
    const orders = await OrderStore.open(this.options.ordersFor(comercio));
    const app = createApp({
      config,
      adapter,
      orders,
      ...(this.options.sessionsFor === undefined ? {} : { sessions: this.options.sessionsFor(comercio) }),
      ...(this.options.evidenceFor === undefined ? {} : { evidence: this.options.evidenceFor(comercio) }),
      log: (message, fields) => this.log(message, { comercio: comercio.slug, ...fields }),
      ...this.options.appDeps?.(comercio, config),
    });
    const resumed = app.anchors.resume();
    const webhooksResumed = app.orderEvents.resume();
    this.log("store ready", { comercio: comercio.slug, payTo: comercio.payTo, escrow: config.escrow?.contract ?? null, signing: comercio.signingAccount, orders: orders.list().length, anchorsResumed: resumed, webhooksResumed });
    return { comercioId: comercio.id, updatedAt: comercio.updatedAt, app };
  }
}
