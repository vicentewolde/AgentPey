import { Keypair } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it } from "vitest";

import { PRICE_TTL_MS, SOURCES, resetPriceCache, routeCripto, type CriptoDeps } from "./cuenta-cripto.js";

function fakeFetch(calls: string[], geckoDown = false): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith(`${SOURCES.horizon}/accounts/`)) {
      return url.endsWith("NOPE") ? json(404, {}) : json(200, { balances: [{ asset_type: "native", balance: "1.4611594" }, { asset_type: "credit_alphanum4", asset_code: "USDC", balance: "10.0000000" }] });
    }
    if (url === SOURCES.evmRpc) {
      expect(JSON.parse(String(init?.body)).method).toBe("eth_getBalance");
      return json(200, { jsonrpc: "2.0", id: 1, result: "0xde0b6b3a7640000" }); // 1 ETH
    }
    if (url.startsWith(`${SOURCES.mempool}/address/`)) return json(200, { chain_stats: { funded_txo_sum: 150_000_000, spent_txo_sum: 50_000_000 } });
    if (url === SOURCES.prices && geckoDown) return json(429, { status: { error_code: 429 } });
    if (url === SOURCES.pricesFallback) return json(200, { data: { currency: "USD", rates: { CLP: "1000", XLM: "8", ETH: "0.0005", BTC: "0.00002", USDC: "1" } } });
    if (url === SOURCES.prices) return json(200, { stellar: { clp: 126.5 }, ethereum: { clp: 1_500_000 }, bitcoin: { clp: 49_000_000 }, "usd-coin": { clp: 1000 } });
    return json(500, {});
  }) as typeof fetch;
}

function setup(signedIn = true, geckoDown = false) {
  let clock = 1_000_000;
  const calls: string[] = [];
  const deps: CriptoDeps = { addressFor: async () => (signedIn ? "GWALLET" : undefined), fetch: fakeFetch(calls, geckoDown), now: () => clock };
  const call = (method: string, pathname: string, body: unknown = {}) => routeCripto({ method, pathname, authorization: "Bearer x", body: async () => body }, deps);
  return { call, calls, advance: (ms: number) => (clock += ms) };
}

describe("Cuenta global crypto view", () => {
  beforeEach(() => resetPriceCache());

  it("ignores other paths and needs a session", async () => {
    expect(await setup().call("GET", "/api/otra")).toBeUndefined();
    expect((await setup(false).call("GET", "/api/cuenta/precios"))?.status).toBe(401);
  });

  it("reads balances of public addresses on each network", async () => {
    const { call } = setup();
    const g = Keypair.random().publicKey();
    expect((await call("POST", "/api/cuenta/cripto", { red: "stellar", direccion: g }))?.body.saldos).toEqual([{ activo: "XLM", monto: 1.4611594 }, { activo: "USDC", monto: 10 }]);
    expect((await call("POST", "/api/cuenta/cripto", { red: "evm", direccion: "0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe" }))?.body.saldos).toEqual([{ activo: "ETH", monto: 1 }]);
    expect((await call("POST", "/api/cuenta/cripto", { red: "btc", direccion: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh" }))?.body.saldos).toEqual([{ activo: "BTC", monto: 1 }]);
  });

  it("refuses invalid addresses before calling anyone", async () => {
    const { call, calls } = setup();
    expect((await call("POST", "/api/cuenta/cripto", { red: "stellar", direccion: "GNOTAVALIDADDRESS00000000000" }))?.status).toBe(400);
    expect((await call("POST", "/api/cuenta/cripto", { red: "evm", direccion: "0x123" }))?.status).toBe(400);
    expect((await call("POST", "/api/cuenta/cripto", { red: "btc", direccion: "https://evil.example/aaaaaaaaaaaaaaaa" }))?.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("caches prices in CLP for ten minutes", async () => {
    const { call, calls, advance } = setup();
    const first = await call("GET", "/api/cuenta/precios");
    expect(first?.body.clp).toEqual({ XLM: 126.5, ETH: 1_500_000, BTC: 49_000_000, USDC: 1000, USD: 1000 });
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
    expect(r?.body.clp).toEqual({ USD: 1000, XLM: 125, ETH: 2_000_000, BTC: 50_000_000, USDC: 1000 });
  });
});
