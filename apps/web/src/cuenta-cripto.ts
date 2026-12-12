/**
 * Cuenta global's read-only crypto view: balances of public wallet addresses and prices in Chilean pesos.
 *
 * The panel's CSP only lets it talk to agentpey.com, so this server asks the public sources on its behalf:
 * Stellar's Horizon (mainnet), a public Ethereum RPC and mempool.space for Bitcoin, plus CoinGecko for prices.
 * Only a signed-in Cuenta global session may ask (so this is not an open proxy). Nothing is stored or logged:
 * addresses go out to the public source and the answer comes straight back. No keys are ever involved.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";

export const CRIPTO_PATHS = ["/api/cuenta/cripto", "/api/cuenta/precios"] as const;
export const PRICE_TTL_MS = 10 * 60_000;

export const SOURCES = {
  horizon: "https://horizon.stellar.org",
  evmRpc: "https://ethereum-rpc.publicnode.com",
  mempool: "https://mempool.space/api",
  prices: "https://api.coingecko.com/api/v3/simple/price?ids=stellar,ethereum,bitcoin,usd-coin&vs_currencies=clp",
} as const;

const querySchema = z.object({ red: z.enum(["stellar", "evm", "btc"]), direccion: z.string().min(20).max(100) }).strict();
const EVM = /^0x[0-9a-fA-F]{40}$/;
const BTC = /^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;

export interface Saldo {
  readonly activo: string;
  readonly monto: number;
}

export interface CriptoDeps {
  readonly addressFor: (authorization: string | undefined) => Promise<string | undefined>;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export interface CriptoRequest {
  readonly method: string;
  readonly pathname: string;
  readonly authorization: string | undefined;
  readonly body: () => Promise<unknown>;
}

export type CriptoResponse = { readonly status: number; readonly body: Record<string, unknown> };

const refuse = (status: number, code: string, message: string): CriptoResponse => ({ status, body: { ok: false, code, message } });

async function getJson(f: typeof fetch, url: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(10_000), headers: { accept: "application/json", ...(init?.headers ?? {}) } });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

/** Balances of one public address. An unfunded Stellar account or an empty address answers an empty list. */
export async function balancesOf(f: typeof fetch, red: "stellar" | "evm" | "btc", direccion: string): Promise<readonly Saldo[]> {
  if (red === "stellar") {
    const r = await getJson(f, `${SOURCES.horizon}/accounts/${direccion}`);
    if (r.status === 404) return [];
    if (r.status !== 200) throw new Error(`horizon ${r.status}`);
    const balances = (r.body as { balances?: { asset_type: string; asset_code?: string; balance: string }[] }).balances ?? [];
    return balances.map((b) => ({ activo: b.asset_type === "native" ? "XLM" : (b.asset_code ?? "?"), monto: Number(b.balance) }));
  }
  if (red === "evm") {
    const r = await getJson(f, SOURCES.evmRpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [direccion, "latest"] }),
    });
    const hex = (r.body as { result?: string } | null)?.result;
    if (r.status !== 200 || typeof hex !== "string") throw new Error(`rpc ${r.status}`);
    // wei → ETH with 6 decimals, without floating point on the big integer.
    const wei = BigInt(hex);
    return [{ activo: "ETH", monto: Number(wei / 10n ** 12n) / 1e6 }];
  }
  const r = await getJson(f, `${SOURCES.mempool}/address/${direccion}`);
  if (r.status !== 200) throw new Error(`mempool ${r.status}`);
  const s = (r.body as { chain_stats?: { funded_txo_sum: number; spent_txo_sum: number } }).chain_stats;
  return [{ activo: "BTC", monto: s === undefined ? 0 : (s.funded_txo_sum - s.spent_txo_sum) / 1e8 }];
}

let priceCache: { at: number; clp: Record<string, number> } | undefined;

/** Answers the crypto routes, or `undefined` for any other path. */
export async function routeCripto(request: CriptoRequest, deps: CriptoDeps): Promise<CriptoResponse | undefined> {
  if (!(CRIPTO_PATHS as readonly string[]).includes(request.pathname)) return undefined;
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  if ((await deps.addressFor(request.authorization)) === undefined) return refuse(401, "Unauthorized", "falta la sesión de Cuenta global");

  if (request.pathname === "/api/cuenta/precios" && request.method === "GET") {
    if (priceCache === undefined || now() - priceCache.at > PRICE_TTL_MS) {
      try {
        const r = await getJson(f, SOURCES.prices);
        const b = r.body as Record<string, { clp?: number }> | null;
        if (r.status !== 200 || b === null) throw new Error(String(r.status));
        const pick = (id: string) => (typeof b[id]?.clp === "number" ? b[id]!.clp! : null);
        const clp: Record<string, number> = {};
        for (const [k, id] of [["XLM", "stellar"], ["ETH", "ethereum"], ["BTC", "bitcoin"], ["USDC", "usd-coin"]] as const) {
          const v = pick(id);
          if (v !== null) clp[k] = v;
        }
        if (clp.USDC !== undefined) clp.USD = clp.USDC;
        priceCache = { at: now(), clp };
      } catch {
        if (priceCache === undefined) return refuse(502, "Upstream", "no pude leer los precios; intenta en un rato");
      }
    }
    return { status: 200, body: { ok: true, clp: priceCache.clp, at: new Date(priceCache.at).toISOString(), fuente: "CoinGecko" } };
  }

  if (request.pathname === "/api/cuenta/cripto" && request.method === "POST") {
    const parsed = querySchema.safeParse(await request.body());
    if (!parsed.success) return refuse(400, "InvalidArguments", "falta la red o la dirección");
    const { red, direccion } = parsed.data;
    const valid = red === "stellar" ? StrKey.isValidEd25519PublicKey(direccion) : red === "evm" ? EVM.test(direccion) : BTC.test(direccion);
    if (!valid) return refuse(400, "InvalidArguments", "esa no es una dirección pública válida para esa red");
    try {
      return { status: 200, body: { ok: true, red, saldos: await balancesOf(f, red, direccion), at: new Date(now()).toISOString() } };
    } catch {
      return refuse(502, "Upstream", "la red no respondió; intenta en un rato");
    }
  }
  return refuse(405, "MethodNotAllowed", `${request.method} no se usa en ${request.pathname}`);
}

/** For tests. */
export function resetPriceCache(): void {
  priceCache = undefined;
}
