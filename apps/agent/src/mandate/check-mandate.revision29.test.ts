/**
 * REVISION-29DIC regression guards for the authorisation core, plus dynamic
 * checks of findings COR-01, COR-03 (rail side), COR-07 and COR-09
 * (`docs/revision-29dic/nucleo-mcp.md`).
 *
 * The review found no B-25 style bypass in `checkMandate` / `checkScope` /
 * `checkDailyLimit`. The first half of this file locks that in. The second half
 * executes the findings: a finding that is real is written as `it.fails(...)`
 * asserting the CORRECT behaviour, so the day somebody fixes it the test starts
 * "failing" and must be flipped to a normal `it`.
 *
 * No network, fresh keypairs only.
 */
import { AgentPassError, hasErrorCode, stellarAddressToDid, type Scope } from "@agentpass/core";
import { createMandate, type AgentPayMandate, type MandateGrant } from "@agentpey/mandate";
import { Keypair } from "@stellar/stellar-sdk/base";
import { describe, expect, it } from "vitest";

import { makeVenueId } from "../catalog/ids.js";
import { EURC_MOCK, MOCK_VENUE_ID, USDC_TESTNET } from "../catalog/mock.js";
import { purchaseIntentSchema, type PurchaseIntent } from "../intent/intent.js";
import { checkDailyLimit } from "../ledger/check-daily-limit.js";
import { createInMemorySpendLedger } from "../ledger/spend-ledger.js";
import { createLocalPolicyRail, policyRailError } from "../policy/policy-rail.js";
import { reconcileTerms, type PaymentTerms } from "../policy/terms.js";
import { checkScope } from "../scope/scope.js";
import { checkMandate, mandateCheckError } from "./check-mandate.js";

const principal = Keypair.random();
const agent = Keypair.random();
const stranger = Keypair.random();

const PRINCIPAL_DID = stellarAddressToDid(principal.publicKey(), "testnet");
const AGENT_DID = stellarAddressToDid(agent.publicKey(), "testnet");
const STRANGER_DID = stellarAddressToDid(stranger.publicKey(), "testnet");

const REGISTRY = "CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F";
const OTHER_VENUE = makeVenueId("otro-bazaar", REGISTRY);

const VALID_FROM = "2026-09-01T00:00:00.000Z";
const VALID_UNTIL = "2026-12-01T00:00:00.000Z";
const NOON = new Date("2026-10-01T12:00:00.000Z");

function grantFor(overrides: Partial<MandateGrant> = {}): MandateGrant {
  return {
    actions: ["catalog:read", "intent:create"],
    venues: [MOCK_VENUE_ID],
    assets: [USDC_TESTNET],
    limits: { perTx: "50.00", perDay: "200.00", currency: "USDC" },
    ...overrides,
  };
}

function scopeFor(overrides: Partial<Scope> = {}): Scope {
  return {
    actions: ["catalog:read", "intent:create"],
    venues: [MOCK_VENUE_ID],
    assets: [USDC_TESTNET],
    limits: { perTx: "50.00", perDay: "200.00", currency: "USDC" },
    ...overrides,
  };
}

function mandateFor(
  grant: Partial<MandateGrant> = {},
  window: { validFrom?: string; validUntil?: string } = {},
): AgentPayMandate {
  return createMandate({
    principal: PRINCIPAL_DID,
    agent: AGENT_DID,
    grant: grantFor(grant),
    registry: REGISTRY,
    validFrom: window.validFrom ?? VALID_FROM,
    validUntil: window.validUntil ?? VALID_UNTIL,
  });
}

let nextIntent = 0;

function singlePurchase(unitAmount: string, quantity = 1, asset: string = USDC_TESTNET): PurchaseIntent["purchase"] {
  return { productId: "mate-calabaza", quantity, unitAmount, totalAmount: unitAmount, asset } as PurchaseIntent["purchase"];
}

