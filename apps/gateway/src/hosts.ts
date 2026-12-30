import { GatewayError } from "./errors.js";
/**
 * Which internal app answers for which public hostname, and exactly which of
 * this container's environment variables that app is allowed to see (T86).
 *
 * **Why this exists.** Render bills per service, and each of the three
 * services (`agentpey-web`, `agentpey-realops`, `agentpey-signaldesk`) cost
 * their own Starter plan to stay warm — three payments for one pilot. This
 * package folds them into one Render service, reachable at three subdomains
 * of `agentpey.com`, without folding them into one *process*: `server.ts`
 * spawns each app as its own child, and this module is the map from a
 * request's `Host` header to which child answers it and what that child may
 * read from `process.env`.
 *
 * **Why a fixed map, not a prefix rule.** `host.startsWith("realops.")` would
 * let `realops.attacker.example` — a domain an attacker registered and named
 * to *start with* the right word — match the same target as the real one.
 * This project already found and fixed that exact mistake once, for the same
 * reason, in the credits-account schema (`apps/signaldesk/src/catalog.ts`,
 * `accountSchema`, T85): a prefix or substring check on an attacker-chosen
 * label is a check the attacker can pass by naming their own thing correctly.
 * A hostname this map does not know gets a 404, not a guess.
 *
 * **Why `envKeys` is a fixed list per app, not "give it everything".** The
 * whole reason `SignalDesk` is credible as a merchant that could not reach
 * into AgentPey's authorisation even if it wanted to (`C-88`) is that it
 * holds none of AgentPey's keys — "own keys, own process, own tables". Under
 * one Render service there is only one place secrets are configured, so
 * without this list every child's `process.env` would contain every secret
 * for all three apps, and that property would be gone in practice even
 * though no code imports across the boundary. `envKeys` is what keeps it
 * true: `AGENT_SECRET_KEY` and `MASTER_MNEMONIC` are never copied into
 * SignalDesk's environment, and `SIGNALDESK_SECRET_KEY` is never copied into
 * the other two's — see `env-filter.ts`, which does the actual copying.
 */

export type AppName = "web" | "realops" | "signaldesk" | "vitrinee" | "mcp" | "comercios";

export interface AppTarget {
  readonly name: AppName;
  /** The port this app's own process listens on. Never reachable from outside the container — only the gateway's own port is. */
  readonly port: number;
  /** This app's entry file, relative to the repo root — what `spawnApp` runs with `tsx`. */
  readonly entry: string;
  /**
   * Exactly the environment variable names this app may read. Mirrors the
   * per-service `envVars` block `render.yaml` had for this app before T86
   * merged three Render services into one — nothing added, nothing shared
   * that was not already shared (`DATABASE_URL` is the one name that
   * legitimately appears more than once: the pilot's one Postgres, read by
   * all three, same as when they were three separate services).
   */
  readonly envKeys: readonly string[];
  /**
   * Variables this app reads under a generic name, stored in the container
   * under a prefixed one: `{ childName: containerName }` (T102, `C-136`).
   *
   * Vitrinee was written as its own service and reads `PORT`, `ADAPTER`,
   * `PUBLIC_BASE_URL`, `MERCHANT_SIGNING_SECRET`… One Render service has one
   * value per name, and `PUBLIC_BASE_URL` is already a name `apps/web` may
   * read. So in the container its variables carry a `VITRINEE_` prefix, and
   * only this app's child receives them, renamed back. No other app lists a
   * `VITRINEE_` secret, which is what keeps the receipt-signing key out of
   * their reach.
   */
  readonly envAliases?: Readonly<Record<string, string>>;
  /**
   * Container variables that must be present for this app to be started at
   * all. Missing one, the gateway does not spawn it and its host answers
   * `503`: an app started without its secrets would exit at once, and a
   * critical exit takes the whole service down (`server.ts`).
   */
  readonly requiredEnv?: readonly string[];
  /**
   * Whether this app exiting brings the whole gateway down (the T86 policy).
   * `false` only for a merchant the pilot can run without: a store that
   * crashed must not take AgentPey, RealOps and SignalDesk with it.
   */
  readonly critical: boolean;
}

