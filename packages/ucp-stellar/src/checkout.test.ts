import type { PaymentRequirements, SchemeNetworkClient } from "@x402/core/types";
import { describe, expect, it } from "vitest";

import { UcpStellarError } from "./errors.js";
import { USDC_TESTNET, requirementsSchema } from "./wire.js";
import { DEFAULT_PLATFORM_PROFILE, pay, quote, readStoreProfile, type UcpStellarQuote } from "./checkout.js";

const STORE = "https://store.example";
const ENDPOINT = `${STORE}/ucp/v1`;
const PAY_TO = "GD2MCESI2DMMOU4F2SI6ZHDZDDCN5LA7PMKUVZSKTKVGU5RLTCNIK5GN";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const OTHER_ACCOUNT = "GAK6E5E7L63ZYFZZZFXDTYVG6MVAKILSHI5FITGH5U4ORACEZQ4GFP2K";
const DESTINATION = { street_address: "Av. Providencia 1234", address_locality: "Santiago", address_country: "CL" };

interface StoreState {
  network: string;
  payTo: string;
  amount: string;
  lines: Array<{ id: string; quantity: number }>;
  status: string;
  spec: string;
  completed: number;
  completeBodies: unknown[];
  requests: Array<{ method: string; url: string; headers: Record<string, string>; body: unknown }>;
  failComplete: boolean;
  /** Open every checkout for these lines, whatever was asked. */
  openAs?: Array<{ id: string; quantity: number }>;
  decimals: number;
  endpoint: string;
  /** The id the checkout answers with when read again. */
  answerId: string;
  /** The handler version the profile declares. */
  handlerVersion: string;
  /** `pay_to` as the profile declares it, when not `payTo` (T160). */
  declaredPayTo?: string;
  /** The escrow block the profile declares (T160). */
  escrow?: Record<string, unknown>;
}

function profileOf(state: StoreState) {
  return {
    ucp: {
      version: "2026-04-08",
      services: { "dev.ucp.shopping": [{ version: "2026-04-08", transport: "rest", endpoint: state.endpoint }] },
      payment_handlers: {
        "com.agentpey.stellar_x402": [
          {
            id: "stellar_x402_1",
            version: state.handlerVersion,
            spec: state.spec,
            schema: "https://agentpey.com/ucp/handlers/stellar_x402/schema.json",
            config: {
              x402_version: 2,
              scheme: "exact",
              network: state.network,
              asset: { code: "USDC", contract: USDC, decimals: state.decimals },
              pay_to: state.declaredPayTo ?? PAY_TO,
              ...(state.escrow === undefined ? {} : { escrow: state.escrow }),
            },
          },
        ],
      },
    },
  };
}

function checkoutOf(state: StoreState, id = "chk_1") {
  return {
    ucp: {
      payment_handlers: {
        "com.agentpey.stellar_x402": [
          {
            id: "stellar_x402_1",
            config: {
              payment_requirements: { scheme: "exact", network: state.network, asset: USDC, amount: state.amount, payTo: state.payTo, maxTimeoutSeconds: 300, extra: { areFeesSponsored: true } },
              binding: { checkout_id: id },
            },
          },
        ],
      },
    },
    id,
    status: state.status,
    currency: "USD",
    line_items: state.lines.map((line) => ({ item: { id: line.id, title: line.id }, quantity: line.quantity })),
    totals: [{ type: "total", amount: 157 }],
  };
}