function intentFor(overrides: Partial<PurchaseIntent> = {}): PurchaseIntent {
  nextIntent += 1;
  return {
    type: ["AgentPayIntent", "PurchaseIntent"],
    intentId: `8b0851b3-94e9-45b0-ba36-${String(nextIntent).padStart(12, "0")}`,
    issuedAt: "2026-10-01T00:00:00.000Z",
    expiresAt: "2026-10-01T00:15:00.000Z",
    agent: AGENT_DID,
    principal: PRINCIPAL_DID,
    credential: { hash: "a".repeat(64), registry: REGISTRY },
    venue: MOCK_VENUE_ID,
    purchase: singlePurchase("18.50"),
    authorisation: { perTx: "50.00", currency: "USDC" },
    ...overrides,
  };
}

function termsFor(intent: PurchaseIntent, overrides: Partial<PaymentTerms> = {}): PaymentTerms {
  return { venue: intent.venue, asset: intent.purchase.asset, amount: "18.50", ...overrides };
}

describe("REVISION-29DIC guard: checkMandate perTx boundary (table)", () => {
  it.each([
    ["exactly perTx", "50.00", 1, true],
    ["one atomic unit under perTx", "49.9999999", 1, true],
    ["one atomic unit over perTx (perTx + 1n)", "50.0000001", 1, false],
    ["quantity pushes a cheap unit over perTx", "25.0000001", 2, false],
    ["quantity lands exactly on perTx", "25.00", 2, true],
    ["a float-hostile product that lands exactly on perTx", "0.1", 500, true],
    ["a float-hostile product one unit over", "0.1000001", 500, false],
  ])("%s", (_label, unitAmount, quantity, allowed) => {
    const decision = checkMandate(mandateFor(), intentFor({ purchase: singlePurchase(unitAmount, quantity) }));

    expect(decision.allowed).toBe(allowed);
    if (!decision.allowed) expect(decision.code).toBe("MandateAmountExceeded");
  });

  it("refuses a bigint-sized total without losing precision (a Number would round it back under the limit)", () => {
    // 2^53 + 1 atomic units: not representable as a double.
    const limit = "900719925.4740993";
    const over = "900719925.4740994";
    const mandate = mandateFor({ limits: { perTx: limit, perDay: "999999999999.0", currency: "USDC" } });

    expect(checkMandate(mandate, intentFor({ purchase: singlePurchase(limit) })).allowed).toBe(true);
    const refused = checkMandate(mandate, intentFor({ purchase: singlePurchase(over) }));
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) expect(refused.code).toBe("MandateAmountExceeded");
  });

  it("refuses an absurdly large unit price and an absurdly large quantity", () => {
    const huge = checkMandate(mandateFor(), intentFor({ purchase: singlePurchase("99999999999999999999.9999999") }));
    expect(huge.allowed).toBe(false);

    const many = checkMandate(mandateFor(), intentFor({ purchase: singlePurchase("1.00", Number.MAX_SAFE_INTEGER) }));
    expect(many.allowed).toBe(false);
  });

  it("refuses a cart whose lines sum past perTx even though every line is under it", () => {
    const cart = {
      lines: [
        { productId: "a", quantity: 1, unitAmount: "30.00" },
        { productId: "b", quantity: 1, unitAmount: "30.00" },
      ],
      totalAmount: "60.00",
      asset: USDC_TESTNET,
    } as PurchaseIntent["purchase"];
    const decision = checkMandate(mandateFor(), intentFor({ purchase: cart }));

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("MandateAmountExceeded");
  });

  it("derives the total from price x quantity, never from the agent-written totalAmount", () => {
    const lying = { productId: "x", quantity: 1, unitAmount: "80.00", totalAmount: "1.00", asset: USDC_TESTNET } as PurchaseIntent["purchase"];
    const decision = checkMandate(mandateFor(), intentFor({ purchase: lying }));

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("MandateAmountExceeded");
  });
});

