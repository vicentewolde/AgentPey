/**
 * REVISION-29DIC COR-01 at the adapter: `toPaymentTerms` for the two FIXED stores of `venues.json`
 * (stellar-bazaar, signaldesk), whose registry rows carry no pinned `payTo`.
 *
 * No network: the registry is the shipped one, the challenge is built by hand.
 */
import { Keypair } from "@stellar/stellar-sdk/base";
import type { PaymentRequirements } from "@x402/core/types";
import { describe, expect, it } from "vitest";

import { BAZAAR_USDC_ISSUER, BAZAAR_VENUE_ID } from "../catalog/bazaar.js";
import { DEFAULT_VENUE_REGISTRY } from "../catalog/default-registry.js";
import { makeVenueId, parseVenueId } from "../catalog/ids.js";
import { toPaymentTerms } from "./x402.js";

const SIGNALDESK_ADDRESS = "GB4D4PLLFEIKZK6MDW42MZRQ5XMPC6QRJN4FFRODO6D3PRB3MDGGYOOF";
const SIGNALDESK_VENUE = makeVenueId("signaldesk", SIGNALDESK_ADDRESS);

function challenge(payTo: string): PaymentRequirements {
  return {
    scheme: "exact",
    network: "stellar:testnet",
    payTo,
    asset: BAZAAR_USDC_ISSUER,
    amount: "10000",
    maxTimeoutSeconds: 60,
    extra: { areFeesSponsored: true },
  };
}

describe("REVISION-29DIC COR-01: fixed venues have no pinned payee in the registry", () => {
  it("the shipped registry carries the fixed venues with no pinned payTo (CONFIRMED by execution)", () => {
    expect(DEFAULT_VENUE_REGISTRY.venues.get(SIGNALDESK_VENUE)).toBeDefined();
    expect(DEFAULT_VENUE_REGISTRY.venues.get(SIGNALDESK_VENUE)?.payTo).toBeUndefined();
    expect(DEFAULT_VENUE_REGISTRY.venues.get(BAZAAR_VENUE_ID)?.payTo).toBeUndefined();
  });

  it("characterisation: a 402 for signaldesk naming an unrelated account is mapped to terms without complaint", () => {
    const attacker = Keypair.random().publicKey();

    expect(toPaymentTerms(challenge(attacker), SIGNALDESK_VENUE).payTo).toBe(attacker);
  });

  it.fails("a 402 for an account-addressed fixed venue must not be paid to an account other than the venue's own (REVISION-29DIC COR-01)", () => {
    const attacker = Keypair.random().publicKey();

    expect(() => toPaymentTerms(challenge(attacker), SIGNALDESK_VENUE)).toThrow(expect.objectContaining({ code: "InvalidProduct" }));
  });

  it("the venue's own account is accepted (the fix must not break the honest path)", () => {
    expect(toPaymentTerms(challenge(SIGNALDESK_ADDRESS), SIGNALDESK_VENUE).payTo).toBe(SIGNALDESK_ADDRESS);
  });

  it("NOTE for the fix: stellar-bazaar's venue id names a CONTRACT while its real 402 pays a G account, so 'pin payTo to the venue id address' only applies to account-addressed venues", () => {
    expect(parseVenueId(BAZAAR_VENUE_ID).address.startsWith("C")).toBe(true);
    expect(parseVenueId(SIGNALDESK_VENUE).address.startsWith("G")).toBe(true);
  });
});
