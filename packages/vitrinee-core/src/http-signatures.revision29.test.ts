/**
 * REVISION-29DIC: VIT-16 (docs/revision-29dic/vitrinee.md) and a few invariants of the verifier.
 * `it.fails` marks a real bug today: the assertion is the CORRECT behaviour and flips when it is fixed.
 */
import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import { signedWebhookHeaders, verifyHttpMessageSignature, type EcPrivateJwk, type EcPublicJwk } from "./http-signatures.js";

function p256(kid: string): { privateJwk: EcPrivateJwk; publicJwk: EcPublicJwk & { kid: string } } {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" }) as { x: string; y: string; d: string };
  return { privateJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d, kid }, publicJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, kid } };
}

const store = p256("did:stellar:testnet:GSTORE#ucp-p256");
const url = "https://agentpey.com/ucp/webhooks/orders";
const body = JSON.stringify({ id: "ord_1", checkout_id: "cs_1" });
const NOW = 1_800_000_000;

const sign = (created: number) =>
  signedWebhookHeaders({
    url,
    body,
    profileUrl: "https://tienda.vitrinee.agentpey.com/.well-known/ucp",
    webhookId: "4a3c9f8e-1b2d-4c5e-8f7a-0b1c2d3e4f5a",
    webhookTimestamp: created,
    created,
    key: { privateJwk: store.privateJwk, kid: store.publicJwk.kid },
  });

const check = (headers: Record<string, string>, extra: { now?: number } = {}) =>
  verifyHttpMessageSignature({ method: "POST", url, headers, body, keyFor: (kid) => (kid === store.publicJwk.kid ? store.publicJwk : undefined), ...extra });

describe("VIT-16: verifyHttpMessageSignature does not require freshness", () => {
  it.fails("a signature created a day ago is refused when the verifier says what time it is (REVISION-29DIC VIT-16)", () => {
    const old = sign(NOW - 86_400);
    expect(check(old, { now: NOW })).toEqual({ ok: false, reason: "expired" });
  });

  it("a signature created just now verifies, and reports when it was created (guard)", () => {
    expect(check(sign(NOW), { now: NOW })).toMatchObject({ ok: true, created: NOW });
  });
});

describe("verifier invariants", () => {
  it("refuses a body edited after signing (digest), whatever the time", () => {
    const headers = sign(NOW);
    expect(verifyHttpMessageSignature({ method: "POST", url, headers, body: `${body} `, keyFor: () => store.publicJwk })).toEqual({ ok: false, reason: "digest_mismatch" });
  });

  it("refuses a request with no signature at all", () => {
    const unsigned = Object.fromEntries(Object.entries(sign(NOW)).filter(([name]) => name !== "signature" && name !== "signature-input"));
    expect(check(unsigned)).toEqual({ ok: false, reason: "missing_signature" });
  });

  it("refuses a signature that covers fewer components than the request needs", () => {
    const headers = sign(NOW);
    const narrowed = { ...headers, "signature-input": headers["signature-input"]!.replace('"content-digest" ', "") };
    expect(check(narrowed)).toMatchObject({ ok: false });
  });

  it("refuses a signature whose key id the signer does not publish", () => {
    expect(verifyHttpMessageSignature({ method: "POST", url, headers: sign(NOW), body, keyFor: () => undefined })).toEqual({ ok: false, reason: "key_not_found" });
  });

  it("refuses a swapped signature value (valid shape, other bytes)", () => {
    const headers = sign(NOW);
    const forged = { ...headers, signature: `sig1=:${Buffer.alloc(64, 7).toString("base64")}:` };
    expect(check(forged)).toEqual({ ok: false, reason: "bad_signature" });
  });
});