describe("REVISION-29DIC guard: zero and negative amounts", () => {
  it.each([
    ["negative unit price", "-1.00", 1],
    ["negative tiny unit price", "-0.0000001", 1],
    ["negative quantity", "10.00", -1],
    ["fractional quantity", "10.00", 1.5],
    ["non-finite quantity", "10.00", Number.POSITIVE_INFINITY],
    ["NaN quantity", "10.00", Number.NaN],
    ["unsafe-integer quantity", "10.00", Number.MAX_SAFE_INTEGER + 2],
    ["more than seven decimals", "1.00000001", 1],
    ["scientific notation", "1e2", 1],
    ["padded with whitespace", " 10.00", 1],
  ])("checkMandate throws a typed InvalidAmount for %s instead of deciding on it", (_label, unitAmount, quantity) => {
    const intent = intentFor({ purchase: singlePurchase(unitAmount, quantity) });

    expect(() => checkMandate(mandateFor(), intent)).toThrow(AgentPassError);
    try {
      checkMandate(mandateFor(), intent);
      expect.unreachable("expected InvalidAmount");
    } catch (error) {
      expect(hasErrorCode(error, "InvalidAmount")).toBe(true);
    }
  });

  it.each([
    ["negative unit price", "-1.00", 1],
    ["zero quantity", "10.00", 0],
    ["negative quantity", "10.00", -3],
  ])("the intent schema refuses %s before any decision can read it", (_label, unitAmount, quantity) => {
    const parsed = purchaseIntentSchema.safeParse(intentFor({ purchase: singlePurchase(unitAmount, quantity) }));

    expect(parsed.success).toBe(false);
  });

  it("checkScope and checkDailyLimit also refuse a negative amount with InvalidAmount", () => {
    expect(() =>
      checkScope(scopeFor(), { venue: MOCK_VENUE_ID, asset: USDC_TESTNET, unitAmount: "-5.00", quantity: 1 }),
    ).toThrow(expect.objectContaining({ code: "InvalidAmount" }));
    expect(() => checkDailyLimit("200.00", "0", "-5.00", "ScopeDailyLimitExceeded")).toThrow(
      expect.objectContaining({ code: "InvalidAmount" }),
    );
    expect(() => checkDailyLimit("200.00", "-100.00", "1.00", "ScopeDailyLimitExceeded")).toThrow(
      expect.objectContaining({ code: "InvalidAmount" }),
    );
  });

  it("a zero-priced purchase moves no money and counts nothing against the day (characterisation, not a bypass)", async () => {
    const ledger = createInMemorySpendLedger();
    const rail = createLocalPolicyRail({ ledger, now: () => NOON });
    const decision = await rail.authorise({ intent: intentFor({ purchase: singlePurchase("0") }), scope: scopeFor(), mandate: mandateFor() });

    expect(decision.authorised).toBe(true);
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("0.0000000");
  });
});