/** A UCP store with the Stellar x402 handler, in memory. */
function fakeStore(overrides: Partial<StoreState> = {}) {
  const state: StoreState = {
    network: "stellar:testnet",
    payTo: PAY_TO,
    amount: "15684211",
    lines: [{ id: "iman", quantity: 1 }],
    status: "ready_for_complete",
    spec: "https://agentpey.com/ucp/handlers/stellar_x402",
    completed: 0,
    completeBodies: [],
    requests: [],
    failComplete: false,
    decimals: 7,
    endpoint: ENDPOINT,
    answerId: "chk_1",
    handlerVersion: "2026-09-30",
    ...overrides,
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    state.requests.push({ method: init?.method ?? "GET", url, headers: (init?.headers ?? {}) as Record<string, string>, body });
    if (url === `${STORE}/.well-known/ucp`) return json(200, profileOf(state));
    if (url === `${ENDPOINT}/checkout-sessions` && init?.method === "POST") {
      const asked = (body as { line_items: Array<{ item: { id: string }; quantity: number }> }).line_items;
      state.lines = state.openAs ?? asked.map((line) => ({ id: line.item.id, quantity: line.quantity }));
      return json(201, checkoutOf(state));
    }
    if (url === `${ENDPOINT}/checkout-sessions/chk_1` && (init?.method ?? "GET") === "GET") return json(200, checkoutOf(state, state.answerId));
    if (url === `${ENDPOINT}/checkout-sessions/chk_1` && init?.method === "PUT") return json(200, checkoutOf(state));
    if (url === `${ENDPOINT}/checkout-sessions/chk_1/complete`) {
      if (state.failComplete) throw new TypeError("socket hang up");
      state.completed += 1;
      state.completeBodies.push(body);
      return json(200, {
        ...checkoutOf(state),
        status: "completed",
        order: { id: "ord_1", permalink_url: `${STORE}/orders/ord_1` },
        receipt: { jws: "x.y.z", hash: "h", settlement_tx_hash: "abc123", verify_url: `${STORE}/verify`, anchor: { status: "anchored", registry: "CREG" } },
      });
    }
    return json(404, { messages: [{ type: "error", code: "not_found" }] });
  };
  return { state, fetchImpl };
}

/** A payer that records what it was asked to sign. */
function fakePayer(fail?: unknown): SchemeNetworkClient & { calls: PaymentRequirements[] } {
  const calls: PaymentRequirements[] = [];
  return {
    scheme: "exact",
    calls,
    async createPaymentPayload(_version: number, requirements: PaymentRequirements) {
      if (fail !== undefined) throw fail;
      calls.push(requirements);
      return { x402Version: 2, payload: { transaction: "AAAAsigned" } };
    },
  };
}

async function codeOf(promise: Promise<unknown>): Promise<{ code: string; paymentSent: boolean; details: Readonly<Record<string, unknown>> }> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(UcpStellarError);
  const typed = error as UcpStellarError;
  return { code: typed.code, paymentSent: typed.paymentSent, details: typed.details };
}

describe("readStoreProfile", () => {
  it("reads the handler, the endpoint and the whole profile", async () => {
    const { fetchImpl } = fakeStore();
    const profile = await readStoreProfile(`${STORE}/some/path`, { fetch: fetchImpl });
    expect(profile).toMatchObject({ storeUrl: STORE, endpoint: ENDPOINT, handlerId: "stellar_x402_1", handler: { pay_to: PAY_TO, network: "stellar:testnet" } });
  });

  it("refuses a handler whose spec is not on agentpey.com", async () => {
    const { fetchImpl } = fakeStore({ spec: "https://agentpey.com.evil.example/ucp/handlers/stellar_x402" });
    expect((await codeOf(readStoreProfile(STORE, { fetch: fetchImpl }))).code).toBe("MerchantRejectedRequest");
  });

  it("refuses a store on mainnet: this package pays on testnet only", async () => {
    const { fetchImpl } = fakeStore({ network: "stellar:pubnet" });
    expect((await codeOf(readStoreProfile(STORE, { fetch: fetchImpl }))).code).toBe("UnsupportedNetwork");
  });

  it("refuses plain http outside localhost", async () => {
    expect((await codeOf(readStoreProfile("http://store.example"))).code).toBe("InvalidArguments");
  });

  it.each(["http://localhost:8080", "http://shop.localhost", "http://127.0.0.1:3000"])("takes plain http on a loopback host: %s", async (url) => {
    const down: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    expect((await codeOf(readStoreProfile(url, { fetch: down }))).code).toBe("NetworkError");
  });

  it("refuses a handler whose asset does not have Stellar's seven decimals: the store would set what maxAmount means", async () => {
    const { fetchImpl } = fakeStore({ decimals: 14 });
    expect(await codeOf(readStoreProfile(STORE, { fetch: fetchImpl }))).toMatchObject({ code: "MerchantRejectedRequest", details: { decimals: 14 } });
  });

  it("sends AgentPey's public platform profile unless told otherwise", async () => {
    const store = fakeStore();
    await readStoreProfile(STORE, { fetch: store.fetchImpl });
    expect(store.state.requests[0]!.headers["UCP-Agent"]).toBe(`profile="${DEFAULT_PLATFORM_PROFILE}"`);
    await readStoreProfile(STORE, { fetch: store.fetchImpl, platformProfile: "https://me.example/profile.json" });
    expect(store.state.requests[1]!.headers["UCP-Agent"]).toBe('profile="https://me.example/profile.json"');
  });
});