export const WEB_TARGET: AppTarget = {
  name: "web",
  port: 4101,
  entry: "apps/web/src/server.ts",
  envKeys: [
    "ISSUER_SECRET_KEY",
    "AGENT_SECRET_KEY",
    "AGENT_REGISTRY_CONTRACT_ID",
    "ADMIN_SECRET_KEY",
    "DATABASE_URL",
    "MASTER_MNEMONIC",
    "BAZAAR_BASE_URL",
    "POLICY_RAIL_CONTRACT_ID",
    "POLICY_RAIL_WASM_HASH",
    "RESERVE_ADDRESS",
    // Not set today (the app infers its origin from the request's own Host
    // header, which the gateway preserves — see proxy.ts) but a legitimate
    // override, so it is allowed through if it is ever set.
    "PUBLIC_BASE_URL",
    // Public: how a Vitrinee store's host ends, for the store-host checks (`ucp-webhooks`, the stores directory).
    "VITRINEE_STORE_HOST_SUFFIX",
  ],
  critical: true,
};

export const REALOPS_TARGET: AppTarget = {
  name: "realops",
  port: 4102,
  entry: "apps/realops/src/server.ts",
  envKeys: [
    "DATABASE_URL",
    "RESEND_API_KEY",
    "REALOPS_MAIL_FROM",
    "REALOPS_PUBLIC_URL",
    "SIGNALDESK_PUBLIC_URL",
    "PILOT_VENUE_ID",
    "PILOT_ASSET_ID",
    "PILOT_PAY_TO",
    // T100: the Vitrinee store RealOps reads live and proposes grants for.
    // Public values, like the three above; no secret of Vitrinee's is here.
    "VITRINEE_BASE_URL",
    "VITRINEE_VENUE_ID",
    "VITRINEE_PAY_TO",
    // T104: the Vitrinee platform's public directory of stores, read the same
    // way AgentPey reads it. Public values, like the three above.
    "VITRINEE_DIRECTORY_URL",
    "VITRINEE_PLATFORM_HOST",
    "VITRINEE_STORE_HOST_SUFFIX",
    "REALOPS_AGENTPEY_API_KEY",
    "AGENTPEY_BASE_URL",
  ],
  critical: true,
};

export const SIGNALDESK_TARGET: AppTarget = {
  name: "signaldesk",
  port: 4103,
  entry: "apps/signaldesk/src/server.ts",
  envKeys: ["SIGNALDESK_SECRET_KEY", "SIGNALDESK_FACILITATOR_SECRET", "DATABASE_URL", "SIGNALDESK_PUBLIC_URL"],
  critical: true,
};

/**
 * Vitrinee (T102, `C-134`, `C-136`): the store gateway that turns a real
 * Jumpseller shop into an x402 merchant. It holds the key that signs receipts
 * and pays their anchors, and the facilitator's API key; neither reaches any
 * other app, and none of AgentPey's keys reach it. Every variable comes
 * through `envAliases`: it reads no container name directly, not even
 * `DATABASE_URL`, because it keeps its orders in its own file.
 */
