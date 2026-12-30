/**
 * REVISION-29DIC regression guard: a tampered or forged AgentPass credential JWS is always refused with the right
 * `AgentPassError` code, and the validity window edges are exactly inclusive. Offline, fresh keys only.
 */
import { randomBytes } from "node:crypto";

import { Keypair, StrKey } from "@stellar/stellar-sdk/base";
import { CompactSign, importJWK } from "jose";
import { describe, expect, it } from "vitest";

import type { AgentPassCredential } from "./credential.js";
import { stellarAddressToDid } from "./did.js";
import { hasErrorCode, type AgentPassErrorCode } from "./errors.js";
import { AGENTPASS_JWS_ALG, stellarKeypairToJWK } from "./jwk.js";
import { AGENTPASS_JWS_TYP, signCredential, verifyCredential } from "./vc-jwt.js";

const REGISTRY = StrKey.encodeContract(randomBytes(32));
const FROM = "2026-09-01T00:00:00.000Z";
const UNTIL = "2026-12-01T00:00:00.000Z";
const INSIDE = new Date("2026-10-01T00:00:00Z");

function credentialFor(issuer: Keypair, agent: Keypair): AgentPassCredential {
  const issuerDid = stellarAddressToDid(issuer.publicKey(), "testnet");
  return {
    "@context": ["https://www.w3.org/ns/credentials/v2"],
    type: ["VerifiableCredential", "AgentPassCredential"],
    issuer: issuerDid,
    validFrom: FROM,
    validUntil: UNTIL,
    credentialSubject: {
      id: stellarAddressToDid(agent.publicKey(), "testnet"),
      agent: { name: "compras-demo", model: "claude-sonnet-4-6", operator: "agentpass-pilot" },
      principal: issuerDid,
      scope: {
        actions: ["catalog:read", "intent:create"],
        venues: [`bazaar-aliado:${REGISTRY}`],
        assets: ["USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"],
        limits: { perTx: "50.00", perDay: "200.00", currency: "USDC" },
      },
    },
    credentialStatus: { type: "AgentPassRegistry2026", registry: REGISTRY },
  };
}

const b64 = (value: unknown): string => Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8").toString("base64url");

function parts(jws: string): [string, string, string] {
  return jws.split(".") as [string, string, string];
}

function decodeHeader(jws: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(parts(jws)[0], "base64url").toString("utf8")) as Record<string, unknown>;
}

function decodePayload(jws: string): AgentPassCredential {
  return JSON.parse(Buffer.from(parts(jws)[1], "base64url").toString("utf8")) as AgentPassCredential;
}

/** Signs an arbitrary payload and header with an arbitrary key, for forging. */
async function forge(payload: unknown, key: Keypair, header: Record<string, unknown> = {}): Promise<string> {
  const privateKey = await importJWK(stellarKeypairToJWK(key), AGENTPASS_JWS_ALG);
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: AGENTPASS_JWS_ALG, typ: AGENTPASS_JWS_TYP, ...header })
    .sign(privateKey);
}

async function expectCode(jws: string, code: AgentPassErrorCode, now: Date = INSIDE): Promise<void> {
  await expect(verifyCredential(jws, { now })).rejects.toSatisfy((error: unknown) => hasErrorCode(error, code));
}

