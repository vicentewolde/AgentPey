/**
 * A minimal UCP client for one storefront (T121): reads the business profile,
 * checks it the way UCP asks a platform to, and reads the catalog. It uses
 * only what the storefront publishes, so it works against any UCP business
 * that declares the Stellar x402 handler, not just Vitrinee. Moved here from
 * `scripts/vitrinee/lib` in T128, so AgentPey's MCP server reads stores the
 * same way the `vitrinee:ucp:list` client does. It lives in `@vitrinee/anchor`,
 * the package that already talks to the network, because `@vitrinee/core`
 * does no I/O.
 */
import {
  STELLAR_X402_HANDLER,
  UCP_CATALOG_SEARCH,
  UCP_PROFILE_PATH,
  UCP_SHOPPING_SERVICE,
  VitrineeError,
  originMatchesNamespace,
  stellarX402AnyBusinessConfigSchema,
  ucpBusinessProfileSchema,
  ucpProductSchema,
  ucpSearchResponseSchema,
  type StellarX402AnyBusinessConfig,
  type UcpBusinessProfile,
  type UcpProduct,
} from "@vitrinee/core";
import { z } from "zod";

/**
 * The platform profile a client names in `UCP-Agent` unless told otherwise: AgentPey's, which is published and
 * declares UCP 2026-04-08, so a store answers in the version this client reads (T133).
 */
const DEFAULT_UCP_AGENT_PROFILE = "https://agentpey.com/ucp/platform/agentpey.json";
const MAX_PAGES = 50;

export interface UcpStorefront {
  profile: UcpBusinessProfile;
  endpoint: string;
  handler: StellarX402AnyBusinessConfig;
  products: UcpProduct[];
}

export interface UcpClientOptions {
  readonly fetchImpl?: typeof fetch;
  /** The platform profile sent in `UCP-Agent`. */
  readonly agentProfile?: string;
}

/** A storefront profile or catalogue page is small; anything bigger is not one (REVISION-29DIC VIT-13). */
const MAX_BODY_BYTES = 2_000_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** Loopback is allowed over plain http for local stores and tests; everything else must be https. */
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
/** IP literals of private, link-local (cloud metadata) and unique-local ranges. */
const PRIVATE_LITERAL = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[(::1|fc|fd|fe80))/i;

/**
 * Refuses a URL this client should not fetch on someone's behalf (REVISION-29DIC VIT-13): not http(s), http to anywhere
 * but loopback, or an address literal in a private range. A hostname that resolves to one is not caught here: that needs
 * the resolved address, which the gateway's pinned reader (`ucp/platform-profile.ts`) checks.
 * @throws VitrineeError `ValidationError`
 */
export function assertFetchableUrl(url: string): void {
  if (!URL.canParse(url)) throw new VitrineeError("ValidationError", `not a URL: ${url}`, { details: { url } });
  const parsed = new URL(url);
  const loopback = LOOPBACK.test(parsed.hostname);
  if (parsed.protocol === "http:" ? !loopback : parsed.protocol !== "https:") {
    throw new VitrineeError("ValidationError", `${url} must be https`, { details: { url } });
  }
  if (!loopback && PRIVATE_LITERAL.test(parsed.hostname)) {
    throw new VitrineeError("ValidationError", `${url} points at a private address`, { details: { url } });
  }
}

async function getJson(options: UcpClientOptions, url: string, init?: RequestInit): Promise<unknown> {
  assertFetchableUrl(url);
  const fetchImpl = options.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      // A redirect is an answer, not something to follow: it could lead anywhere, the private network included.
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { accept: "application/json", "UCP-Agent": `profile="${options.agentProfile ?? DEFAULT_UCP_AGENT_PROFILE}"`, ...init?.headers },
    });
  } catch (error) {
    throw new VitrineeError("NetworkError", `could not reach ${url}`, { details: { url }, cause: error });
  }
  if (!res.ok) throw new VitrineeError("NetworkError", `${url} answered ${res.status}`, { details: { url, status: res.status } });
  try {
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) throw new VitrineeError("ValidationError", `${url} answered more than ${MAX_BODY_BYTES} bytes`, { details: { url } });
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof VitrineeError) throw error;
    throw new VitrineeError("ValidationError", `${url} did not answer JSON`, { details: { url }, cause: error });
  }
}

/**
 * Every capability and payment handler must name its `spec` and `schema`, and
 * both must live on the name's own domain. A profile that omits them, or
 * points them elsewhere, could be advertising a handler under somebody else's
 * name, so nothing from it is used. Services need only a matching `spec` when
 * they give one.
 */