export const VITRINEE_TARGET: AppTarget = {
  name: "vitrinee",
  port: 4104,
  entry: "packages/vitrinee-gateway/src/main.ts",
  envKeys: [],
  envAliases: {
    ADAPTER: "VITRINEE_ADAPTER",
    PUBLIC_BASE_URL: "VITRINEE_PUBLIC_BASE_URL",
    JUMPSELLER_LOGIN: "VITRINEE_JUMPSELLER_LOGIN",
    JUMPSELLER_AUTHTOKEN: "VITRINEE_JUMPSELLER_AUTHTOKEN",
    MERCHANT_NAME: "VITRINEE_MERCHANT_NAME",
    MERCHANT_STELLAR_ACCOUNT: "VITRINEE_MERCHANT_STELLAR_ACCOUNT",
    MERCHANT_SIGNING_SECRET: "VITRINEE_MERCHANT_SIGNING_SECRET",
    MERCHANT_COUNTRY: "VITRINEE_MERCHANT_COUNTRY",
    MERCHANT_CURRENCY: "VITRINEE_MERCHANT_CURRENCY",
    FX_RATE_CLP_USD: "VITRINEE_FX_RATE_CLP_USD",
    SHIPPING_COUNTRIES: "VITRINEE_SHIPPING_COUNTRIES",
    FACILITATOR_URL: "VITRINEE_FACILITATOR_URL",
    FACILITATOR_API_KEY: "VITRINEE_FACILITATOR_API_KEY",
    RECEIPT_REGISTRY_ID: "VITRINEE_RECEIPT_REGISTRY_ID",
    ORDERS_FILE: "VITRINEE_ORDERS_FILE",
    // The operator's bearer token for `GET /orders` and `POST /orders/:id/fulfil` (REVISION-29DIC VIT-02); 24+ characters.
    ORDERS_ADMIN_TOKEN: "VITRINEE_ORDERS_ADMIN_TOKEN",
    // T103, the multi-merchant platform. `DATABASE_URL` here is Vitrinee's
    // own role, limited to its own schema (C-143): the child reads it under
    // the generic name, and the container's `DATABASE_URL` (AgentPey's) is
    // never what it receives.
    DATABASE_URL: "VITRINEE_DATABASE_URL",
    MASTER_KEY: "VITRINEE_MASTER_KEY",
    PLATFORM_HOST: "VITRINEE_PLATFORM_HOST",
    // How a store's host ends (`-tienda.agentpey.com`): the first-level naming for a CDN certificate that covers one label.
    STORE_HOST_SUFFIX: "VITRINEE_STORE_HOST_SUFFIX",
    ROOT_COMERCIO: "VITRINEE_ROOT_COMERCIO",
    SEED_COMERCIO_SLUG: "VITRINEE_SEED_COMERCIO_SLUG",
    // T160 (X-25): each store's purchase-escrow by slug, the platform's switch for charging into it.
    COMERCIO_ESCROWS: "VITRINEE_COMERCIO_ESCROWS",
    // T209: the name each store shows the public, by slug (Tapline is shown as Countab).
    COMERCIO_NAMES: "VITRINEE_COMERCIO_NAMES",
    // T188/T209: each store's digital products by slug, so the download reaches the store (Countab's Tap Pass).
    COMERCIO_DIGITAL_PRODUCTS: "VITRINEE_COMERCIO_DIGITAL_PRODUCTS",
    // T172 (VT-49): who may pay each store. The accounts a store refuses and how often one account may buy, by slug.
    COMERCIO_BLOCKED_PAYERS: "VITRINEE_COMERCIO_BLOCKED_PAYERS",
    COMERCIO_PAYER_LIMITS: "VITRINEE_COMERCIO_PAYER_LIMITS",
    // And which platforms may open a checkout at each store: an allowlist, and AP2 required.
    COMERCIO_ALLOWED_PLATFORMS: "VITRINEE_COMERCIO_ALLOWED_PLATFORMS",
    COMERCIO_REQUIRE_AP2: "VITRINEE_COMERCIO_REQUIRE_AP2",
  },
  // `VITRINEE_ADAPTER` is here although it is not a secret: Vitrinee defaults
  // to its mock store when it is unset, and a production deploy quietly
  // selling the mock's products is worse than one that does not start. Found
  // on the first deploy (T102): the Render service does not sync render.yaml,
  // so none of its public values arrived.
  requiredEnv: [
    "VITRINEE_ADAPTER",
    "VITRINEE_MERCHANT_STELLAR_ACCOUNT",
    "VITRINEE_MERCHANT_SIGNING_SECRET",
    "VITRINEE_FACILITATOR_API_KEY",
    "VITRINEE_JUMPSELLER_LOGIN",
    "VITRINEE_JUMPSELLER_AUTHTOKEN",
  ],
  critical: false,
};

/**
 * AgentPey's MCP server (T128, `R-1`, `R-7`): what Claude and ChatGPT connect
 * to. It holds the key that owns its own `policy_rail` and the secret that
 * signs its OAuth tokens, and since T187 the phrase its per-person agent keys
 * derive from (`MCP_AGENT_MNEMONIC`, not `MASTER_MNEMONIC`); none reaches any other app, and it gets none of
 * the other apps' keys: not `AGENT_SECRET_KEY`, not `ISSUER_SECRET_KEY`, not
 * `MASTER_MNEMONIC`, not `DATABASE_URL`. Its names are its own (`MCP_`), so it
 * needs no aliases. Not critical: a chat connector that is down must not take
 * the pilot with it.
 */
export const MCP_TARGET: AppTarget = {
  name: "mcp",
  port: 4105,
  entry: "apps/mcp/src/main.ts",
  envKeys: [
    "MCP_PUBLIC_URL",
    "MCP_AGENT_SECRET_KEY",
    "MCP_POLICY_RAIL_CONTRACT_ID",
    "MCP_CREDENTIAL_JWS",
    "MCP_MANDATE_JWS",
    "MCP_ALLOWED_WALLET",
    "MCP_OAUTH_SECRET",
    // T187: the phrase each listed person's agent key derives from. Optional: without it only MCP_ALLOWED_WALLET is served.
    "MCP_AGENT_MNEMONIC",
    // Public: the AgentPass registry the credential and the Mandate are anchored in.
    "AGENT_REGISTRY_CONTRACT_ID",
    // Public: how a Vitrinee store's host ends (the registry derives each store's URL from it).
    "VITRINEE_STORE_HOST_SUFFIX",
  ],
  requiredEnv: ["MCP_PUBLIC_URL", "MCP_AGENT_SECRET_KEY", "MCP_POLICY_RAIL_CONTRACT_ID", "MCP_CREDENTIAL_JWS", "MCP_MANDATE_JWS", "MCP_ALLOWED_WALLET", "MCP_OAUTH_SECRET", "AGENT_REGISTRY_CONTRACT_ID"],
  critical: false,
};

