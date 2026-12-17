/**
 * Cuenta global's read-only crypto view: balances of public wallet addresses and prices in Chilean pesos.
 *
 * The panel's CSP only lets it talk to agentpey.com, so this server asks the public sources on its behalf:
 * Stellar's Horizon (mainnet), public RPCs for six EVM chains and Solana, TronGrid, and mempool.space for Bitcoin,
 * plus CoinGecko for prices. Besides each network's native coin it reads USDC and USDT where they exist.
 * Only a signed-in Cuenta global session may ask (so this is not an open proxy). Nothing is stored or logged:
 * addresses go out to the public source and the answer comes straight back. No keys are ever involved.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";

export const CRIPTO_PATHS = [
  "/api/cuenta/cripto",
  "/api/cuenta/precios",
] as const;
export const PRICE_TTL_MS = 10 * 60_000;

export const SOURCES = {
  horizon: "https://horizon.stellar.org",
  evmRpc: "https://ethereum-rpc.publicnode.com", // Ethereum mainnet (CADENAS.ethereum.rpc)
  mempool: "https://mempool.space/api",
  solanaRpc: "https://solana-rpc.publicnode.com",
  tron: "https://api.trongrid.io/v1/accounts",
  prices:
    "https://api.coingecko.com/api/v3/simple/price?ids=stellar,ethereum,bitcoin,usd-coin,tether,solana,polygon-ecosystem-token,binancecoin,tron&vs_currencies=clp",
  /** Fallback when CoinGecko rate-limits the server's shared IP: units of each currency per 1 USD. */
  pricesFallback: "https://api.coinbase.com/v2/exchange-rates?currency=USD",
} as const;

/** CLP prices from CoinGecko, or from Coinbase's USD rates when CoinGecko does not answer. */
async function fetchPrices(
  f: typeof fetch,
): Promise<{ clp: Record<string, number>; fuente: string }> {
  try {
    const r = await getJson(f, SOURCES.prices);
    const b = r.body as Record<string, { clp?: number }> | null;
    if (r.status !== 200 || b === null) throw new Error(String(r.status));
    const clp: Record<string, number> = {};
    for (const [k, id] of GECKO_IDS) {
      const v = b[id]?.clp;
      if (typeof v === "number") clp[k] = v;
    }
    if (clp.XLM === undefined) throw new Error("incomplete");
    if (clp.USDC !== undefined) clp.USD = clp.USDC;
    if (clp.POL !== undefined) clp.MATIC = clp.POL;
    return { clp, fuente: "CoinGecko" };
  } catch {
    const r = await getJson(f, SOURCES.pricesFallback);
    const rates = (
      r.body as { data?: { rates?: Record<string, string> } } | null
    )?.data?.rates;
    const perUsd = (k: string) => Number(rates?.[k]);
    const clpUsd = perUsd("CLP");
    if (r.status !== 200 || !(clpUsd > 0))
      throw new Error(`coinbase ${r.status}`);
    const clp: Record<string, number> = { USD: clpUsd };
    for (const k of [
      "XLM",
      "ETH",
      "BTC",
      "USDC",
      "USDT",
      "SOL",
      "POL",
      "MATIC",
      "BNB",
      "TRX",
    ])
      if (perUsd(k) > 0) clp[k] = Math.round((clpUsd / perUsd(k)) * 100) / 100;
    if (clp.POL === undefined && clp.MATIC !== undefined) clp.POL = clp.MATIC;
    if (clp.MATIC === undefined && clp.POL !== undefined) clp.MATIC = clp.POL;
    return { clp, fuente: "Coinbase" };
  }
}

const GECKO_IDS = [
  ["XLM", "stellar"],
  ["ETH", "ethereum"],
  ["BTC", "bitcoin"],
  ["USDC", "usd-coin"],
  ["USDT", "tether"],
  ["SOL", "solana"],
  ["POL", "polygon-ecosystem-token"],
  ["BNB", "binancecoin"],
  ["TRX", "tron"],
] as const;

export const REDES = ["stellar", "evm", "btc", "solana", "tron"] as const;
export type Red = (typeof REDES)[number];