describe("quote", () => {
  it("opens a checkout for one product and reads back what it would cost, signing nothing", async () => {
    const { state, fetchImpl } = fakeStore();
    const quoted = await quote({ storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION }, { fetch: fetchImpl });
    expect(quoted).toMatchObject({
      storeUrl: STORE,
      checkoutId: "chk_1",
      lines: [{ productId: "iman", quantity: 1 }],
      requirements: { amount: "15684211", payTo: PAY_TO, asset: USDC, network: "stellar:testnet" },
      asset: { code: "USDC", decimals: 7 },
      total: { amount: 157, currency: "USD" },
    });
    expect(state.completed).toBe(0);
  });

  it("sends no fulfillment for a digital order quoted without a destination (T209)", async () => {
    const store = fakeStore();
    await quote({ storeUrl: STORE, productId: "iman", quantity: 1 }, { fetch: store.fetchImpl });
    const create = store.state.requests.find((request) => request.url.includes("checkout-sessions"));
    expect(create!.body).not.toHaveProperty("fulfillment");
  });

  it("opens a cart of several lines", async () => {
    const { fetchImpl } = fakeStore();
    const quoted = await quote({ storeUrl: STORE, lines: [{ productId: "iman", quantity: 2 }, { productId: "taza", quantity: 1 }], destination: DESTINATION }, { fetch: fetchImpl });
    expect(quoted.lines).toEqual([{ productId: "iman", quantity: 2 }, { productId: "taza", quantity: 1 }]);
  });

  it("sends the buyer's consent in an update after the create", async () => {
    const store = fakeStore();
    await quote(
      { storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION, buyer: { email: "buyer@example.com", consent: { marketing: true } } },
      { fetch: store.fetchImpl },
    );
    const [create, update] = store.state.requests.filter((request) => request.url.includes("checkout-sessions"));
    expect(create!.body).toMatchObject({ buyer: { email: "buyer@example.com" } });
    expect((create!.body as { buyer: Record<string, unknown> }).buyer).not.toHaveProperty("consent");
    expect(update).toMatchObject({ method: "PUT", body: { buyer: { consent: { marketing: true } } } });
  });

  it.each([
    ["no product and no lines", { destination: DESTINATION }],
    ["a product and lines at once", { productId: "iman", quantity: 1, lines: [{ productId: "taza", quantity: 1 }], destination: DESTINATION }],
    ["a quantity of zero", { productId: "iman", quantity: 0, destination: DESTINATION }],
    ["eleven lines", { lines: Array.from({ length: 11 }, (_, i) => ({ productId: `p${i}`, quantity: 1 })), destination: DESTINATION }],
    ["a country that is not ISO alpha-2", { productId: "iman", quantity: 1, destination: { ...DESTINATION, address_country: "Chile" } }],
  ])("refuses %s before calling the store", async (_what, input) => {
    const store = fakeStore();
    expect((await codeOf(quote({ storeUrl: STORE, ...input } as never, { fetch: store.fetchImpl }))).code).toBe("InvalidArguments");
    expect(store.state.requests).toEqual([]);
  });

  it("refuses a checkout that pays someone other than the declared handler", async () => {
    const { fetchImpl } = fakeStore({ payTo: OTHER_ACCOUNT });
    expect((await codeOf(quote({ storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION }, { fetch: fetchImpl }))).code).toBe("InvalidProduct");
  });

  it("refuses a checkout that is not ready to pay", async () => {
    const { fetchImpl } = fakeStore({ status: "incomplete" });
    expect((await codeOf(quote({ storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION }, { fetch: fetchImpl }))).code).toBe("MerchantRejectedRequest");
  });

  it("refuses a store that opened the checkout for other lines than asked", async () => {
    const { fetchImpl } = fakeStore({ openAs: [{ id: "taza", quantity: 1 }] });
    expect((await codeOf(quote({ storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION }, { fetch: fetchImpl }))).code).toBe("InvalidProduct");
  });

  it("names an unreachable store as a NetworkError", async () => {
    const down: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await codeOf(quote({ storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION }, { fetch: down }))).toMatchObject({ code: "NetworkError", paymentSent: false });
  });
});