describe("REVISION-29DIC guard: wrong identity, venue, asset, action, product", () => {
  it.each([
    ["another agent", { agent: STRANGER_DID }, "MandateAgentMismatch"],
    ["another principal", { principal: STRANGER_DID }, "MandatePrincipalMismatch"],
    ["another venue", { venue: OTHER_VENUE }, "MandateVenueNotAllowed"],
    ["another asset", { purchase: singlePurchase("1.00", 1, EURC_MOCK) }, "MandateAssetNotAllowed"],
  ] as const)("refuses %s with %s", (_label, intentOverride, code) => {
    const decision = checkMandate(mandateFor(), intentFor({ ...intentOverride } as Partial<PurchaseIntent>));

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.code).toBe(code);
      expect(hasErrorCode(mandateCheckError(decision), code)).toBe(true);
    }
  });

  it.each<[string, Partial<MandateGrant>, string]>([
    ["no actions that include intent:create", { actions: ["catalog:read"] }, "MandateActionNotAllowed"],
    ["an empty venue list (permits nothing, B-1)", { venues: [] }, "MandateVenueNotAllowed"],
    ["an empty asset list (permits nothing, B-1)", { assets: [] }, "MandateAssetNotAllowed"],
    ["an empty product list (permits nothing)", { products: [] }, "MandateProductNotAllowed"],
    ["a product list without this product", { products: ["otra-cosa"] }, "MandateProductNotAllowed"],
    ["a limit in another currency than the price", { assets: [USDC_TESTNET, EURC_MOCK], limits: { perTx: "50.00", perDay: "200.00", currency: "EURC" } }, "MandateCurrencyMismatch"],
  ])("refuses a mandate with %s", (_label, grant, code) => {
    const decision = checkMandate(mandateFor(grant), intentFor());

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe(code);
  });

  it("matches venue and agent byte for byte: a case or whitespace change names another party", () => {
    const upper = intentFor({ venue: MOCK_VENUE_ID.toUpperCase() as PurchaseIntent["venue"] });
    const padded = intentFor({ venue: `${MOCK_VENUE_ID} ` as PurchaseIntent["venue"] });

    for (const intent of [upper, padded]) {
      const decision = checkMandate(mandateFor(), intent);
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) expect(decision.code).toBe("MandateVenueNotAllowed");
    }
  });

  it("refuses a cart if ANY line's product is outside the allowlist", () => {
    const cart = {
      lines: [
        { productId: "ok", quantity: 1, unitAmount: "1.00" },
        { productId: "not-ok", quantity: 1, unitAmount: "1.00" },
      ],
      totalAmount: "2.00",
      asset: USDC_TESTNET,
    } as PurchaseIntent["purchase"];
    const decision = checkMandate(mandateFor({ products: ["ok"] }), intentFor({ purchase: cart }));

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("MandateProductNotAllowed");
  });
});

describe("REVISION-29DIC guard: mandate validity window boundaries (checkMandate)", () => {
  const window = { validFrom: "2026-09-01T00:00:00.000Z", validUntil: "2026-12-01T00:00:00.000Z" };

  it.each([
    ["issuedAt exactly at validFrom (inclusive)", "2026-09-01T00:00:00.000Z", true],
    ["issuedAt 1 ms before validFrom (not yet valid)", "2026-08-31T23:59:59.999Z", false],
    ["issuedAt exactly at validUntil (inclusive)", "2026-12-01T00:00:00.000Z", true],
    ["issuedAt 1 ms after validUntil (expired)", "2026-12-01T00:00:00.001Z", false],
    ["issuedAt a year after validUntil", "2027-12-01T00:00:00.000Z", false],
    ["issuedAt long before validFrom", "2020-01-01T00:00:00.000Z", false],
  ])("%s", (_label, issuedAt, allowed) => {
    const decision = checkMandate(mandateFor({}, window), intentFor({ issuedAt }));

    expect(decision.allowed).toBe(allowed);
    if (!decision.allowed) expect(decision.code).toBe("MandateWindowMismatch");
  });
});

describe("REVISION-29DIC guard: checkScope (the credential's own limits), table", () => {
  const base = { venue: MOCK_VENUE_ID, asset: USDC_TESTNET, unitAmount: "10.00", quantity: 1 };

  it.each([
    ["exactly perTx", { unitAmount: "50.00" }, undefined],
    ["perTx + 1 atomic unit", { unitAmount: "50.0000001" }, "ScopeAmountExceeded"],
    ["quantity pushes it over", { unitAmount: "10.00", quantity: 6 }, "ScopeAmountExceeded"],
    ["another venue", { venue: OTHER_VENUE }, "ScopeVenueNotAllowed"],
    ["another asset", { asset: EURC_MOCK }, "ScopeAssetNotAllowed"],
    ["huge unit price", { unitAmount: "99999999999999999999.9999999" }, "ScopeAmountExceeded"],
    ["huge quantity", { unitAmount: "1.00", quantity: Number.MAX_SAFE_INTEGER }, "ScopeAmountExceeded"],
  ] as const)("%s", (_label, override, code) => {
    const decision = checkScope(scopeFor(), { ...base, ...override });

    if (code === undefined) {
      expect(decision.allowed).toBe(true);
    } else {
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) expect(decision.code).toBe(code);
    }
  });

  it.each<[string, Partial<Scope>, string]>([
    ["no intent:create action", { actions: ["catalog:read"] }, "ScopeActionNotAllowed"],
    ["no venues", { venues: [] }, "ScopeVenueNotAllowed"],
    ["no assets", { assets: [] }, "ScopeAssetNotAllowed"],
    ["limit in another currency", { assets: [USDC_TESTNET, EURC_MOCK], limits: { perTx: "50.00", perDay: "200.00", currency: "EURC" } }, "ScopeCurrencyMismatch"],
  ])("a credential with %s refuses everything", (_label, override, code) => {
    const decision = checkScope(scopeFor(override), base);

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe(code);
  });
});