/** EVM chains: a public RPC, the native coin and the USDC / USDT contracts (address, decimals) on each. */
export const CADENAS = {
  ethereum: {
    rpc: "https://ethereum-rpc.publicnode.com",
    nativo: "ETH",
    tokens: [
      ["USDC", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6],
      ["USDT", "0xdAC17F958D2ee523a2206206994597C13D831ec7", 6],
    ],
  },
  base: {
    rpc: "https://base-rpc.publicnode.com",
    nativo: "ETH",
    tokens: [
      ["USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6],
      ["USDT", "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", 6],
    ],
  },
  polygon: {
    rpc: "https://polygon-bor-rpc.publicnode.com",
    nativo: "POL",
    tokens: [
      ["USDC", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 6],
      ["USDT", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", 6],
    ],
  },
  arbitrum: {
    rpc: "https://arbitrum-one-rpc.publicnode.com",
    nativo: "ETH",
    tokens: [
      ["USDC", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", 6],
      ["USDT", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", 6],
    ],
  },
  optimism: {
    rpc: "https://optimism-rpc.publicnode.com",
    nativo: "ETH",
    tokens: [
      ["USDC", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", 6],
      ["USDT", "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", 6],
    ],
  },
  bsc: {
    rpc: "https://bsc-rpc.publicnode.com",
    nativo: "BNB",
    tokens: [
      ["USDC", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18],
      ["USDT", "0x55d398326f99059fF775485246999027B3197955", 18],
    ],
  },
} as const satisfies Record<
  string,
  {
    rpc: string;
    nativo: string;
    tokens: readonly (readonly [string, string, number])[];
  }
>;
export type Cadena = keyof typeof CADENAS;
const CADENA_NAMES = Object.keys(CADENAS) as [Cadena, ...Cadena[]];

/** Solana SPL mints and the TRC-20 USDT contract. */
export const SPL = [
  ["USDC", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
  ["USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"],
] as const;
export const TRC20_USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

const querySchema = z
  .object({
    red: z.enum(REDES),
    direccion: z.string().min(20).max(100),
    cadena: z.enum(CADENA_NAMES).optional(),
  })
  .strict()
  .refine((q) => q.cadena === undefined || q.red === "evm");
const EVM = /^0x[0-9a-fA-F]{40}$/;
const BTC = /^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;
const SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TRON = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

/** An integer amount in base units → a number with at most 6 decimals, without floating point on the big integer. */
function units(raw: bigint, decimals: number): number {
  if (decimals <= 6) return Number(raw) / 10 ** decimals;
  return Number(raw / 10n ** BigInt(decimals - 6)) / 1e6;
}

async function rpcBatch(
  f: typeof fetch,
  url: string,
  calls: readonly { method: string; params: unknown[] }[],
  label: string,
): Promise<unknown[]> {
  const r = await getJson(f, url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(calls.map((c, id) => ({ jsonrpc: "2.0", id, ...c }))),
  });
  const list = r.body as
    { id?: number; result?: unknown; error?: unknown }[] | null;
  if (r.status !== 200 || !Array.isArray(list))
    throw new Error(`${label} ${r.status}`);
  return calls.map((_, id) => {
    const hit = list.find((x) => x?.id === id);
    if (
      hit === undefined ||
      hit.error !== undefined ||
      hit.result === undefined
    )
      throw new Error(`${label} call ${id}`);
    return hit.result;
  });
}

export interface Saldo {
  readonly activo: string;
  readonly monto: number;
}

export interface CriptoDeps {
  readonly addressFor: (
    authorization: string | undefined,
  ) => Promise<string | undefined>;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export interface CriptoRequest {
  readonly method: string;
  readonly pathname: string;
  readonly authorization: string | undefined;
  readonly body: () => Promise<unknown>;
}

export type CriptoResponse = {
  readonly status: number;
  readonly body: Record<string, unknown>;
};

const refuse = (
  status: number,
  code: string,
  message: string,
): CriptoResponse => ({ status, body: { ok: false, code, message } });

async function getJson(
  f: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const res = await f(url, {
    ...init,
    signal: AbortSignal.timeout(10_000),
    headers: { accept: "application/json", ...(init?.headers ?? {}) },
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

/** Balances of one public address. An unfunded Stellar account or an empty address answers an empty list. */
export async function balancesOf(
  f: typeof fetch,
  red: Red,
  direccion: string,
  cadena: Cadena = "ethereum",
): Promise<readonly Saldo[]> {
  if (red === "stellar") {
    const r = await getJson(f, `${SOURCES.horizon}/accounts/${direccion}`);
    if (r.status === 404) return [];
    if (r.status !== 200) throw new Error(`horizon ${r.status}`);
    const balances =
      (
        r.body as {
          balances?: {
            asset_type: string;
            asset_code?: string;
            balance: string;
          }[];
        }
      ).balances ?? [];
    return balances.map((b) => ({
      activo: b.asset_type === "native" ? "XLM" : (b.asset_code ?? "?"),
      monto: Number(b.balance),
    }));
  }
  if (red === "evm") {
    const c = CADENAS[cadena];
    // One batch: the native balance plus balanceOf(address) on each stablecoin contract.
    const data = `0x70a08231${direccion.slice(2).toLowerCase().padStart(64, "0")}`;
    const results = await rpcBatch(
      f,
      c.rpc,
      [
        { method: "eth_getBalance", params: [direccion, "latest"] },
        ...c.tokens.map(([, to]) => ({
          method: "eth_call",
          params: [{ to, data }, "latest"],
        })),
      ],
      cadena,
    );
    const big = (v: unknown) => {
      if (typeof v !== "string" || !/^0x[0-9a-fA-F]*$/.test(v))
        throw new Error(`${cadena} result`);
      return v === "0x" ? 0n : BigInt(v);
    };
    return [
      { activo: c.nativo, monto: units(big(results[0]), 18) },
      ...c.tokens.map(([activo, , dec], i) => ({
        activo,
        monto: units(big(results[i + 1]), dec),
      })),
    ];
  }
  if (red === "solana") {
    const [bal, ...tokens] = await rpcBatch(
      f,
      SOURCES.solanaRpc,
      [
        { method: "getBalance", params: [direccion] },
        ...SPL.map(([, mint]) => ({
          method: "getTokenAccountsByOwner",
          params: [direccion, { mint }, { encoding: "jsonParsed" }],
        })),
      ],
      "solana",
    );
    const lamports = (bal as { value?: number } | null)?.value;
    if (typeof lamports !== "number") throw new Error("solana balance");
    return [
      { activo: "SOL", monto: units(BigInt(lamports), 9) },
      ...SPL.map(([activo], i) => {
        type Acc = {
          account?: {
            data?: {
              parsed?: {
                info?: { tokenAmount?: { amount?: string; decimals?: number } };
              };
            };
          };
        };
        const accs = (tokens[i] as { value?: Acc[] } | null)?.value ?? [];
        let raw = 0n,
          dec = 6;
        for (const a of accs) {
          const t = a.account?.data?.parsed?.info?.tokenAmount;
          if (t?.amount !== undefined && /^\d+$/.test(t.amount))
            raw += BigInt(t.amount);
          if (typeof t?.decimals === "number") dec = t.decimals;
        }
        return { activo, monto: units(raw, dec) };
      }),
    ];
  }
  if (red === "tron") {
    const r = await getJson(f, `${SOURCES.tron}/${direccion}`);
    if (r.status !== 200) throw new Error(`trongrid ${r.status}`);
    const acc = (
      r.body as {
        data?: { balance?: number; trc20?: Record<string, string>[] }[];
      } | null
    )?.data?.[0];
    // A Tron address that never received anything is not activated yet: zero.
    const usdt = acc?.trc20?.find((t) => t[TRC20_USDT] !== undefined)?.[
      TRC20_USDT
    ];
    return [
      { activo: "TRX", monto: units(BigInt(acc?.balance ?? 0), 6) },
      {
        activo: "USDT",
        monto:
          usdt !== undefined && /^\d+$/.test(usdt) ? units(BigInt(usdt), 6) : 0,
      },
    ];
  }
  const r = await getJson(f, `${SOURCES.mempool}/address/${direccion}`);
  if (r.status !== 200) throw new Error(`mempool ${r.status}`);
  const s = (
    r.body as {
      chain_stats?: { funded_txo_sum: number; spent_txo_sum: number };
    }
  ).chain_stats;
  return [
    {
      activo: "BTC",
      monto: s === undefined ? 0 : (s.funded_txo_sum - s.spent_txo_sum) / 1e8,
    },
  ];
}

let priceCache:
  { at: number; clp: Record<string, number>; fuente: string } | undefined;

/** Answers the crypto routes, or `undefined` for any other path. */
export async function routeCripto(
  request: CriptoRequest,
  deps: CriptoDeps,
): Promise<CriptoResponse | undefined> {
  if (!(CRIPTO_PATHS as readonly string[]).includes(request.pathname))
    return undefined;
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  if ((await deps.addressFor(request.authorization)) === undefined)
    return refuse(401, "Unauthorized", "falta la sesión de Cuenta global");

  if (request.pathname === "/api/cuenta/precios" && request.method === "GET") {
    if (priceCache === undefined || now() - priceCache.at > PRICE_TTL_MS) {
      try {
        priceCache = { at: now(), ...(await fetchPrices(f)) };
      } catch {
        if (priceCache === undefined)
          return refuse(
            502,
            "Upstream",
            "no pude leer los precios; intenta en un rato",
          );
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        clp: priceCache.clp,
        at: new Date(priceCache.at).toISOString(),
        fuente: priceCache.fuente,
      },
    };
  }

  if (request.pathname === "/api/cuenta/cripto" && request.method === "POST") {
    const parsed = querySchema.safeParse(await request.body());
    if (!parsed.success)
      return refuse(
        400,
        "InvalidArguments",
        "falta la red o la dirección, o la cadena no es una de las EVM que leo",
      );
    const { red, direccion } = parsed.data;
    const cadena =
      red === "evm" ? (parsed.data.cadena ?? "ethereum") : undefined;
    const check = {
      stellar: (d: string) => StrKey.isValidEd25519PublicKey(d),
      evm: (d: string) => EVM.test(d),
      btc: (d: string) => BTC.test(d),
      solana: (d: string) => SOLANA.test(d),
      tron: (d: string) => TRON.test(d),
    };
    if (!check[red](direccion))
      return refuse(
        400,
        "InvalidArguments",
        "esa no es una dirección pública válida para esa red",
      );
    try {
      const saldos = await balancesOf(f, red, direccion, cadena);
      return {
        status: 200,
        body: {
          ok: true,
          red,
          ...(cadena ? { cadena } : {}),
          saldos,
          at: new Date(now()).toISOString(),
        },
      };
    } catch {
      return refuse(502, "Upstream", "la red no respondió; intenta en un rato");
    }
  }
  return refuse(
    405,
    "MethodNotAllowed",
    `${request.method} no se usa en ${request.pathname}`,
  );
}

/** For tests. */
export function resetPriceCache(): void {
  priceCache = undefined;
}