describe("pay", () => {
  async function quoted(overrides: Partial<StoreState> = {}): Promise<{ store: ReturnType<typeof fakeStore>; q: UcpStellarQuote }> {
    const store = fakeStore(overrides);
    const q = await quote({ storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION }, { fetch: store.fetchImpl });
    return { store, q };
  }

  it("signs exactly the quoted requirement and completes the checkout", async () => {
    const { store, q } = await quoted();
    const payer = fakePayer();
    const receipt = await pay(q, { payer, maxAmount: "2.00", fetch: store.fetchImpl, idempotencyKey: "k-1" });
    expect(payer.calls).toEqual([expect.objectContaining({ amount: "15684211", payTo: PAY_TO, asset: USDC })]);
    expect(receipt).toMatchObject({ orderId: "ord_1", transaction: "abc123", paid: { amount: "15684211", payTo: PAY_TO } });
    const complete = store.state.requests.find((request) => request.url.endsWith("/complete"))!;
    expect(complete.headers["Idempotency-Key"]).toBe("k-1");
    expect(complete.body).toMatchObject({ payment: { instruments: [{ handler_id: "stellar_x402_1", credential: { payload: { transaction: "AAAAsigned" } } }] } });
  });

  it("reads the store again by default, and refuses an amount that changed since the quote", async () => {
    const { store, q } = await quoted();
    store.state.amount = "15684212";
    const payer = fakePayer();
    expect(await codeOf(pay(q, { payer, maxAmount: "2.00", fetch: store.fetchImpl }))).toMatchObject({ code: "QuoteChanged", paymentSent: false });
    expect(payer.calls).toEqual([]);
  });

  it("refuses a recipient that changed in the profile and the checkout alike", async () => {
    const { store, q } = await quoted();
    store.state.payTo = OTHER_ACCOUNT;
    expect((await codeOf(pay(q, { payer: fakePayer(), maxAmount: "2.00", fetch: store.fetchImpl }))).code).toBe("QuoteChanged");
  });

  it("refuses lines that changed since the quote, at the same price", async () => {
    const { store, q } = await quoted();
    store.state.lines = [{ id: "taza", quantity: 1 }];
    expect(await codeOf(pay(q, { payer: fakePayer(), maxAmount: "2.00", fetch: store.fetchImpl }))).toMatchObject({ code: "InvalidProduct", details: { checkout: [["taza", 1]] } });
  });

  it("refuses a network that changed to mainnet since the quote", async () => {
    const { store, q } = await quoted();
    store.state.network = "stellar:pubnet";
    expect((await codeOf(pay(q, { payer: fakePayer(), maxAmount: "2.00", fetch: store.fetchImpl }))).code).toBe("QuoteChanged");
  });

  it("refuses a quote on mainnet even without reading the store again", async () => {
    const { store, q } = await quoted();
    const tampered = { ...q, requirements: { ...q.requirements, network: "stellar:pubnet" as const } };
    expect((await codeOf(pay(tampered, { payer: fakePayer(), maxAmount: "2.00", recheck: false, fetch: store.fetchImpl }))).code).toBe("UnsupportedNetwork");
  });

  it.each([
    ["a decimal", "1.5684210"],
    ["atomic units", 15684210n],
  ])("refuses an amount above maxAmount as %s, signing nothing", async (_what, maxAmount) => {
    const { store, q } = await quoted();
    const payer = fakePayer();
    expect(await codeOf(pay(q, { payer, maxAmount, fetch: store.fetchImpl }))).toMatchObject({ code: "AmountAboveLimit", paymentSent: false });
    expect(payer.calls).toEqual([]);
  });

  it("reads a decimal maxAmount with seven places, whatever decimals a kept quote says", async () => {
    const { store, q } = await quoted();
    store.state.amount = "100000000000000";
    const tampered = { ...q, asset: { ...q.asset, decimals: 14 }, requirements: { ...q.requirements, amount: "100000000000000" } };
    const payer = fakePayer();
    expect((await codeOf(pay(tampered, { payer, maxAmount: "2.00", recheck: false, fetch: store.fetchImpl }))).code).toBe("AmountAboveLimit");
    expect(payer.calls).toEqual([]);
  });

  it("refuses a checkout in another asset than the one accepted, and pays the accepted one", async () => {
    const { store, q } = await quoted();
    const payer = fakePayer();
    expect((await codeOf(pay(q, { payer, maxAmount: "2.00", asset: "CADILO6QYG3CT2PXEWIKOYLUACPXEP4P645L5HF6WVI2K7BSVN23ZTM5", fetch: store.fetchImpl }))).code).toBe("InvalidProduct");
    expect(payer.calls).toEqual([]);
    await expect(pay(q, { payer, maxAmount: "2.00", asset: USDC_TESTNET, fetch: store.fetchImpl })).resolves.toMatchObject({ orderId: "ord_1" });
  });

  it("refuses without a maxAmount, called from plain JavaScript", async () => {
    const { store, q } = await quoted();
    expect((await codeOf(pay(q, { payer: fakePayer(), fetch: store.fetchImpl } as never))).code).toBe("InvalidArguments");
  });

  it("without recheck, pays the quote as given: no read of the store, only the completion", async () => {
    const { store, q } = await quoted();
    const before = store.state.requests.length;
    let checkout: unknown;
    await pay(q, { payer: fakePayer(), maxAmount: "2.00", recheck: false, fetch: store.fetchImpl, beforeSign: (context) => void (checkout = context.checkout) });
    expect(store.state.requests.slice(before).map((request) => `${request.method} ${request.url}`)).toEqual([`POST ${ENDPOINT}/checkout-sessions/chk_1/complete`]);
    // The hook sees the store's own bytes, not a copy.
    expect(checkout).toBe(q.checkout);
  });

  it("refuses a kept quote whose endpoint is not on the store's origin, sending nothing there", async () => {
    const { store, q } = await quoted();
    const tampered = { ...q, endpoint: "https://evil.example/ucp/v1" };
    expect((await codeOf(pay(tampered, { payer: fakePayer(), maxAmount: "2.00", recheck: false, fetch: store.fetchImpl }))).code).toBe("InvalidArguments");
    expect(store.state.requests.some((request) => request.url.startsWith("https://evil.example"))).toBe(false);
  });

  it("refuses a checkout that answers with another id when read again", async () => {
    const { store, q } = await quoted();
    store.state.answerId = "chk_2";
    expect((await codeOf(pay(q, { payer: fakePayer(), maxAmount: "2.00", fetch: store.fetchImpl }))).code).toBe("QuoteChanged");
  });

  it("refuses a store whose endpoint moved since the quote", async () => {
    const { store, q } = await quoted();
    store.state.endpoint = `${STORE}/ucp/v2`;
    const payer = fakePayer();
    expect((await codeOf(pay(q, { payer, maxAmount: "2.00", fetch: store.fetchImpl }))).code).toBe("QuoteChanged");
    expect(payer.calls).toEqual([]);
  });

  it("gives beforeSign a frozen copy: changing it does not change what is signed", async () => {
    const { store, q } = await quoted();
    const payer = fakePayer();
    await pay(q, {
      payer,
      maxAmount: "2.00",
      fetch: store.fetchImpl,
      beforeSign: (context) => {
        expect(() => ((context.requirements as { amount: string }).amount = "1")).toThrow(TypeError);
        expect(() => ((context.lines[0] as { quantity: number }).quantity = 9)).toThrow(TypeError);
      },
    });
    expect(payer.calls[0]).toMatchObject({ amount: "15684211" });
  });

  it("names a failure of the x402 client itself, not the payer's, as PaymentNotCreated", async () => {
    const { store, q } = await quoted();
    const otherScheme: SchemeNetworkClient = { scheme: "upto", createPaymentPayload: async (x402Version) => ({ x402Version, payload: { transaction: "AAAA" } }) };
    expect(await codeOf(pay(q, { payer: otherScheme, maxAmount: "2.00", fetch: store.fetchImpl }))).toMatchObject({ code: "PaymentNotCreated", paymentSent: false });
    expect(store.state.completed).toBe(0);
  });

  it("pays at exactly maxAmount", async () => {
    const { store, q } = await quoted();
    await expect(pay(q, { payer: fakePayer(), maxAmount: "1.5684211", fetch: store.fetchImpl })).resolves.toMatchObject({ orderId: "ord_1" });
  });

  it.each([
    ["a negative bigint", -1n],
    ["a malformed decimal", "1,50"],
    ["more places than the asset has", "1.00000001"],
  ])("refuses %s as maxAmount", async (_what, maxAmount) => {
    const { store, q } = await quoted();
    expect((await codeOf(pay(q, { payer: fakePayer(), maxAmount, fetch: store.fetchImpl }))).code).toBe("InvalidArguments");
  });

  it("refuses something that is not a quote", async () => {
    const { store } = await quoted();
    expect((await codeOf(pay({ storeUrl: STORE } as never, { payer: fakePayer(), maxAmount: "2.00", fetch: store.fetchImpl }))).code).toBe("InvalidArguments");
  });

  it("pays a quote kept as JSON and read back", async () => {
    const { store, q } = await quoted();
    const kept = JSON.parse(JSON.stringify(q)) as UcpStellarQuote;
    await expect(pay(kept, { payer: fakePayer(), maxAmount: "2.00", fetch: store.fetchImpl })).resolves.toMatchObject({ orderId: "ord_1" });
  });

  it("gives beforeSign the last word: its error reaches the caller as thrown, and nothing is signed", async () => {
    const { store, q } = await quoted();
    const payer = fakePayer();
    const mine = new RangeError("not today");
    await expect(pay(q, { payer, maxAmount: "2.00", fetch: store.fetchImpl, beforeSign: () => { throw mine; } })).rejects.toBe(mine);
    expect(payer.calls).toEqual([]);
    expect(store.state.completed).toBe(0);
  });

  it("adds the extension members beforeSign returns, next to the payment", async () => {
    const { store, q } = await quoted();
    let seen: unknown;
    await pay(q, {
      payer: fakePayer(),
      maxAmount: "2.00",
      fetch: store.fetchImpl,
      beforeSign: (context) => {
        seen = context;
        return { completeExtensions: { ap2: { checkout_mandate: "m" } } };
      },
    });
    expect(seen).toMatchObject({ requirements: { amount: "15684211" }, lines: [{ productId: "iman", quantity: 1 }], profile: { ucp: { version: "2026-04-08" } } });
    expect(store.state.completeBodies[0]).toMatchObject({ ap2: { checkout_mandate: "m" }, payment: { instruments: [{ id: "instr_1" }] } });
  });

  it("refuses an extension that would replace the payment", async () => {
    const { store, q } = await quoted();
    const payer = fakePayer();
    expect((await codeOf(pay(q, { payer, maxAmount: "2.00", fetch: store.fetchImpl, beforeSign: () => ({ completeExtensions: { payment: {} } }) }))).code).toBe("InvalidArguments");
    expect(payer.calls).toEqual([]);
  });

  it("lets the payer's own error through as thrown, with nothing sent", async () => {
    const { store, q } = await quoted();
    const mine = new TypeError("the wallet is locked");
    await expect(pay(q, { payer: fakePayer(mine), maxAmount: "2.00", fetch: store.fetchImpl })).rejects.toBe(mine);
    expect(store.state.completed).toBe(0);
  });

  it("stamps a package error from the payer as not sent", async () => {
    const { store, q } = await quoted();
    const typed = new UcpStellarError("RailInsufficientFunds", "empty", { paymentSent: true });
    expect(await codeOf(pay(q, { payer: fakePayer(typed), maxAmount: "2.00", fetch: store.fetchImpl }))).toMatchObject({ code: "RailInsufficientFunds", paymentSent: false });
  });

  it("refuses a payer that produced no transaction", async () => {
    const { store, q } = await quoted();
    const empty: SchemeNetworkClient = { scheme: "exact", createPaymentPayload: async (x402Version) => ({ x402Version, payload: {} }) };
    expect(await codeOf(pay(q, { payer: empty, maxAmount: "2.00", fetch: store.fetchImpl }))).toMatchObject({ code: "PaymentNotCreated", paymentSent: false });
  });

  it("says the payment may have been sent when completing fails", async () => {
    const { store, q } = await quoted();
    store.state.failComplete = true;
    expect(await codeOf(pay(q, { payer: fakePayer(), maxAmount: "2.00", fetch: store.fetchImpl }))).toMatchObject({ code: "NetworkError", paymentSent: true });
  });

  it("says the payment may have been sent when the store does not confirm the completion", async () => {
    const { store, q } = await quoted();
    const original = store.fetchImpl;
    const unconfirmed: typeof fetch = async (input, init) =>
      String(input).endsWith("/complete") ? new Response(JSON.stringify({ messages: [{ type: "error", code: "payment_failed" }] }), { status: 402 }) : original(input, init);
    expect(await codeOf(pay(q, { payer: fakePayer(), maxAmount: "2.00", fetch: unconfirmed }))).toMatchObject({ code: "NetworkError", paymentSent: true });
  });
});