describe("REVISION-29DIC guard: checkDailyLimit (table)", () => {
  it.each([
    ["lands exactly on perDay", "100.00", "60.00", "40.00", true],
    ["one atomic unit over perDay", "100.00", "60.00", "40.0000001", false],
    ["already at perDay, nothing more", "100.00", "100.00", "0.0000001", false],
    ["already at perDay, adding zero", "100.00", "100.00", "0", true],
    ["already over perDay (corrupted total), adding zero is still refused", "100.00", "100.0000001", "0", false],
    ["huge running total", "99999999999999999999.0000000", "99999999999999999999.0000000", "0.0000001", false],
  ])("%s", (_label, perDay, spentToday, amount, allowed) => {
    const decision = checkDailyLimit(perDay, spentToday, amount, "MandateDailyLimitExceeded");

    expect(decision.allowed).toBe(allowed);
    if (!decision.allowed) expect(decision.code).toBe("MandateDailyLimitExceeded");
  });
});

describe("REVISION-29DIC guard: perDay across multiple intents (LocalPolicyRail)", () => {
  function setup(now: () => Date = () => NOON, scope: Partial<Scope> = {}, grant: Partial<MandateGrant> = {}) {
    const ledger = createInMemorySpendLedger();
    const rail = createLocalPolicyRail({ ledger, now });
    const request = (amount: string, intentOverrides: Partial<PurchaseIntent> = {}) => ({
      intent: intentFor({ purchase: singlePurchase(amount), ...intentOverrides }),
      scope: scopeFor({ limits: { perTx: "50.00", perDay: "100.00", currency: "USDC" }, ...scope }),
      mandate: mandateFor({ limits: { perTx: "50.00", perDay: "100.00", currency: "USDC" }, ...grant }),
    });
    return { ledger, rail, request };
  }

  it("authorises up to exactly perDay and refuses the next atomic unit", async () => {
    const { rail, request } = setup();

    expect((await rail.authorise(request("50.00"))).authorised).toBe(true);
    const second = await rail.authorise(request("50.00"));
    expect(second.authorised).toBe(true);
    const third = await rail.authorise(request("0.0000001"));
    expect(third.authorised).toBe(false);
    if (!third.authorised) {
      expect(third.code).toBe("ScopeDailyLimitExceeded");
      expect(hasErrorCode(policyRailError(third), "ScopeDailyLimitExceeded")).toBe(true);
    }
  });

  it("a refused purchase records nothing, so it cannot eat the day's budget", async () => {
    const { rail, ledger, request } = setup();

    await rail.authorise(request("50.00"));
    const refused = await rail.authorise(request("50.0000001"));
    expect(refused.authorised).toBe(false);
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("50.0000000");
    expect((await rail.authorise(request("50.00"))).authorised).toBe(true);
  });

  it("the mandate's own perDay narrows what the credential's perDay would allow", async () => {
    const { rail, request } = setup(() => NOON, { limits: { perTx: "50.00", perDay: "500.00", currency: "USDC" } });

    await rail.authorise(request("50.00"));
    await rail.authorise(request("50.00"));
    const third = await rail.authorise(request("1.00"));
    expect(third.authorised).toBe(false);
    if (!third.authorised) expect(third.code).toBe("MandateDailyLimitExceeded");
  });

  it("the credential's perDay narrows what the mandate's perDay would allow", async () => {
    const { rail, request } = setup(() => NOON, {}, { limits: { perTx: "50.00", perDay: "500.00", currency: "USDC" } });

    await rail.authorise(request("50.00"));
    await rail.authorise(request("50.00"));
    const third = await rail.authorise(request("1.00"));
    expect(third.authorised).toBe(false);
    if (!third.authorised) expect(third.code).toBe("ScopeDailyLimitExceeded");
  });

  it("the budget resets at the UTC midnight of the RAIL's clock, one atomic unit before it does not", async () => {
    const clock = { now: new Date("2026-10-01T23:59:59.999Z") };
    const { rail, request } = setup(() => clock.now);

    await rail.authorise(request("50.00"));
    await rail.authorise(request("50.00"));
    expect((await rail.authorise(request("1.00"))).authorised).toBe(false);

    clock.now = new Date("2026-10-02T00:00:00.000Z");
    expect((await rail.authorise(request("50.00"))).authorised).toBe(true);
  });

  it("an agent cannot reset its budget by dating the intent yesterday (M-16)", async () => {
    const { rail, request } = setup();

    await rail.authorise(request("50.00"));
    await rail.authorise(request("50.00"));
    const backdated = await rail.authorise(request("1.00", { issuedAt: "2026-09-30T12:00:00.000Z" }));
    expect(backdated.authorised).toBe(false);
  });

  it("concurrent authorisations cannot jointly exceed perDay", async () => {
    const { rail, request, ledger } = setup();

    const decisions = await Promise.all(Array.from({ length: 8 }, () => rail.authorise(request("30.00"))));

    expect(decisions.filter((d) => d.authorised)).toHaveLength(3);
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("90.0000000");
  });

  it("authorising the SAME intent twice counts it once", async () => {
    const { rail, ledger, request } = setup();
    const first = request("40.00");

    expect((await rail.authorise(first)).authorised).toBe(true);
    expect((await rail.authorise(first)).authorised).toBe(true);
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("40.0000000");
  });

  it("preview never reserves anything", async () => {
    const { rail, ledger, request } = setup();

    expect((await rail.preview(request("50.00"))).authorised).toBe(true);
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("0.0000000");
  });
});

