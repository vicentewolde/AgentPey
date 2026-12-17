import { Keypair } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it } from "vitest";

import {
  CADENAS,
  PRICE_TTL_MS,
  SOURCES,
  TRC20_USDT,
  resetPriceCache,
  routeCripto,
  type CriptoDeps,
} from "./cuenta-cripto.js";

const RPCS = new Set<string>(Object.values(CADENAS).map((c) => c.rpc));

function fakeFetch(calls: string[], geckoDown = false): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.startsWith(`${SOURCES.horizon}/accounts/`)) {
      return url.endsWith("NOPE")
        ? json(404, {})
        : json(200, {
            balances: [
              { asset_type: "native", balance: "1.4611594" },
              {
                asset_type: "credit_alphanum4",
                asset_code: "USDC",
                balance: "10.0000000",
              },
            ],
          });
    }
    if (RPCS.has(url)) {
      const batch = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params: [{ to: string; data: string }];
      }[];
      expect(batch.map((c) => c.method)).toEqual([
        "eth_getBalance",
        "eth_call",
        "eth_call",
      ]);
      expect(batch[1]?.params[0].data).toBe(
        "0x70a08231000000000000000000000000de0b295669a9fd93d5f28d9ec85e40f4cb697bae",
      );
      // 1 native coin, 2.5 USDC (6 or 18 decimals on BSC), no USDT
      const bsc = url === CADENAS.bsc.rpc;
      return json(200, [
        { jsonrpc: "2.0", id: 2, result: "0x0" },
        { jsonrpc: "2.0", id: 0, result: "0xde0b6b3a7640000" },
        {
          jsonrpc: "2.0",
          id: 1,
          result: `0x${(bsc ? 2_500_000_000_000_000_000n : 2_500_000n).toString(16)}`,
        },
      ]);
    }
    if (url === SOURCES.solanaRpc) {
      const batch = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
      }[];
      expect(batch.map((c) => c.method)).toEqual([
        "getBalance",
        "getTokenAccountsByOwner",
        "getTokenAccountsByOwner",
      ]);
      const acc = (amount: string) => ({
        account: {
          data: { parsed: { info: { tokenAmount: { amount, decimals: 6 } } } },
        },
      });
      return json(200, [
        { jsonrpc: "2.0", id: 0, result: { value: 1_500_000_000 } },
        {
          jsonrpc: "2.0",
          id: 1,
          result: { value: [acc("1000000"), acc("250000")] },
        },
        { jsonrpc: "2.0", id: 2, result: { value: [] } },
      ]);
    }
    if (url.startsWith(`${SOURCES.tron}/`)) {
      return url.endsWith("TNew111111111111111111111111111111")
        ? json(200, { data: [], success: true })
        : json(200, {
            data: [
              {
                balance: 12_345_678,
                trc20: [
                  { TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj: "5" },
                  { [TRC20_USDT]: "42000000" },
                ],
              },
            ],
            success: true,
          });
    }
    if (url.startsWith(`${SOURCES.mempool}/address/`))
      return json(200, {
        chain_stats: { funded_txo_sum: 150_000_000, spent_txo_sum: 50_000_000 },
      });
    if (url === SOURCES.prices && geckoDown)
      return json(429, { status: { error_code: 429 } });
    if (url === SOURCES.pricesFallback)
      return json(200, {
        data: {
          currency: "USD",
          rates: {
            CLP: "1000",
            XLM: "8",
            ETH: "0.0005",
            BTC: "0.00002",
            USDC: "1",
            USDT: "1",
            SOL: "0.01",
            POL: "4",
            BNB: "0.002",
            TRX: "4",
          },
        },
      });
    if (url === SOURCES.prices)
      return json(200, {
        stellar: { clp: 126.5 },
        ethereum: { clp: 1_500_000 },
        bitcoin: { clp: 49_000_000 },
        "usd-coin": { clp: 1000 },
        tether: { clp: 999 },
        solana: { clp: 120_000 },
        "polygon-ecosystem-token": { clp: 300 },
        binancecoin: { clp: 600_000 },
        tron: { clp: 250 },
      });
    return json(500, {});
  }) as typeof fetch;
}

function setup(signedIn = true, geckoDown = false) {
  let clock = 1_000_000;
  const calls: string[] = [];
  const deps: CriptoDeps = {
    addressFor: async () => (signedIn ? "GWALLET" : undefined),
    fetch: fakeFetch(calls, geckoDown),
    now: () => clock,
  };
  const call = (method: string, pathname: string, body: unknown = {}) =>
    routeCripto(
      { method, pathname, authorization: "Bearer x", body: async () => body },
      deps,
    );
  return { call, calls, advance: (ms: number) => (clock += ms) };
}