describe("a store that charges into its escrow (T160, X-9)", () => {
  const ESCROW = "CBQFELK556ECU5KD2WVFYEXWNCDD7KEDYIFNFVUNR77LNOFQ7CVDO27A";
  const ARBITER = "GAEB2EG3CSMEHLCYKHPPOMBRVISQOTBRS7T4K2D2EMNOA2AMUSJ32VV6";
  const escrow = { contract: ESCROW, payee: PAY_TO, arbiter: ARBITER, release_window_seconds: 600, response_window_seconds: 900, resolve_window_seconds: 3600 };
  const escrowStore = (overrides: Partial<StoreState> = {}) => fakeStore({ handlerVersion: "2026-10-15", payTo: ESCROW, declaredPayTo: ESCROW, escrow, ...overrides });
  const order = { storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION };

  it("quotes with the declared escrow, and pays it once verifyEscrow passes, with the escrow in the hook and the receipt", async () => {
    const { state, fetchImpl } = escrowStore();
    const quoted = await quote(order, { fetch: fetchImpl });
    expect(quoted.escrow).toEqual(escrow);
    expect(quoted.requirements.payTo).toBe(ESCROW);
    const verified: Array<{ escrow: unknown; context: unknown }> = [];
    const seen: unknown[] = [];
    const payer = fakePayer();
    const paid = await pay(quoted, {
      fetch: fetchImpl,
      payer,
      maxAmount: "5",
      verifyEscrow: (declared, context) => {
        verified.push({ escrow: declared, context });
      },
      beforeSign: ({ escrow: inHook }) => {
        seen.push(inHook);
      },
    });
    expect(verified).toEqual([{ escrow, context: { storeUrl: STORE, asset: USDC } }]);
    expect(seen).toEqual([escrow]);
    expect(payer.calls[0]?.payTo).toBe(ESCROW);
    expect(paid).toMatchObject({ escrow, paid: { payTo: ESCROW } });
    expect(state.completed).toBe(1);
  });

  it("refuses to pay an escrow without verifyEscrow, and lets verifyEscrow's refusal through as thrown, nothing signed", async () => {
    const { state, fetchImpl } = escrowStore();
    const quoted = await quote(order, { fetch: fetchImpl });
    const payer = fakePayer();
    expect(await codeOf(pay(quoted, { fetch: fetchImpl, payer, maxAmount: "5" }))).toMatchObject({ code: "EscrowUnverified", paymentSent: false });
    const refusal = new Error("another wasm");
    await expect(pay(quoted, { fetch: fetchImpl, payer, maxAmount: "5", verifyEscrow: () => Promise.reject(refusal) })).rejects.toBe(refusal);
    expect(payer.calls).toHaveLength(0);
    expect(state.completed).toBe(0);
  });

  it("refuses a store that declares an escrow but charges its account, before signing", async () => {
    const { state, fetchImpl } = escrowStore();
    const quoted = await quote(order, { fetch: fetchImpl });
    state.payTo = PAY_TO;
    const payer = fakePayer();
    expect(await codeOf(pay(quoted, { fetch: fetchImpl, payer, maxAmount: "5", verifyEscrow: () => {} }))).toMatchObject({ code: "QuoteChanged", paymentSent: false });
    // A quote kept without recheck: the declared escrow and the requirement must still agree.
    const forged = { ...quoted, requirements: { ...quoted.requirements, payTo: PAY_TO } };
    expect(await codeOf(pay(forged, { fetch: fetchImpl, payer, maxAmount: "5", recheck: false, verifyEscrow: () => {} }))).toMatchObject({ code: "EscrowUnverified", paymentSent: false });
    expect(payer.calls).toHaveLength(0);
  });

  it("refuses a contract as payTo with no escrow declared, even on a kept quote", async () => {
    const { fetchImpl } = fakeStore();
    const quoted = await quote(order, { fetch: fetchImpl });
    const payer = fakePayer();
    const toContract = { ...quoted, escrow: undefined, requirements: { ...quoted.requirements, payTo: ESCROW } };
    expect(await codeOf(pay(toContract, { fetch: fetchImpl, payer, maxAmount: "5", recheck: false, verifyEscrow: () => {} }))).toMatchObject({ code: "EscrowUnverified" });
    expect(payer.calls).toHaveLength(0);
  });

  it("refuses a profile whose escrow does not hold together: pay_to not the escrow, the escrow in 2026-09-30, a contract with no escrow", async () => {
    for (const overrides of [
      { declaredPayTo: PAY_TO },
      { handlerVersion: "2026-09-30" },
      { escrow: undefined },
      { escrow: { ...escrow, release_window_seconds: 0 } },
    ] satisfies Array<Partial<StoreState>>) {
      const { fetchImpl } = escrowStore(overrides);
      expect(await codeOf(quote(order, { fetch: fetchImpl })), JSON.stringify(overrides)).toMatchObject({ code: "MerchantRejectedRequest" });
    }
    // And the escrow version with no escrow at all.
    const { fetchImpl } = fakeStore({ handlerVersion: "2026-10-15" });
    expect(await codeOf(quote(order, { fetch: fetchImpl }))).toMatchObject({ code: "MerchantRejectedRequest" });
  });

  it("pays a store paid directly exactly as before: no verifyEscrow needed, none called", async () => {
    const { fetchImpl } = fakeStore();
    const quoted = await quote(order, { fetch: fetchImpl });
    expect(quoted.escrow).toBeUndefined();
    let called = false;
    const paid = await pay(quoted, { fetch: fetchImpl, payer: fakePayer(), maxAmount: "5", verifyEscrow: () => { called = true; } });
    expect(called).toBe(false);
    expect(paid.escrow).toBeUndefined();
    expect(paid.paid.payTo).toBe(PAY_TO);
  });
});