describe("REVISION-29DIC guard: verifyCredential refuses every tampered JWS", () => {
  const issuer = Keypair.random();
  const agent = Keypair.random();
  const attacker = Keypair.random();

  async function valid(): Promise<string> {
    return (await signCredential(credentialFor(issuer, agent), issuer)).jws;
  }

  it("accepts the untouched credential (the baseline every case below is a mutation of)", async () => {
    const verified = await verifyCredential(await valid(), { now: INSIDE });
    expect(verified.issuer).toBe(stellarAddressToDid(issuer.publicKey(), "testnet"));
  });

  it("refuses alg none, with the signature stripped or kept", async () => {
    const [, payload, signature] = parts(await valid());
    const none = b64({ alg: "none", typ: AGENTPASS_JWS_TYP });

    await expectCode(`${none}.${payload}.`, "InvalidJws");
    await expectCode(`${none}.${payload}.${signature}`, "InvalidJws");
    await expectCode(`${b64({ alg: "NONE", typ: AGENTPASS_JWS_TYP })}.${payload}.`, "InvalidJws");
  });

  it.each(["HS256", "HS512", "RS256", "ES256", "PS256", "eddsa", "Ed25519"])("refuses an alg swap to %s", async (alg) => {
    const [, payload, signature] = parts(await valid());

    await expectCode(`${b64({ alg, typ: AGENTPASS_JWS_TYP })}.${payload}.${signature}`, "InvalidJws");
  });

  it("refuses a flipped signature byte, at the start, middle and end", async () => {
    const [header, payload, signature] = parts(await valid());
    const raw = Buffer.from(signature, "base64url");

    for (const index of [0, 31, raw.length - 1]) {
      const flipped = Buffer.from(raw);
      flipped[index] = (flipped[index] ?? 0) ^ 0x01;
      await expectCode(`${header}.${payload}.${flipped.toString("base64url")}`, "InvalidSignature");
    }
  });

  it("refuses a truncated, empty or all-zero signature", async () => {
    const [header, payload, signature] = parts(await valid());

    await expectCode(`${header}.${payload}.${signature.slice(0, -4)}`, "InvalidSignature");
    await expectCode(`${header}.${payload}.`, "InvalidSignature");
    await expectCode(`${header}.${payload}.${Buffer.alloc(64).toString("base64url")}`, "InvalidSignature");
  });

  it.each([
    ["a raised perTx", (c: AgentPassCredential) => void (c.credentialSubject.scope.limits.perTx = "5000.00")],
    ["a raised perDay", (c: AgentPassCredential) => void (c.credentialSubject.scope.limits.perDay = "999999.00")],
    ["an added venue", (c: AgentPassCredential) => void c.credentialSubject.scope.venues.push("evil:CCL57L4ZDBRRWL2PKHZCYQZRDV4A37LOZRWMSCRQQ5JYRKMJW6I3TM7F")],
    ["an extended validUntil", (c: AgentPassCredential) => void (c.validUntil = "2099-01-01T00:00:00.000Z")],
    ["another subject", (c: AgentPassCredential) => void (c.credentialSubject.id = stellarAddressToDid(attacker.publicKey(), "testnet"))],
  ])("refuses a changed payload with the original signature kept: %s", async (_label, mutate) => {
    const [header, payload, signature] = parts(await valid());
    const decoded = decodePayload(`${header}.${payload}.${signature}`);
    mutate(decoded);

    await expectCode(`${header}.${b64(decoded)}.${signature}`, "InvalidSignature");
  });

  it("refuses a payload that differs by one whitespace byte (the signature covers the exact bytes)", async () => {
    const [header, payload, signature] = parts(await valid());
    const reencoded = b64(`${Buffer.from(payload, "base64url").toString("utf8")} `);

    await expectCode(`${header}.${reencoded}.${signature}`, "InvalidSignature");
  });

  it("refuses a kid that names someone other than the payload's issuer, and never takes the key from kid", async () => {
    const [, payload, signature] = parts(await valid());
    const attackerDid = stellarAddressToDid(attacker.publicKey(), "testnet");

    await expectCode(`${b64({ alg: AGENTPASS_JWS_ALG, typ: AGENTPASS_JWS_TYP, kid: attackerDid })}.${payload}.${signature}`, "InvalidJws");
    await expectCode(`${b64({ alg: AGENTPASS_JWS_ALG, typ: AGENTPASS_JWS_TYP, kid: "did:web:example.com" })}.${payload}.${signature}`, "InvalidJws");
  });

  it("refuses an attacker who signs a credential naming the victim as issuer, even with a matching kid", async () => {
    const victimDid = stellarAddressToDid(issuer.publicKey(), "testnet");
    const jws = await forge(credentialFor(issuer, agent), attacker, { kid: victimDid });

    await expectCode(jws, "InvalidSignature");
  });

  it("refuses a credential an attacker signed for itself while claiming the victim principal under its own issuer key", async () => {
    // Self-signed by `attacker`, so it verifies as attacker's: the registry (not this function) is what denies it.
    // What must hold here is that the verified issuer is the attacker, never the victim named in `principal`.
    const credential = credentialFor(attacker, agent);
    credential.credentialSubject.principal = stellarAddressToDid(issuer.publicKey(), "testnet");
    const verified = await verifyCredential((await signCredential(credential, attacker)).jws, { now: INSIDE });

    expect(verified.issuer).toBe(stellarAddressToDid(attacker.publicKey(), "testnet"));
    expect(verified.issuer).not.toBe(verified.credential.credentialSubject.principal);
  });

  it.each([
    ["a mandate typ", "mandate+jwt"],
    ["an intent typ", "intent+jwt"],
    ["a missing typ", undefined],
    ["a case variant", "VC+JWT"],
  ])("refuses %s", async (_label, typ) => {
    const jws = await forge(credentialFor(issuer, agent), issuer, { typ });
    const header = decodeHeader(jws);
    if (typ === undefined) {
      const [, payload, signature] = parts(jws);
      await expectCode(`${b64({ alg: header["alg"] })}.${payload}.${signature}`, "InvalidJws");
    } else {
      await expectCode(jws, "InvalidJws");
    }
  });

  it("refuses a strict-schema violation inside correctly signed bytes (an unknown field)", async () => {
    const extended = { ...credentialFor(issuer, agent), notInTheSchema: true };

    await expectCode(await forge(extended, issuer), "InvalidCredential");
  });

  it.each([
    ["an empty string", ""],
    ["one segment", "abc"],
    ["two segments", "abc.def"],
    ["four segments", "a.b.c.d"],
    ["a header that is not JSON", `${b64("not json")}.${b64("{}")}.${b64("x")}`],
    ["a payload that is not JSON", `${b64({ alg: AGENTPASS_JWS_ALG, typ: AGENTPASS_JWS_TYP })}.${b64("not json")}.${b64("x")}`],
    ["a payload with no issuer", `${b64({ alg: AGENTPASS_JWS_ALG, typ: AGENTPASS_JWS_TYP })}.${b64({})}.${b64("x")}`],
  ])("refuses malformed input: %s", async (_label, jws) => {
    await expect(verifyCredential(jws, { now: INSIDE })).rejects.toSatisfy(
      (error: unknown) => hasErrorCode(error, "InvalidJws") || hasErrorCode(error, "InvalidCredential"),
    );
  });
});