/**
 * The AgentPey panel for Chilean stores (Start-Up Chile): store panels, the AI
 * seller, the measurement beacon and the agent channel. It serves only the
 * stores named in `COMERCIOS_PUBLIC_STORES`, and its AI seller needs its own
 * Anthropic key. Every name is `COMERCIOS_`-prefixed and aliased back, so the
 * key and the list reach this child and no other, and none of AgentPey's keys
 * reach it. Not critical: a panel that is down must not take the pilot with it.
 */
export const COMERCIOS_TARGET: AppTarget = {
  name: "comercios",
  port: 4106,
  entry: "apps/comercios/src/server.ts",
  envKeys: [],
  envAliases: {
    PUBLIC: "COMERCIOS_PUBLIC",
    PUBLIC_STORES: "COMERCIOS_PUBLIC_STORES",
    // The panel's own Postgres role, limited to the `comercios` schema
    // (apps/comercios/scripts/setup-postgres.ts). Never AgentPey's DATABASE_URL:
    // the container's is not in envKeys, and this alias takes the name.
    DATABASE_URL: "COMERCIOS_DATABASE_URL",
    ANTHROPIC_API_KEY: "COMERCIOS_ANTHROPIC_API_KEY",
    SELLER_LIMIT_PER_HOUR: "COMERCIOS_SELLER_LIMIT_PER_HOUR",
    // The public quick diagnosis: optional keys for ChatGPT, Gemini and Google's
    // AI answer through SerpApi (Claude always runs) and its daily caps, all
    // spent on AgentPey's accounts.
    OPENAI_API_KEY: "COMERCIOS_OPENAI_API_KEY",
    GEMINI_API_KEY: "COMERCIOS_GEMINI_API_KEY",
    SERPAPI_API_KEY: "COMERCIOS_SERPAPI_API_KEY",
    DIAG_PER_DAY: "COMERCIOS_DIAG_PER_DAY",
    DIAG_PER_IP_PER_DAY: "COMERCIOS_DIAG_PER_IP_PER_DAY",
  },
  // Without these the panel would start in its local mode and show every store
  // it has data for. Better that its host answers 503.
  requiredEnv: ["COMERCIOS_PUBLIC", "COMERCIOS_PUBLIC_STORES", "COMERCIOS_DATABASE_URL", "COMERCIOS_ANTHROPIC_API_KEY"],
  critical: false,
};

/** Every app this gateway runs, in the order they are started. */
export const APP_TARGETS: readonly AppTarget[] = [WEB_TARGET, REALOPS_TARGET, SIGNALDESK_TARGET, VITRINEE_TARGET, MCP_TARGET, COMERCIOS_TARGET];

/**
 * The required variables `env` is missing for `target`, by name, never by
 * value. Empty means the app can be started.
 */
export function missingEnv(target: AppTarget, env: NodeJS.ProcessEnv): readonly string[] {
  return (target.requiredEnv ?? []).filter((key) => env[key] === undefined || env[key] === "");
}

export interface HostMapConfig {
  readonly agentpeyHost: string;
  readonly realopsHost: string;
  readonly signaldeskHost: string;
  readonly vitrineeHost: string;
  readonly mcpHost: string;
  readonly comerciosHost: string;
}

export type HostMap = ReadonlyMap<string, AppTarget>;

/**
 * @throws Error if two of the configured hostnames collide (case-insensitively) —
 * a config that would make one app permanently unreachable, so it fails at startup rather than silently.
 */
export function buildHostMap(config: HostMapConfig): HostMap {
  const entries: readonly (readonly [string, AppTarget])[] = [
    [config.agentpeyHost, WEB_TARGET],
    [config.realopsHost, REALOPS_TARGET],
    [config.signaldeskHost, SIGNALDESK_TARGET],
    [config.vitrineeHost, VITRINEE_TARGET],
    [config.mcpHost, MCP_TARGET],
    [config.comerciosHost, COMERCIOS_TARGET],
  ];
  const map = new Map<string, AppTarget>();
  for (const [host, target] of entries) {
    const key = host.toLowerCase();
    if (map.has(key)) {
      throw new GatewayError("ConfigError", `two apps are configured for the same host "${key}" — one of them would never be reachable`);
    }
    map.set(key, target);
  }
  return map;
}

