import { Keypair } from "@stellar/stellar-sdk";
import {
  OPENZEPPELIN_FACILITATOR_TESTNET,
  VitrineeError,
  countryCodeSchema,
  currencyCodeSchema,
  decimalStringSchema,
  stellarAccountSchema,
  stellarContractIdSchema,
} from "@vitrinee/core";
import { z } from "zod";

import { parseDigitalProducts, type DigitalProducts } from "./digital.js";
import { parseBlockedPayers, parsePayerLimit, type PayerGuardSettings } from "./payer-guard.js";
import { parseAllowedPlatforms, parseRequireAp2, type PlatformPolicy } from "./ucp/platform-policy.js";

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === "" ? undefined : value.trim()));

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4021),
  ADAPTER: z.enum(["mock", "jumpseller", "shopify"]).default("mock"),
  JUMPSELLER_LOGIN: optionalString,
  JUMPSELLER_AUTHTOKEN: optionalString,
  SHOPIFY_SHOP: optionalString,
  SHOPIFY_CLIENT_ID: optionalString,
  SHOPIFY_CLIENT_SECRET: optionalString,
  PUBLIC_BASE_URL: optionalString.pipe(z.url().optional()),
  MERCHANT_NAME: z.string().min(1).default("Bazar Cordillera"),
  MERCHANT_STELLAR_ACCOUNT: stellarAccountSchema,
  MERCHANT_SIGNING_SECRET: z.string().min(1, "required: the key that signs receipts and pays anchors (pnpm vitrinee:bootstrap)"),
  MERCHANT_COUNTRY: countryCodeSchema.default("CL"),
  MERCHANT_CURRENCY: currencyCodeSchema.default("CLP"),
  FX_RATE_CLP_USD: decimalStringSchema.default("950"),
  REFUND_WINDOW_SECONDS: z.coerce.number().int().nonnegative().default(864_000),
  SHIPPING_COUNTRIES: z
    .string()
    .default("CL")
    .transform((value) => value.split(",").map((c) => c.trim()).filter((c) => c !== ""))
    .pipe(z.array(countryCodeSchema).min(1)),
  FACILITATOR_URL: z.url().default(OPENZEPPELIN_FACILITATOR_TESTNET),
  FACILITATOR_API_KEY: optionalString,
  FACILITATOR_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  CHECKOUT_MAX_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(300),
  RECEIPT_REGISTRY_ID: stellarContractIdSchema,
  /**
   * The store's `purchase-escrow` (Fase 9, T159, T160). Set: both checkouts charge into it, every receipt names it
   * and every paid purchase is recorded there with `hold` before its receipt is anchored. The store checks it on
   * chain before opening (`verifyStoreEscrow`). Unset (the default): nothing changes.
   */
  ESCROW_CONTRACT_ID: optionalString.pipe(stellarContractIdSchema.optional()),
  /** AgentPey's AgentResolve contract (T127): the UCP order shows its dispute. Unset: orders say nothing about disputes. */
  AGENT_RESOLVE_CONTRACT_ID: optionalString.pipe(stellarContractIdSchema.optional()),
  STELLAR_RPC_URL: z.url().default("https://soroban-testnet.stellar.org"),
  STELLAR_HORIZON_URL: z.url().default("https://horizon-testnet.stellar.org"),
  STELLAR_NETWORK_PASSPHRASE: z.string().default("Test SDF Network ; September 2015"),
  MANIFEST_CACHE_SECONDS: z.coerce.number().int().nonnegative().default(60),
  MOCK_ORDERS_FILE: optionalString,
  ORDERS_FILE: optionalString,
  /** Payer accounts this store refuses, separated by commas (T172, VT-49). Unset (the default): nobody is blocked. */
  BLOCKED_PAYERS: optionalString,
  /** At most `<max>/<window seconds>` purchases per payer, such as `3/3600` (T172, VT-49). Unset (the default): no limit. */
  PAYER_LIMIT: optionalString,
  /** Origins of the platforms that may open a checkout, separated by commas (T172, VT-49). Unset (the default): any platform. */
  ALLOWED_PLATFORMS: optionalString,
  /** `true`: only a platform that negotiated AP2 may open a checkout (T172, VT-49). Unset (the default): not required. */
  REQUIRE_AP2: optionalString,
  /**
   * The store's digital products (T188, Y-5): a JSON object from product id to `{ url, name, mediaType? }`. An order made
   * only of them is delivered by its first download. Unset (the default): every product ships as a parcel.
   */
  DIGITAL_PRODUCTS: optionalString,
  /**
   * Bearer token for the store's operator routes, `GET /orders` and `POST /orders/:id/fulfil` (REVISION-29DIC VIT-02).
   * Unset (the default): those routes answer 401 to everyone. At least 24 characters.
   */
  ORDERS_ADMIN_TOKEN: optionalString.pipe(z.string().min(24, "at least 24 characters").optional()),
});

