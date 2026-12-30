/**
 * REVISION-29DIC regression guard for the Mandate: tampered or forged JWS, validity edges, and revocation
 * (cutting authorisation from outside) are all refused with the right `AgentPassError` code. No network: the
 * registry is the in-memory fake the package ships for tests; keys are fresh.
 */
import { AGENTPASS_JWS_ALG, hasErrorCode, signCredential, stellarAddressToDid, stellarKeypairToJWK, verifyCredential, type AgentPassCredential, type AgentPassErrorCode } from "@agentpass/core";
import { Keypair } from "@stellar/stellar-sdk/base";
import { CompactSign, importJWK } from "jose";
import { describe, expect, it } from "vitest";

import { anchorMandate, revokeMandate, verifyMandateOnChain } from "./anchor.js";
import type { AgentPayMandate } from "./mandate.js";
import { AGENTPAY_MANDATE_TYP, signMandate, verifyMandate } from "./sign.js";
import { createFakeRegistryAccess, didOf, makeTestMandate, TEST_GRANT, TEST_REGISTRY } from "./testing.js";

const principal = Keypair.random();
const agent = Keypair.random();
const attacker = Keypair.random();

const FROM = "2026-09-01T00:00:00.000Z";
const UNTIL = "2026-12-01T00:00:00.000Z";
const INSIDE = new Date("2026-10-01T00:00:00Z");

const b64 = (value: unknown): string => Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8").toString("base64url");
const parts = (jws: string): [string, string, string] => jws.split(".") as [string, string, string];

function aMandate(overrides: { validFrom?: string; validUntil?: string } = {}): AgentPayMandate {
  return makeTestMandate(principal, agent, { validFrom: overrides.validFrom ?? FROM, validUntil: overrides.validUntil ?? UNTIL });
}

async function forge(payload: unknown, key: Keypair, header: Record<string, unknown> = {}): Promise<string> {
  const privateKey = await importJWK(stellarKeypairToJWK(key), AGENTPASS_JWS_ALG);
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: AGENTPASS_JWS_ALG, typ: AGENTPAY_MANDATE_TYP, ...header })
    .sign(privateKey);
}

async function expectCode(jws: string, code: AgentPassErrorCode, now: Date = INSIDE): Promise<void> {
  await expect(verifyMandate(jws, { now })).rejects.toSatisfy((error: unknown) => hasErrorCode(error, code));
}