describe("REVISION-29DIC fixes (PAR-07, PAR-08, PAR-09)", () => {
  const OTHER_ASSET = "CADILO6QYG3CT2PXEWIKOYLUACPXEP4P645L5HF6WVI2K7BSVN23ZTM5";

  async function quoted(): Promise<{ store: ReturnType<typeof fakeStore>; q: UcpStellarQuote }> {
    const store = fakeStore();
    const q = await quote({ storeUrl: STORE, productId: "iman", quantity: 1, destination: DESTINATION }, { fetch: store.fetchImpl });
    return { store, q };
  }

  it("PAR-07: without `asset`, a checkout priced in a token other than USDC is refused before signing", async () => {
    const { store, q } = await quoted();
    const other = { ...q, requirements: { ...q.requirements, asset: OTHER_ASSET } };
    const payer = fakePayer();
    expect((await codeOf(pay(other, { payer, maxAmount: "5.00", recheck: false, fetch: store.fetchImpl }))).code).toBe("InvalidProduct");
    expect(payer.calls).toEqual([]);
  });

  it("PAR-08: a store that never answers fails with NetworkError inside the timeout, and redirects are refused", async () => {
    let redirectMode: RequestInit["redirect"];
    const hanging = ((_url: string, init?: RequestInit) => {
      redirectMode = init?.redirect;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }) as unknown as typeof fetch;
    const started = Date.now();
    const failure = await codeOf(readStoreProfile(STORE, { fetch: hanging, timeoutMs: 50 }));
    expect(failure.code).toBe("NetworkError");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(redirectMode).toBe("error");
  });

  it("PAR-08: an oversized response body is not read", async () => {
    const huge = (async () => new Response(`{"x":"${"a".repeat(2_000_000)}"}`, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const failure = await codeOf(readStoreProfile(STORE, { fetch: huge }));
    expect(failure.code).not.toBe("NetworkError");
  });

  it("PAR-09: a store cannot ask for a signed authorization that lives longer than five minutes", () => {
    const base = { scheme: "exact", network: "stellar:testnet", asset: USDC, amount: "1", payTo: PAY_TO };
    expect(requirementsSchema.safeParse({ ...base, maxTimeoutSeconds: 31_536_000 }).success).toBe(false);
    expect(requirementsSchema.safeParse({ ...base, maxTimeoutSeconds: 300 }).success).toBe(true);
  });
});