export interface GatewayConfig {
  port: number;
  adapter: "mock" | "jumpseller" | "shopify";
  publicBaseUrl: string | undefined;
  merchant: { name: string; stellarAccount: string; country: string; currency: string };
  /** The receipt-signing key. Holds XLM for anchor fees, never USDC (VT-8). */
  signing: { account: string; secret: string };
  fx: { rate: string; base: "USD"; quote: string };
  policies: { refundWindowSeconds: number; shippingCountries: string[] };
  facilitator: { url: string; apiKey: string | undefined; timeoutMs: number };
  checkout: { maxTimeoutSeconds: number };
  stellar: { rpcUrl: string; horizonUrl: string; networkPassphrase: string };
  receiptRegistryId: string;
  /** The store's `purchase-escrow`, or `undefined` for a store paid directly (T159). */
  escrowId: string | undefined;
  /**
   * That escrow as read on chain by `verifyStoreEscrow` (T160): `createApp` refuses an `escrowId` without it, so no
   * store charges into a contract nobody checked. `undefined` until verified, and for a store paid directly.
   */
  escrow?: StoreEscrow;
  agentResolveId: string | undefined;
  manifestCacheSeconds: number;
  mockOrdersFile: string | undefined;
  /** Present only when ADAPTER=jumpseller; loadConfig refuses that adapter without it. */
  jumpseller: { login: string; authtoken: string } | undefined;
  /** Present only when ADAPTER=shopify (VT-33); loadConfig refuses that adapter without it. */
  shopify: { shop: string; clientId: string; clientSecret: string } | undefined;
  /** Where the gateway's own order records live. `undefined` keeps them in memory only. */
  ordersFile: string | undefined;
  /** Who may pay this store (T172, VT-49): accounts it refuses and how often one account may buy. Both off by default. */
  payerGuard: PayerGuardSettings;
  /** Which platforms may open a checkout here (T172, VT-49): an allowlist and whether AP2 is required. Both off by default. */
  platformPolicy: PlatformPolicy;
  /** Which products are digital, and where each file lives (T188). Empty: none. */
  digitalProducts: DigitalProducts;
  /** The bearer token of the operator routes (VIT-02), or `undefined`: they are closed to everyone. */
  ordersAdminToken: string | undefined;
}

/** The store's escrow as its own contract says it is (T160): published in the profile and the manifest. */
export interface StoreEscrow {
  contract: string;
  /** The payout account: a release pays it. Always `merchant.stellarAccount`. */
  payee: string;
  arbiter: string;
  releaseWindowSeconds: number;
  responseWindowSeconds: number;
  resolveWindowSeconds: number;
}