describe("REVISION-29DIC guard: verifyMandate refuses every tampered JWS", () => {
  async function valid(): Promise<string> {
    return (await signMandate(aMandate(), principal)).jws;
  }

  it("accepts the untouched mandate", async () => {
    const verified = await verifyMandate(await valid(), { now: INSIDE });
    expect(verified.principal).toBe(didOf(principal));
  });

  it("refuses alg none", async () => {
    const [, payload, signature] = parts(await valid());

    await expectCode(`${b64({ alg: "none", typ: AGENTPAY_MANDATE_TYP })}.${payload}.`, "InvalidMandate");
    await expectCode(`${b64({ alg: "none", typ: AGENTPAY_MANDATE_TYP })}.${payload}.${signature}`, "InvalidMandate");
  });

  it.each(["HS256", "RS256", "ES256", "PS256", "eddsa"])("refuses an alg swap to %s", async (alg) => {
    const [, payload, signature] = parts(await valid());

    await expectCode(`${b64({ alg, typ: AGENTPAY_MANDATE_TYP })}.${payload}.${signature}`, "InvalidMandate");
  });

  it("refuses a flipped signature byte", async () => {
    const [header, payload, signature] = parts(await valid());
    const raw = Buffer.from(signature, "base64url");
    for (const index of [0, 31, raw.length - 1]) {
      const flipped = Buffer.from(raw);
      flipped[index] = (flipped[index] ?? 0) ^ 0x01;
      await expectCode(`${header}.${payload}.${flipped.toString("base64url")}`, "InvalidSignature");
    }
  });

  it.each([
    ["a raised perTx", (m: AgentPayMandate) => void (m.credentialSubject.grant.limits.perTx = "5000.00")],
    ["a raised perDay", (m: AgentPayMandate) => void (m.credentialSubject.grant.limits.perDay = "999999.00")],
    ["an added venue", (m: AgentPayMandate) => void m.credentialSubject.grant.venues.push("evil:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F")],
    ["an added payee", (m: AgentPayMandate) => void (m.credentialSubject.grant.payTo = [Keypair.random().publicKey()])],
    ["an extended validUntil", (m: AgentPayMandate) => void (m.validUntil = "2099-01-01T00:00:00.000Z")],
    ["another agent", (m: AgentPayMandate) => void (m.credentialSubject.id = didOf(attacker))],
  ])("refuses a changed payload with the original signature kept: %s", async (_label, mutate) => {
    const [header, payload, signature] = parts(await valid());
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as AgentPayMandate;
    mutate(decoded);

    await expectCode(`${header}.${b64(decoded)}.${signature}`, "InvalidSignature");
  });

  it("refuses a kid naming someone else, and never takes the key from kid", async () => {
    const [, payload, signature] = parts(await valid());

    await expectCode(`${b64({ alg: AGENTPASS_JWS_ALG, typ: AGENTPAY_MANDATE_TYP, kid: didOf(attacker) })}.${payload}.${signature}`, "InvalidMandate");
  });

  it("refuses an attacker signing a mandate that names the victim as issuer, even with the victim as kid", async () => {
    const jws = await forge(aMandate(), attacker, { kid: didOf(principal) });

    await expectCode(jws, "InvalidSignature");
  });

  it("the AGENT cannot sign its own mandate: the signing API refuses, and a hand-forged one does not verify", async () => {
    await expect(signMandate(aMandate(), agent)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "SignerMismatch"));
    await expectCode(await forge(aMandate(), agent), "InvalidSignature");
  });

  it("refuses a credential JWS presented as a mandate, and a mandate JWS presented to the credential verifier", async () => {
    const issuerDid = didOf(principal);
    const credential: AgentPassCredential = {
      "@context": ["https://www.w3.org/ns/credentials/v2"],
      type: ["VerifiableCredential", "AgentPassCredential"],
      issuer: issuerDid,
      validFrom: FROM,
      validUntil: UNTIL,
      credentialSubject: { id: stellarAddressToDid(agent.publicKey(), "testnet"), agent: { name: "a", model: "m", operator: "o" }, principal: issuerDid, scope: TEST_GRANT },
      credentialStatus: { type: "AgentPassRegistry2026", registry: TEST_REGISTRY },
    };
    const credentialJws = (await signCredential(credential, principal)).jws;
    await expectCode(credentialJws, "InvalidMandate");

    await expect(verifyCredential(await valid(), { now: INSIDE })).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "InvalidJws"));
  });

  it("refuses a strict-schema violation inside correctly signed bytes", async () => {
    await expectCode(await forge({ ...aMandate(), extra: 1 }, principal), "InvalidMandate");
  });

  it.each(["", "abc", "a.b", "a.b.c.d"])("refuses malformed input %j", async (jws) => {
    await expect(verifyMandate(jws, { now: INSIDE })).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "InvalidMandate"));
  });
});

describe("REVISION-29DIC guard: mandate validity window edges", () => {
  it.each([
    ["exactly validFrom (inclusive)", FROM, undefined],
    ["1 ms before validFrom", "2026-08-31T23:59:59.999Z", "MandateNotYetValid"],
    ["exactly validUntil (inclusive)", UNTIL, undefined],
    ["1 ms after validUntil", "2026-12-01T00:00:00.001Z", "MandateExpired"],
  ] as const)("%s", async (_label, at, code) => {
    const { jws } = await signMandate(aMandate(), principal);

    if (code === undefined) await expect(verifyMandate(jws, { now: new Date(at) })).resolves.toBeDefined();
    else await expectCode(jws, code, new Date(at));
  });

  it("a forged AND expired mandate reports the forgery (signature before clock)", async () => {
    const [header, payload, signature] = parts((await signMandate(aMandate(), principal)).jws);
    const flipped = Buffer.from(signature, "base64url");
    flipped[0] = (flipped[0] ?? 0) ^ 0xff;

    await expectCode(`${header}.${payload}.${flipped.toString("base64url")}`, "InvalidSignature", new Date("2030-01-01T00:00:00Z"));
  });
});

