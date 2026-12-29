import { Keypair } from "@stellar/stellar-sdk";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { USDC_TESTNET_ADDRESS, STELLAR_TESTNET_CAIP2 } from "@x402/stellar";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";

// The real facilitator would settle on Stellar testnet. This replaces only the
// network edge: verify always passes and every settle reports the SAME transaction.
vi.mock("@x402/core/facilitator", () => ({
  x402Facilitator: class {
    register(): this {
      return this;
    }
    async verify(): Promise<{ isValid: boolean }> {
      return { isValid: true };
    }
    async settle(): Promise<{ success: boolean; transaction: string; network: string; payer: string; amount: string }> {
      return { success: true, transaction: "tx-same-settlement", network: STELLAR_TESTNET_CAIP2, payer: "GPAYER", amount: "1000000" };
    }
  },
}));

const { createSignalDeskServer } = await import("./merchant.js");
const { createMemoryStore } = await import("./store.js");
import type { SignalDeskStore } from "./store.js";

const MERCHANT = Keypair.random();
const ACCOUNT = Keypair.random().publicKey();

function paymentHeader(url: string): string {
  return encodePaymentSignatureHeader({
    x402Version: 2,
    resource: { url },
    accepted: {
      scheme: "exact",
      network: STELLAR_TESTNET_CAIP2,
      asset: USDC_TESTNET_ADDRESS,
      amount: "1000000",
      payTo: MERCHANT.publicKey(),
      maxTimeoutSeconds: 60,
      extra: { areFeesSponsored: true },
    },
    payload: { transaction: "AAAA" },
  } as never);
}

async function boot(store: SignalDeskStore) {
  const server = createSignalDeskServer(
    { merchantPayTo: MERCHANT.publicKey(), merchantSecret: MERCHANT.secret(), facilitatorSecret: Keypair.random().secret(), port: 0 },
    { store },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const url = `${baseUrl}/api/x402/ai-credits?account=${ACCOUNT}`;
  return {
    server,
    baseUrl,
    buy: () => fetch(url, { headers: { "payment-signature": paymentHeader(url) } }),
  };
}

const servers: { close: (cb: () => void) => unknown }[] = [];
afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe("WEB-21: credits are granted once per settled payment", () => {
  // REVISION-29DIC WEB-21: deliver() grants credits before recordDelivery, so concurrent requests with one tx both grant.
  it.fails("two concurrent requests with the same payment tx grant credits once (REVISION-29DIC WEB-21)", async () => {
    // A real database answers the lookup after an I/O round trip; model that latency so the two requests overlap.
    const inner = createMemoryStore();
    const io = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
    const store: SignalDeskStore = {
      ...inner,
      async findDeliveryByPayment(paymentTx) {
        await io();
        return inner.findDeliveryByPayment(paymentTx);
      },
      async grantCredits(account, amount) {
        await io();
        return inner.grantCredits(account, amount);
      },
      async recordDelivery(paymentTx, record) {
        await io();
        return inner.recordDelivery(paymentTx, record);
      },
    };
    const app = await boot(store);
    servers.push(app.server);

    const [a, b] = await Promise.all([app.buy(), app.buy()]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);

    const once = ((await (await fetch(`${app.baseUrl}/api/credits?account=${ACCOUNT}`)).json()) as { balance: number }).balance;
    const single = await (async () => {
      const fresh = createMemoryStore();
      const solo = await boot(fresh);
      servers.push(solo.server);
      await solo.buy();
      return fresh.readCredits(ACCOUNT);
    })();
    expect(once).toBe(single);
  });

  // REVISION-29DIC WEB-21: if recordDelivery fails, the credits were already granted and a retry grants again.
  it.fails("a failed recordDelivery does not leave credits granted (REVISION-29DIC WEB-21)", async () => {
    const inner = createMemoryStore();
    let failNext = true;
    const store: SignalDeskStore = {
      ...inner,
      async recordDelivery(paymentTx, record) {
        if (failNext) {
          failNext = false;
          throw new Error("simulated storage failure");
        }
        return inner.recordDelivery(paymentTx, record);
      },
    };
    const app = await boot(store);
    servers.push(app.server);

    const first = await app.buy();
    expect(first.status).toBe(500);
    expect(await inner.readCredits(ACCOUNT)).toBe(0);
  });

  it("a sequential retry of an already delivered payment replays the delivery and does not grant again", async () => {
    const store = createMemoryStore();
    const app = await boot(store);
    servers.push(app.server);

    const first = await app.buy();
    const granted = await store.readCredits(ACCOUNT);
    const second = await app.buy();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { replayed?: boolean }).replayed).toBe(true);
    expect(await store.readCredits(ACCOUNT)).toBe(granted);
    expect(granted).toBeGreaterThan(0);
  });
});