describe("REVISION-29DIC guard: payTo and terms reconciliation", () => {
  const payee = Keypair.random().publicKey();
  const otherPayee = Keypair.random().publicKey();

  it("refuses a payee that is not in the mandate's payTo list", () => {
    const intent = intentFor();
    const decision = reconcileTerms(intent, termsFor(intent, { payTo: otherPayee }), [payee]);

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("TermsPayeeNotAllowed");
  });

  it("an empty payTo list permits no payee at all (B-1)", () => {
    const intent = intentFor();
    const decision = reconcileTerms(intent, termsFor(intent, { payTo: payee }), []);

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.details["permitsNothing"]).toBe(true);
  });

  it("accepts the listed payee", () => {
    const intent = intentFor();
    expect(reconcileTerms(intent, termsFor(intent, { payTo: payee }), [payee]).allowed).toBe(true);
  });

  it.each([
    ["another venue", { venue: OTHER_VENUE }, "TermsVenueMismatch"],
    ["another asset", { asset: EURC_MOCK }, "TermsAssetMismatch"],
    ["a higher amount", { amount: "18.5000001" }, "TermsAmountMismatch"],
    ["a lower amount", { amount: "18.4999999" }, "TermsAmountMismatch"],
  ] as const)("refuses terms naming %s", (_label, override, code) => {
    const intent = intentFor();
    const decision = reconcileTerms(intent, termsFor(intent, override as Partial<PaymentTerms>), [payee]);

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe(code);
  });

  it("the rail refuses a venue that asks for more than the signed intent, before any limit is consulted", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger(), now: () => NOON });
    const intent = intentFor();
    const decision = await rail.authorise({ intent, scope: scopeFor(), mandate: mandateFor(), terms: termsFor(intent, { amount: "49.00", payTo: payee }) });

    expect(decision.authorised).toBe(false);
    if (!decision.authorised) expect(decision.code).toBe("TermsAmountMismatch");
  });

  it("the rail refuses a payee outside a mandate that pins payTo", async () => {
    const ledger = createInMemorySpendLedger();
    const rail = createLocalPolicyRail({ ledger, now: () => NOON });
    const intent = intentFor();
    const decision = await rail.authorise({
      intent,
      scope: scopeFor(),
      mandate: mandateFor({ payTo: [payee] }),
      terms: termsFor(intent, { payTo: otherPayee }),
    });

    expect(decision.authorised).toBe(false);
    if (!decision.authorised) expect(decision.code).toBe("TermsPayeeNotAllowed");
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("0.0000000");
  });
});