describe("REVISION-29DIC guard: credential validity window edges", () => {
  const issuer = Keypair.random();
  const agent = Keypair.random();

  it.each([
    ["exactly validFrom (inclusive)", FROM, undefined],
    ["1 ms before validFrom", "2026-08-31T23:59:59.999Z", "CredentialNotYetValid"],
    ["exactly validUntil (inclusive)", UNTIL, undefined],
    ["1 ms after validUntil", "2026-12-01T00:00:00.001Z", "CredentialExpired"],
  ] as const)("%s", async (_label, at, code) => {
    const { jws } = await signCredential(credentialFor(issuer, agent), issuer);

    if (code === undefined) {
      await expect(verifyCredential(jws, { now: new Date(at) })).resolves.toBeDefined();
    } else {
      await expectCode(jws, code, new Date(at));
    }
  });

  it("a forged AND expired credential reports the forgery, not the expiry (signature is checked before the clock)", async () => {
    const [header, payload, signature] = parts((await signCredential(credentialFor(issuer, agent), issuer)).jws);
    const flipped = Buffer.from(signature, "base64url");
    flipped[0] = (flipped[0] ?? 0) ^ 0xff;

    await expectCode(`${header}.${payload}.${flipped.toString("base64url")}`, "InvalidSignature", new Date("2030-01-01T00:00:00Z"));
  });
});

describe("REVISION-29DIC COR-16: a validity window that ends before it begins is not a credential", () => {
  const issuer = Keypair.random();
  const agent = Keypair.random();

  it("a correctly signed credential with validUntil before validFrom is refused as InvalidCredential", async () => {
    const jws = await forge({ ...credentialFor(issuer, agent), validFrom: UNTIL, validUntil: FROM }, issuer);

    await expectCode(jws, "InvalidCredential");
  });

  it("a window of zero length and an ordinary one still verify", async () => {
    const zero = await forge({ ...credentialFor(issuer, agent), validFrom: FROM, validUntil: FROM }, issuer);

    await expect(verifyCredential(zero, { now: new Date(FROM) })).resolves.toBeDefined();
    await expect(verifyCredential((await signCredential(credentialFor(issuer, agent), issuer)).jws, { now: INSIDE })).resolves.toBeDefined();
  });
});