/**
 * Reads configuration from the environment. Failures name the variable and
 * the rule, never the value: a malformed secret must not end up in a log.
 * Note what is *not* here: MERCHANT_PAYOUT_SECRET. The gateway has no reason
 * to read it (docs/fase-6-agentguard-comercializacion/vitrinee/DECISIONES.md, VT-8, VT-12).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  // The UCP conformance store (T131, R-3) pays with a token that charges nothing.
  // It is a separate local entry point; no deployed store turns it on with a flag.
  if ((env["UCP_CONFORMANCE"] ?? "") !== "") {
    throw new VitrineeError("ConfigError", "UCP_CONFORMANCE is set: the conformance store never runs as a deployed store (pnpm run ucp:conformance runs it locally)");
  }
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new VitrineeError("ConfigError", `invalid environment: ${problems.join("; ")}`, { details: { problems } });
  }
  const e = parsed.data;
  if (e.MERCHANT_CURRENCY !== "CLP") {
    throw new VitrineeError("ConfigError", "only CLP storefronts are supported in this version", {
      details: { currency: e.MERCHANT_CURRENCY },
    });
  }
  let signingAccount: string;
  try {
    signingAccount = Keypair.fromSecret(e.MERCHANT_SIGNING_SECRET).publicKey();
  } catch {
    throw new VitrineeError("ConfigError", "invalid environment: MERCHANT_SIGNING_SECRET: not a Stellar secret seed");
  }
  if (e.ADAPTER === "jumpseller" && (e.JUMPSELLER_LOGIN === undefined || e.JUMPSELLER_AUTHTOKEN === undefined)) {
    throw new VitrineeError(
      "ConfigError",
      "ADAPTER=jumpseller needs JUMPSELLER_LOGIN and JUMPSELLER_AUTHTOKEN (both in .env.vitrinee.local)",
    );
  }
  if (e.ADAPTER === "shopify" && (e.SHOPIFY_SHOP === undefined || e.SHOPIFY_CLIENT_ID === undefined || e.SHOPIFY_CLIENT_SECRET === undefined)) {
    throw new VitrineeError(
      "ConfigError",
      "ADAPTER=shopify needs SHOPIFY_SHOP, SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET (all in .env.vitrinee.local)",
    );
  }
  if (signingAccount === e.MERCHANT_STELLAR_ACCOUNT) {
    throw new VitrineeError("ConfigError", "MERCHANT_SIGNING_SECRET must not be the payTo account's key (VT-8)");
  }
  return {
    port: e.PORT,
    adapter: e.ADAPTER,
    publicBaseUrl: e.PUBLIC_BASE_URL,
    merchant: {
      name: e.MERCHANT_NAME,
      stellarAccount: e.MERCHANT_STELLAR_ACCOUNT,
      country: e.MERCHANT_COUNTRY,
      currency: e.MERCHANT_CURRENCY,
    },
    signing: { account: signingAccount, secret: e.MERCHANT_SIGNING_SECRET },
    fx: { rate: e.FX_RATE_CLP_USD, base: "USD", quote: e.MERCHANT_CURRENCY },
    policies: { refundWindowSeconds: e.REFUND_WINDOW_SECONDS, shippingCountries: e.SHIPPING_COUNTRIES },
    facilitator: { url: e.FACILITATOR_URL, apiKey: e.FACILITATOR_API_KEY, timeoutMs: e.FACILITATOR_TIMEOUT_MS },
    checkout: { maxTimeoutSeconds: e.CHECKOUT_MAX_TIMEOUT_SECONDS },
    stellar: { rpcUrl: e.STELLAR_RPC_URL, horizonUrl: e.STELLAR_HORIZON_URL, networkPassphrase: e.STELLAR_NETWORK_PASSPHRASE },
    receiptRegistryId: e.RECEIPT_REGISTRY_ID,
    escrowId: e.ESCROW_CONTRACT_ID,
    agentResolveId: e.AGENT_RESOLVE_CONTRACT_ID,
    manifestCacheSeconds: e.MANIFEST_CACHE_SECONDS,
    mockOrdersFile: e.MOCK_ORDERS_FILE,
    jumpseller:
      e.JUMPSELLER_LOGIN === undefined || e.JUMPSELLER_AUTHTOKEN === undefined
        ? undefined
        : { login: e.JUMPSELLER_LOGIN, authtoken: e.JUMPSELLER_AUTHTOKEN },
    shopify:
      e.SHOPIFY_SHOP === undefined || e.SHOPIFY_CLIENT_ID === undefined || e.SHOPIFY_CLIENT_SECRET === undefined
        ? undefined
        : { shop: e.SHOPIFY_SHOP, clientId: e.SHOPIFY_CLIENT_ID, clientSecret: e.SHOPIFY_CLIENT_SECRET },
    ordersFile: e.ORDERS_FILE,
    payerGuard: { blocked: parseBlockedPayers(e.BLOCKED_PAYERS), limit: parsePayerLimit(e.PAYER_LIMIT) },
    platformPolicy: { requireAp2: parseRequireAp2(e.REQUIRE_AP2), allowedPlatforms: parseAllowedPlatforms(e.ALLOWED_PLATFORMS) },
    digitalProducts: parseDigitalProducts(e.DIGITAL_PRODUCTS),
    ordersAdminToken: e.ORDERS_ADMIN_TOKEN,
  };
}
