/**
 * REVISION-29DIC, MCP side. Rails and ledgers are built the way `createAccountShopper` (runtime.ts) builds them,
 * with no network.
 *
 *  - COR-02 (expiry half): `pay` hands the Mandate loaded at boot to `authorise`; a Mandate that ends between
 *    `quote` and `pay` is still honoured. (The revocation half needs a full UCP store fake around `Shopper.pay`;
 *    it is NOT-TESTABLE in-process here and is reported as confirmed by reading `shopper.ts`.)
 *  - COR-03: the MCP's daily spend ledger is in memory, so the day's total does not survive a restart.
 */
import { readFileSync } from "node:fs";

import { stellarAddressToDid, type Scope } from "@agentpass/core";
import { createInMemorySpendLedger, createLocalPolicyRail, MOCK_VENUE_ID, USDC_TESTNET, type PurchaseIntent } from "@agentpey/agent";
import { createMandate } from "@agentpey/mandate";
import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const principal = Keypair.random();
const agent = Keypair.random();
const PRINCIPAL_DID = stellarAddressToDid(principal.publicKey(), "testnet");
const AGENT_DID = stellarAddressToDid(agent.publicKey(), "testnet");
const REGISTRY = "CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F";

const T0 = new Date("2026-10-01T12:00:00.000Z");

const scope: Scope = {
  actions: ["catalog:read", "intent:create"],
  venues: [MOCK_VENUE_ID],
  assets: [USDC_TESTNET],
  limits: { perTx: "50.00", perDay: "100.00", currency: "USDC" },
};

function mandateEndingAt(validUntil: string) {
  return createMandate({ principal: PRINCIPAL_DID, agent: AGENT_DID, grant: scope, registry: REGISTRY, validFrom: "2026-09-01T00:00:00.000Z", validUntil });
}

let counter = 0;
function intent(amount: string, issuedAt: Date = T0): PurchaseIntent {
  counter += 1;
  return {
    type: ["AgentPayIntent", "PurchaseIntent"],
    intentId: `8b0851b3-94e9-45b0-ba36-${String(counter).padStart(12, "0")}`,
    issuedAt: issuedAt.toISOString(),
    expiresAt: new Date(issuedAt.getTime() + 15 * 60_000).toISOString(),
    agent: AGENT_DID,
    principal: PRINCIPAL_DID,
    credential: { hash: "a".repeat(64), registry: REGISTRY },
    venue: MOCK_VENUE_ID,
    purchase: { productId: "p", quantity: 1, unitAmount: amount, totalAmount: amount, asset: USDC_TESTNET },
    authorisation: { perTx: "50.00", currency: "USDC" },
  } as PurchaseIntent;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("REVISION-29DIC COR-02 (expiry half): the Mandate is not re-evaluated against the clock at pay time", () => {
  it("baseline: inside the window the MCP-style rail (default clock) authorises", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger() });

    const decision = await rail.authorise({ intent: intent("10.00"), scope, mandate: mandateEndingAt("2026-10-01T12:05:00.000Z") });

    expect(decision.authorised).toBe(true);
  });

  it.fails("a Mandate that ended between `quote` and `pay` must not authorise the payment (REVISION-29DIC COR-02)", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger() });
    const mandate = mandateEndingAt("2026-10-01T12:05:00.000Z");
    const signedAtQuote = intent("10.00");

    // `pay` runs 8 minutes later (a quote lives up to 10): the Mandate ended 3 minutes ago.
    vi.setSystemTime(new Date("2026-10-01T12:08:00.000Z"));
    const decision = await rail.authorise({ intent: signedAtQuote, scope, mandate });

    expect(decision.authorised).toBe(false);
  });
});

describe("REVISION-29DIC COR-03: the MCP's daily spend ledger is in memory", () => {
  /** What a redeploy does to the MCP: a new process builds a new ledger and a new rail. */
  function boot() {
    const ledger = createInMemorySpendLedger();
    return { ledger, rail: createLocalPolicyRail({ ledger }) };
  }
  const mandate = mandateEndingAt("2099-01-01T00:00:00.000Z");

  it("within one process the day's budget is enforced", async () => {
    const { rail } = boot();

    expect((await rail.authorise({ intent: intent("50.00"), scope, mandate })).authorised).toBe(true);
    expect((await rail.authorise({ intent: intent("50.00"), scope, mandate })).authorised).toBe(true);
    expect((await rail.authorise({ intent: intent("1.00"), scope, mandate })).authorised).toBe(false);
  });

  it("CONFIRMED (characterisation): after a restart the same day's budget is available again", async () => {
    const first = boot();
    await first.rail.authorise({ intent: intent("50.00"), scope, mandate });
    await first.rail.authorise({ intent: intent("50.00"), scope, mandate });

    const second = boot();

    expect((await second.rail.authorise({ intent: intent("50.00"), scope, mandate })).authorised).toBe(true);
    expect(await second.ledger.spentOn(AGENT_DID, "USDC", T0)).toBe("50.0000000");
  });

  it.fails("the day's spend must survive a restart of the MCP (REVISION-29DIC COR-03)", async () => {
    const first = boot();
    await first.rail.authorise({ intent: intent("50.00"), scope, mandate });
    await first.rail.authorise({ intent: intent("50.00"), scope, mandate });

    const second = boot();

    expect((await second.rail.authorise({ intent: intent("50.00"), scope, mandate })).authorised).toBe(false);
  });

  it("CONFIRMED by reading the wiring: runtime.ts builds the shopper's ledger with createInMemorySpendLedger", () => {
    const source = readFileSync(new URL("./runtime.ts", import.meta.url), "utf8");

    expect(source).toMatch(/const ledger = createInMemorySpendLedger\(\)/);
  });
});