/** Strips a `:port` suffix and lowercases — the normalised form of what a browser's `Host` header actually carries. */
export function normaliseHost(hostHeader: string | undefined): string | undefined {
  if (hostHeader === undefined || hostHeader === "") return undefined;
  const host = hostHeader.split(":")[0];
  return host === undefined || host === "" ? undefined : host.toLowerCase();
}

/**
 * One store of the Vitrinee platform: exactly one label, shaped like a slug,
 * in front of the Vitrinee host (T103, `C-142`). The same rule Vitrinee
 * applies on its side (`packages/vitrinee-gateway/src/platform/hosts.ts`),
 * copied rather than imported: the gateway imports nothing from the apps it
 * runs.
 */
const STORE_LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STORE_LABEL_MAX = 40;

/**
 * `storeHostSuffix` (`VITRINEE_STORE_HOST_SUFFIX`, `-tienda.agentpey.com`) names the stores in the first
 * level, `<slug>-tienda.agentpey.com`, for a CDN whose free certificate covers one label only. With it set
 * the original `<slug>.<vitrineeHost>` form still resolves; the same one-slug-label, whole-suffix rule
 * applies to both.
 */
export function isStoreSubdomain(host: string, vitrineeHost: string, storeHostSuffix?: string): boolean {
  const suffixes = new Set([`.${vitrineeHost.toLowerCase()}`]);
  if (storeHostSuffix !== undefined && storeHostSuffix !== "") suffixes.add(storeHostSuffix.toLowerCase());
  for (const suffix of suffixes) {
    if (!host.endsWith(suffix)) continue;
    const label = host.slice(0, host.length - suffix.length);
    if (label.length <= STORE_LABEL_MAX && STORE_LABEL.test(label)) return true;
  }
  return false;
}

/**
 * The public store guides (`apps/comercios/src/guia.ts`) are served by the
 * comercios panel but published on the main domain, `agentpey.com/chile/...`:
 * the address search engines and AI assistants weigh most. The one rule that
 * routes by path, and as narrow as it can be: `/chile`, `/chile/<slug>`,
 * `/chile/marcas`, `/chile/marcas/<slug>`, `/chile/productos`, `/chile/productos/<slug>`, `/chile/sitemap.xml` and the IndexNow key file, whole path compared, no `..` or encoded characters
 * (so no `/chile/../api`). `/chile/buscar` and the public MCP server `/chile/mcp` are slugs too.
 * Plus the domain's `/robots.txt` and `/llms.txt`, which crawlers and AI assistants read first:
 * they point to the guides and their sitemap. Anything else on the main domain stays with the web app.
 */
const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
const GUIDE_PATH = new RegExp(`^/chile(?:/(?:${SLUG}|sitemap\\.xml|[a-f0-9]{32}\\.txt|marcas(?:/${SLUG})?|productos(?:/${SLUG})?))?/?$`);

export function isGuidePath(url: string | undefined): boolean {
  if (url === undefined) return false;
  const path = url.split(/[?#]/, 1)[0] ?? "";
  return path === "/robots.txt" || path === "/llms.txt" || GUIDE_PATH.test(path);
}

/**
 * `undefined` for a `Host` header this map does not recognise — the caller's job to turn that into a 404, not a guess.
 *
 * @param vitrineeHost When given, `<slug>.<vitrineeHost>` also resolves to
 * Vitrinee (C-142). The one exception to exact matching, and as narrow as it
 * can be: one label, whole-suffix comparison, never a prefix.
 * @param url The request's path: on the main domain, the guide paths go to comercios (`isGuidePath`).
 */
export function resolveTarget(hostMap: HostMap, hostHeader: string | undefined, vitrineeHost?: string, url?: string, storeHostSuffix?: string): AppTarget | undefined {
  const host = normaliseHost(hostHeader);
  if (host === undefined) return undefined;
  const exact = hostMap.get(host);
  if (exact === WEB_TARGET && isGuidePath(url)) return COMERCIOS_TARGET;
  if (exact !== undefined) return exact;
  return vitrineeHost !== undefined && isStoreSubdomain(host, vitrineeHost, storeHostSuffix) ? VITRINEE_TARGET : undefined;
}