export function assertNamespaceBinding(profile: UcpBusinessProfile): void {
  const check = (registry: Record<string, ReadonlyArray<{ spec?: string | undefined; schema?: string | undefined }>>, required: boolean) => {
    for (const [name, declarations] of Object.entries(registry)) {
      for (const declaration of declarations) {
        for (const [field, link] of [["spec", declaration.spec], ["schema", declaration.schema]] as const) {
          if (link === undefined) {
            if (required) throw new VitrineeError("ValidationError", `${name} declares no ${field} URL`, { details: { name, field } });
            continue;
          }
          if (!originMatchesNamespace(name, link)) {
            throw new VitrineeError("ValidationError", `${name} points at ${link}, outside its namespace`, { details: { name, link } });
          }
        }
      }
    }
  };
  check(profile.ucp.services, false);
  check(profile.ucp.capabilities ?? {}, true);
  check(profile.ucp.payment_handlers, true);
}

export interface UcpStoreProfile {
  profile: UcpBusinessProfile;
  endpoint: string;
  handler: StellarX402AnyBusinessConfig;
}

/** The store's business profile, checked the way UCP asks a platform to. */
export async function readUcpStoreProfile(baseUrl: string, options: UcpClientOptions = {}): Promise<UcpStoreProfile> {
  const origin = baseUrl.replace(/\/+$/, "");
  const parsed = ucpBusinessProfileSchema.safeParse(await getJson(options, `${origin}${UCP_PROFILE_PATH}`));
  if (!parsed.success) {
    throw new VitrineeError("ValidationError", "the business profile is not a UCP profile", { details: { issues: parsed.error.issues } });
  }
  const profile = parsed.data;
  assertNamespaceBinding(profile);

  const endpoint = profile.ucp.services[UCP_SHOPPING_SERVICE]?.find((service) => service.transport === "rest")?.endpoint;
  if (endpoint === undefined) throw new VitrineeError("ValidationError", "the profile declares no REST shopping service", {});
  if (profile.ucp.capabilities?.[UCP_CATALOG_SEARCH] === undefined) {
    throw new VitrineeError("ValidationError", `the profile does not declare ${UCP_CATALOG_SEARCH}`, {});
  }
  const handlerConfig = stellarX402AnyBusinessConfigSchema.safeParse(profile.ucp.payment_handlers[STELLAR_X402_HANDLER]?.[0]?.config);
  if (!handlerConfig.success) {
    throw new VitrineeError("ValidationError", `the profile does not declare a usable ${STELLAR_X402_HANDLER}`, {
      details: { issues: handlerConfig.error.issues },
    });
  }

  return { profile, endpoint, handler: handlerConfig.data };
}

/**
 * The products a store's own catalog search returns for `query`, one page.
 * The store decides what matches; nothing is filtered here.
 */
export async function searchUcpStore(baseUrl: string, query: string, options: UcpClientOptions & { limit?: number } = {}): Promise<UcpStoreProfile & { products: UcpProduct[] }> {
  const store = await readUcpStoreProfile(baseUrl, options);
  const body = await getJson(options, `${store.endpoint}/catalog/search`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, pagination: { limit: options.limit ?? 20 } }),
  });
  const result = ucpSearchResponseSchema.safeParse(body);
  if (!result.success) {
    throw new VitrineeError("ValidationError", "catalog/search did not return a UCP search response", { details: { issues: result.error.issues } });
  }
  return { ...store, products: result.data.products };
}

const productResponseSchema = z.looseObject({ product: ucpProductSchema.optional() });

/** One product by id, from the store's `catalog/product`; `null` when the store has no such product. */
export async function getUcpProduct(baseUrl: string, id: string, options: UcpClientOptions = {}): Promise<UcpProduct | null> {
  const store = await readUcpStoreProfile(baseUrl, options);
  const body = await getJson(options, `${store.endpoint}/catalog/product`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const result = productResponseSchema.safeParse(body);
  if (!result.success) {
    throw new VitrineeError("ValidationError", "catalog/product did not return a UCP product response", { details: { issues: result.error.issues } });
  }
  return result.data.product ?? null;
}

/** The store's profile and its whole catalog, page by page. */
export async function readUcpStorefront(baseUrl: string, options: UcpClientOptions = {}): Promise<UcpStorefront> {
  const { profile, endpoint, handler } = await readUcpStoreProfile(baseUrl, options);
  const products: UcpProduct[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const body = await getJson(options, `${endpoint}/catalog/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "*", pagination: { limit: 50, ...(cursor === undefined ? {} : { cursor }) } }),
    });
    const result = ucpSearchResponseSchema.safeParse(body);
    if (!result.success) {
      throw new VitrineeError("ValidationError", "catalog/search did not return a UCP search response", { details: { issues: result.error.issues } });
    }
    products.push(...result.data.products);
    if (result.data.pagination?.has_next_page !== true) return { profile, endpoint, handler, products };
    const next = result.data.pagination.cursor;
    if (next === undefined || next === cursor) {
      throw new VitrineeError("ValidationError", "catalog/search announced a next page without a new cursor", { details: { cursor } });
    }
    cursor = next;
  }
  throw new VitrineeError("ValidationError", `catalog/search has more than ${MAX_PAGES} pages; refusing to list a partial catalog`, {
    details: { pages: MAX_PAGES },
  });
}
