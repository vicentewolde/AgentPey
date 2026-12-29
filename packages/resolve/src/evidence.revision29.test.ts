/**
 * REVISION-29DIC tests for evidence read links (PAR-10, PAR-11).
 * `it.fails(...)` = a finding that is real today; the test asserts the CORRECT behaviour and flips when fixed.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { EVIDENCE_READ_MAX_SECONDS, signEvidenceRead, verifyEvidenceRead, type EvidenceRead } from "./evidence.js";

const keypair = Keypair.random();
const base = { escrow: "C".padEnd(56, "A"), orderId: "order-1", sha256: "a".repeat(64) };

function signed(expiresAt: number): { read: EvidenceRead; sig: string } {
  const params = signEvidenceRead(keypair, { ...base, expiresAt });
  const read: EvidenceRead = { ...base, reader: params.get("reader") ?? "", expiresAt };
  return { read, sig: params.get("sig") ?? "" };
}

describe("PAR-10: verifyEvidenceRead and expiry", () => {
  it("accepts the reader's own signature over the exact read (good invariant)", () => {
    const { read, sig } = signed(Math.floor(Date.now() / 1000) + 60);
    expect(verifyEvidenceRead(read, sig)).toBe(true);
  });

  it.fails("a link whose expiresAt is already in the past does not verify (REVISION-29DIC PAR-10)", () => {
    const { read, sig } = signed(Math.floor(Date.now() / 1000) - 3600);
    expect(verifyEvidenceRead(read, sig)).toBe(false);
  });

  it.fails("a link valid for far longer than EVIDENCE_READ_MAX_SECONDS does not verify (REVISION-29DIC PAR-10)", () => {
    const { read, sig } = signed(Math.floor(Date.now() / 1000) + EVIDENCE_READ_MAX_SECONDS * 1000);
    expect(verifyEvidenceRead(read, sig)).toBe(false);
  });
});

describe("evidence read signature binding (good invariants)", () => {
  const future = Math.floor(Date.now() / 1000) + 60;

  it("changing the escrow, order, hash, reader or expiry invalidates the signature", () => {
    const { read, sig } = signed(future);
    expect(verifyEvidenceRead({ ...read, escrow: "D".padEnd(56, "A") }, sig)).toBe(false);
    expect(verifyEvidenceRead({ ...read, orderId: "order-2" }, sig)).toBe(false);
    expect(verifyEvidenceRead({ ...read, sha256: "b".repeat(64) }, sig)).toBe(false);
    expect(verifyEvidenceRead({ ...read, expiresAt: future + 1 }, sig)).toBe(false);
    expect(verifyEvidenceRead({ ...read, reader: Keypair.random().publicKey() }, sig)).toBe(false);
  });

  it("malformed signatures and readers never throw, they are false", () => {
    const { read } = signed(future);
    expect(verifyEvidenceRead(read, "zz")).toBe(false);
    expect(verifyEvidenceRead({ ...read, reader: "not-a-key" }, "a".repeat(128))).toBe(false);
  });
});

describe("PAR-11: a read link is reusable within its window", () => {
  it("the same signature verifies twice, because there is no nonce (documented as accepted; closed by a nonce)", () => {
    const { read, sig } = signed(Math.floor(Date.now() / 1000) + 60);
    expect(verifyEvidenceRead(read, sig)).toBe(true);
    expect(verifyEvidenceRead(read, sig)).toBe(true);
  });
});