describe("REVISION-29DIC guard: revocation cuts the mandate from outside (verifyMandateOnChain)", () => {
  function registry(now?: () => Date) {
    const fake = createFakeRegistryAccess(now === undefined ? {} : { now });
    fake.registerIssuer(principal.publicKey());
    return fake;
  }

  it("a live, anchored mandate verifies; the same mandate is refused with MandateRevoked right after revocation", async () => {
    const fake = registry();
    const anchored = await anchorMandate(fake, { mandate: aMandate({ validUntil: "2099-01-01T00:00:00.000Z" }), principal });

    await expect(verifyMandateOnChain(fake, anchored.jws)).resolves.toMatchObject({ status: "Active" });
    await revokeMandate(fake, { mandateHash: anchored.hash, principal });
    await expect(verifyMandateOnChain(fake, anchored.jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "MandateRevoked"));
  });

  it("revocation is idempotent and permanent: it stays refused on every later verification", async () => {
    const fake = registry();
    const anchored = await anchorMandate(fake, { mandate: aMandate({ validUntil: "2099-01-01T00:00:00.000Z" }), principal });

    await revokeMandate(fake, { mandateHash: anchored.hash, principal });
    await revokeMandate(fake, { mandateHash: anchored.hash, principal });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(verifyMandateOnChain(fake, anchored.jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "MandateRevoked"));
    }
  });

  it("another key cannot revoke (or un-revoke) someone else's mandate", async () => {
    const fake = registry();
    fake.registerIssuer(attacker.publicKey());
    const anchored = await anchorMandate(fake, { mandate: aMandate({ validUntil: "2099-01-01T00:00:00.000Z" }), principal });

    await expect(revokeMandate(fake, { mandateHash: anchored.hash, principal: attacker })).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "NetworkError"));
    await expect(verifyMandateOnChain(fake, anchored.jws)).resolves.toMatchObject({ status: "Active" });
  });

  it("a signed but never anchored mandate is MandateUnknown (a valid signature alone is not authorisation)", async () => {
    const fake = registry();
    const { jws } = await signMandate(aMandate({ validUntil: "2099-01-01T00:00:00.000Z" }), principal);

    await expect(verifyMandateOnChain(fake, jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "MandateUnknown"));
  });

  it("a deactivated principal cuts every mandate it signed: IssuerInactive", async () => {
    const fake = registry();
    const anchored = await anchorMandate(fake, { mandate: aMandate({ validUntil: "2099-01-01T00:00:00.000Z" }), principal });
    fake.deactivateIssuer(principal.publicKey());

    await expect(verifyMandateOnChain(fake, anchored.jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "IssuerInactive"));
  });

  it("when the registry's clock says expired but the signed window is still open, the registry wins: MandateExpired", async () => {
    const clock = { now: new Date("2026-10-01T00:00:00Z") };
    const fake = registry(() => clock.now);
    const anchored = await anchorMandate(fake, { mandate: aMandate(), principal });
    clock.now = new Date("2026-12-02T00:00:00Z");

    await expect(verifyMandateOnChain(fake, anchored.jws, { now: INSIDE })).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "MandateExpired"));
  });

  it("a registry other than the one the client trusts is refused before it is ever asked", async () => {
    const fake = createFakeRegistryAccess({ contractId: "CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F" });
    fake.registerIssuer(principal.publicKey());
    const { jws } = await signMandate(aMandate({ validUntil: "2099-01-01T00:00:00.000Z" }), principal);

    await expect(verifyMandateOnChain(fake, jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "RegistryMismatch"));
  });
});

describe("REVISION-29DIC COR-16: a Mandate window that ends before it begins is refused", () => {
  it("a correctly signed Mandate with validUntil before validFrom is refused as InvalidMandate", async () => {
    const jws = await forge({ ...aMandate(), validFrom: UNTIL, validUntil: FROM }, principal);

    await expectCode(jws, "InvalidMandate");
  });

  it("an ordinary window still verifies", async () => {
    const { jws } = await signMandate(aMandate(), principal);

    await expect(verifyMandate(jws, { now: INSIDE })).resolves.toBeDefined();
  });
});