describe("REVISION-29DIC COR-01 (payTo is only as strong as the mandate's optional payTo)", () => {
  const venueAccount = Keypair.random().publicKey();
  const attacker = Keypair.random().publicKey();

  it("REFUTED half: with a mandate that DOES pin payTo, a swapped 402 payee is refused", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger(), now: () => NOON });
    const intent = intentFor();
    const decision = await rail.authorise({
      intent,
      scope: scopeFor(),
      mandate: mandateFor({ payTo: [venueAccount] }),
      terms: termsFor(intent, { payTo: attacker }),
    });

    expect(decision.authorised).toBe(false);
  });

  it("CONFIRMED mechanism (characterisation): a mandate WITHOUT payTo accepts any payee the 402 names, the venue's own address is never compared", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger(), now: () => NOON });
    const intent = intentFor();
    const decision = await rail.authorise({
      intent,
      scope: scopeFor(),
      mandate: mandateFor(),
      terms: termsFor(intent, { payTo: attacker }),
    });

    // Documents today's behaviour (M-14: "unchecked, not faked"). The correct behaviour is asserted below.
    expect(decision.authorised).toBe(true);
  });

  // COR-01, venue-account half: the rail never sees the venue registry (a platform merchant may legitimately be paid
  // at an account other than its venue id's), so the "payee must be the venue's own account" rule lives in the
  // adapter, `toPaymentTerms`, and is tested in payment/x402.revision29.test.ts.

  it("when the mandate pins payTo but the challenge names no payee, the purchase must be refused, not silently unchecked (REVISION-29DIC COR-01)", () => {
    const intent = intentFor();
    const decision = reconcileTerms(intent, termsFor(intent), [venueAccount]);

    expect(decision.allowed).toBe(false);
  });
});