describe("Cuenta global crypto view", () => {
  beforeEach(() => resetPriceCache());

  it("ignores other paths and needs a session", async () => {
    expect(await setup().call("GET", "/api/otra")).toBeUndefined();
    expect(
      (await setup(false).call("GET", "/api/cuenta/precios"))?.status,
    ).toBe(401);
  });

  it("reads balances of public addresses on each network", async () => {
    const { call } = setup();
    const g = Keypair.random().publicKey();
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "stellar",
          direccion: g,
        })
      )?.body.saldos,
    ).toEqual([
      { activo: "XLM", monto: 1.4611594 },
      { activo: "USDC", monto: 10 },
    ]);
    const evm = await call("POST", "/api/cuenta/cripto", {
      red: "evm",
      direccion: "0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe",
    });
    expect(evm?.body.cadena).toBe("ethereum");
    expect(evm?.body.saldos).toEqual([
      { activo: "ETH", monto: 1 },
      { activo: "USDC", monto: 2.5 },
      { activo: "USDT", monto: 0 },
    ]);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "btc",
          direccion: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        })
      )?.body.saldos,
    ).toEqual([{ activo: "BTC", monto: 1 }]);
  });

  it("reads the six EVM chains, Solana and Tron with their stablecoins", async () => {
    const { call, calls } = setup();
    const addr = "0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe";
    for (const [cadena, nativo] of [
      ["base", "ETH"],
      ["polygon", "POL"],
      ["arbitrum", "ETH"],
      ["optimism", "ETH"],
      ["bsc", "BNB"],
    ] as const) {
      const r = await call("POST", "/api/cuenta/cripto", {
        red: "evm",
        cadena,
        direccion: addr,
      });
      expect(r?.body).toMatchObject({ ok: true, red: "evm", cadena });
      expect(r?.body.saldos).toEqual([
        { activo: nativo, monto: 1 },
        { activo: "USDC", monto: 2.5 },
        { activo: "USDT", monto: 0 },
      ]);
      expect(calls.at(-1)).toBe(CADENAS[cadena].rpc);
    }
    const sol = await call("POST", "/api/cuenta/cripto", {
      red: "solana",
      direccion: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    });
    expect(sol?.body).toMatchObject({ ok: true, red: "solana" });
    expect(sol?.body.cadena).toBeUndefined();
    expect(sol?.body.saldos).toEqual([
      { activo: "SOL", monto: 1.5 },
      { activo: "USDC", monto: 1.25 },
      { activo: "USDT", monto: 0 },
    ]);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "tron",
          direccion: "TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7",
        })
      )?.body.saldos,
    ).toEqual([
      { activo: "TRX", monto: 12.345678 },
      { activo: "USDT", monto: 42 },
    ]);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "tron",
          direccion: "TNew111111111111111111111111111111",
        })
      )?.body.saldos,
    ).toEqual([
      { activo: "TRX", monto: 0 },
      { activo: "USDT", monto: 0 },
    ]);
  });

  it("refuses an unknown chain, or a chain outside EVM", async () => {
    const { call, calls } = setup();
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "evm",
          cadena: "fantom",
          direccion: "0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe",
        })
      )?.status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "solana",
          cadena: "base",
          direccion: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
        })
      )?.status,
    ).toBe(400);
    expect(calls).toEqual([]);
  });

  it("refuses invalid addresses before calling anyone", async () => {
    const { call, calls } = setup();
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "stellar",
          direccion: "GNOTAVALIDADDRESS00000000000",
        })
      )?.status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "evm",
          direccion: "0x123",
        })
      )?.status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "btc",
          direccion: "https://evil.example/aaaaaaaaaaaaaaaa",
        })
      )?.status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "solana",
          direccion: "0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl",
        })
      )?.status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/cuenta/cripto", {
          red: "tron",
          direccion: "T/../../evil/aaaaaaaaaaaaaaaaaaaaaaa",
        })
      )?.status,
    ).toBe(400);
    expect(calls).toEqual([]);
  });

  it("caches prices in CLP for ten minutes", async () => {
    const { call, calls, advance } = setup();
    const first = await call("GET", "/api/cuenta/precios");
    expect(first?.body.clp).toEqual({
      XLM: 126.5,
      ETH: 1_500_000,
      BTC: 49_000_000,
      USDC: 1000,
      USD: 1000,
      USDT: 999,
      SOL: 120_000,
      POL: 300,
      MATIC: 300,
      BNB: 600_000,
      TRX: 250,
    });
    await call("GET", "/api/cuenta/precios");
    expect(calls.filter((u) => u === SOURCES.prices).length).toBe(1);
    advance(PRICE_TTL_MS + 1);
    await call("GET", "/api/cuenta/precios");
    expect(calls.filter((u) => u === SOURCES.prices).length).toBe(2);
  });

  it("falls back to Coinbase when CoinGecko rate-limits the server", async () => {
    const { call } = setup(true, true);
    const r = await call("GET", "/api/cuenta/precios");
    expect(r?.status).toBe(200);
    expect(r?.body.fuente).toBe("Coinbase");
    expect(r?.body.clp).toEqual({
      USD: 1000,
      XLM: 125,
      ETH: 2_000_000,
      BTC: 50_000_000,
      USDC: 1000,
      USDT: 1000,
      SOL: 100_000,
      POL: 250,
      MATIC: 250,
      BNB: 500_000,
      TRX: 250,
    });
  });
});