describe("REVISION-29DIC COR-07 (window evaluated against the agent-written intent.issuedAt)", () => {
  const SHORT = { validFrom: "2026-09-01T00:00:00.000Z", validUntil: "2026-10-01T00:00:00.000Z" };

  it("CONFIRMED mechanism (characterisation): checkMandate is pure and trusts intent.issuedAt for the window", () => {
    const decision = checkMandate(mandateFor({}, SHORT), intentFor({ issuedAt: "2026-09-30T00:00:00.000Z" }));

    expect(decision.allowed).toBe(true);
  });

  it("a mandate that has expired by the RAIL's clock must refuse, even if the intent is dated inside the window (REVISION-29DIC COR-07)", async () => {
    // Mandate expired on 2026-10-01; the rail's clock says 2026-10-02; the agent wrote issuedAt = 2026-09-30.
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger(), now: () => new Date("2026-10-02T00:00:00.000Z") });
    const decision = await rail.authorise({
      intent: intentFor({ issuedAt: "2026-09-30T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" }),
      scope: scopeFor(),
      mandate: mandateFor({}, SHORT),
    });

    expect(decision.authorised).toBe(false);
    if (!decision.authorised) expect(decision.code).toBe("MandateWindowMismatch");
  });

  it("a mandate that is not yet valid by the RAIL's clock must refuse, even if the intent is dated inside the window (REVISION-29DIC COR-07)", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger(), now: () => new Date("2026-08-01T00:00:00.000Z") });
    const decision = await rail.authorise({
      intent: intentFor({ issuedAt: "2026-09-15T00:00:00.000Z" }),
      scope: scopeFor(),
      mandate: mandateFor({}, SHORT),
    });

    expect(decision.authorised).toBe(false);
  });

  it("checkMandate with a clock: in force at both the intent date and the clock is allowed; the old two-argument call is unchanged", () => {
    const inside = intentFor({ issuedAt: "2026-09-15T00:00:00.000Z" });
    expect(checkMandate(mandateFor({}, SHORT), inside, new Date("2026-09-20T00:00:00.000Z")).allowed).toBe(true);
    expect(checkMandate(mandateFor({}, SHORT), inside).allowed).toBe(true);
    // both edges inclusive
    expect(checkMandate(mandateFor({}, SHORT), inside, new Date(SHORT.validUntil)).allowed).toBe(true);
    expect(checkMandate(mandateFor({}, SHORT), inside, new Date(SHORT.validFrom)).allowed).toBe(true);
  });

  it("the rail still authorises a purchase made while the mandate is in force", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger(), now: () => new Date("2026-09-20T00:00:00.000Z") });
    const decision = await rail.authorise({ intent: intentFor({ issuedAt: "2026-09-15T00:00:00.000Z" }), scope: scopeFor(), mandate: mandateFor({}, SHORT) });

    expect(decision.authorised).toBe(true);
  });

  it("the rail does refuse when the intent is honestly dated outside the window", async () => {
    const rail = createLocalPolicyRail({ ledger: createInMemorySpendLedger(), now: () => new Date("2026-10-02T00:00:00.000Z") });
    const decision = await rail.authorise({
      intent: intentFor({ issuedAt: "2026-10-02T00:00:00.000Z" }),
      scope: scopeFor(),
      mandate: mandateFor({}, SHORT),
    });

    expect(decision.authorised).toBe(false);
    if (!decision.authorised) expect(decision.code).toBe("MandateWindowMismatch");
  });
});

describe("REVISION-29DIC COR-09 (dedup by global intentId is not bound to the content)", () => {
  it("an intentId already authorised with another total is refused, not authorised for free (REVISION-29DIC COR-09)", async () => {
    const ledger = createInMemorySpendLedger();
    const rail = createLocalPolicyRail({ ledger, now: () => NOON });
    const scope = scopeFor({ limits: { perTx: "100.00", perDay: "100.00", currency: "USDC" } });
    const mandate = mandateFor({ limits: { perTx: "100.00", perDay: "100.00", currency: "USDC" } });
    const first = intentFor({ purchase: singlePurchase("10.00") });

    await rail.authorise({ intent: first, scope, mandate });
    const swapped = await rail.authorise({ intent: { ...first, purchase: singlePurchase("90.00") }, scope, mandate });

    expect(swapped.authorised).toBe(false);
    if (!swapped.authorised) expect(swapped.code).toBe("IntentContentMismatch");
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("10.0000000");
  });

  it("re-authorising the SAME intent (T19 structural then T24 real-terms) still counts once and passes", async () => {
    const ledger = createInMemorySpendLedger();
    const rail = createLocalPolicyRail({ ledger, now: () => NOON });
    const first = intentFor({ purchase: singlePurchase("10.00") });

    expect((await rail.authorise({ intent: first, scope: scopeFor(), mandate: mandateFor() })).authorised).toBe(true);
    expect((await rail.authorise({ intent: first, scope: scopeFor(), mandate: mandateFor() })).authorised).toBe(true);
    expect(await ledger.spentOn(AGENT_DID, "USDC", NOON)).toBe("10.0000000");
  });
});
