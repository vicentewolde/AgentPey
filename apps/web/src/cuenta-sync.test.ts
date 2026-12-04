import { signStellarMessage } from "@agentpass/core";
import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { CUENTA_TOKEN_TTL_MS, createMemoryCuentaStore, hashToken, routeCuenta, type CuentaDeps } from "./cuenta-sync.js";

const message = (nonce: string) => `AgentPey quiere confirmar que controlás esta wallet.\nNonce: ${nonce}`;
const doc = (ct = "AAAA") => ({ v: 1, kdf: "PBKDF2-SHA256-600000", salt: "c2FsdHNhbHRzYWx0c2FsdA==", iv: "aXZpdml2aXZpdml2", ct, at: "2026-12-04T00:00:00.000Z" });

function setup() {
  let clock = 1_000_000;
  const now = () => clock;
  const store = createMemoryCuentaStore(now);
  const nonces = new Set<string>();
  const deps: CuentaDeps = {
    store: async () => store,
    takeChallenge: async (nonce) => nonces.delete(nonce),
    challengeMessage: message,
    now,
  };
  const call = (method: string, pathname: string, body: unknown = {}, token?: string) =>
    routeCuenta({ method, pathname, authorization: token === undefined ? undefined : `Bearer ${token}`, body: async () => body }, deps);
  async function signIn(wallet: Keypair, nonce = `n-${Math.random()}`): Promise<string> {
    nonces.add(nonce);
    const answer = await call("POST", "/api/cuenta/sesion", { address: wallet.publicKey(), nonce, signature: signStellarMessage(wallet, message(nonce)) });
    expect(answer?.status).toBe(200);
    return answer?.body.token as string;
  }
  return { call, signIn, nonces, store, advance: (ms: number) => (clock += ms) };
}

describe("Cuenta global sync (T210)", () => {
  it("ignores other paths", async () => {
    expect(await setup().call("GET", "/api/otra")).toBeUndefined();
  });

  it("signs in with a SEP-53 signature and stores only the token's hash", async () => {
    const { signIn, store } = setup();
    const wallet = Keypair.random();
    const token = await signIn(wallet);
    expect(await store.addressFor(hashToken(token))).toBe(wallet.publicKey());
    expect(await store.addressFor(token)).toBeUndefined();
  });

  it("refuses a used challenge, another wallet's signature, and a malformed address", async () => {
    const { call, nonces } = setup();
    const wallet = Keypair.random();
    nonces.add("a");
    const forged = await call("POST", "/api/cuenta/sesion", { address: wallet.publicKey(), nonce: "a", signature: signStellarMessage(Keypair.random(), message("a")) });
    expect(forged).toMatchObject({ status: 400, body: { code: "InvalidSignature" } });
    const replay = await call("POST", "/api/cuenta/sesion", { address: wallet.publicKey(), nonce: "a", signature: signStellarMessage(wallet, message("a")) });
    expect(replay).toMatchObject({ status: 400, body: { code: "InvalidArguments" } });
    nonces.add("b");
    expect(await call("POST", "/api/cuenta/sesion", { address: "GBAD", nonce: "b", signature: "x" })).toMatchObject({ status: 400 });
  });

  it("needs a live token to read or write", async () => {
    const { call, signIn, advance } = setup();
    expect(await call("GET", "/api/cuenta/boveda")).toMatchObject({ status: 401 });
    expect(await call("GET", "/api/cuenta/boveda", {}, "x".repeat(43))).toMatchObject({ status: 401 });
    const token = await signIn(Keypair.random());
    expect(await call("GET", "/api/cuenta/boveda", {}, token)).toMatchObject({ status: 200, body: { doc: null, rev: 0 } });
    advance(CUENTA_TOKEN_TTL_MS + 1);
    expect(await call("GET", "/api/cuenta/boveda", {}, token)).toMatchObject({ status: 401 });
  });

  it("keeps each wallet's notebook apart", async () => {
    const { call, signIn } = setup();
    const alice = await signIn(Keypair.random());
    const bob = await signIn(Keypair.random());
    expect(await call("PUT", "/api/cuenta/boveda", { doc: doc("QUxJQ0U="), rev: 0 }, alice)).toMatchObject({ status: 200, body: { rev: 1 } });
    expect(await call("GET", "/api/cuenta/boveda", {}, bob)).toMatchObject({ body: { doc: null, rev: 0 } });
    expect(await call("GET", "/api/cuenta/boveda", {}, alice)).toMatchObject({ body: { doc: doc("QUxJQ0U="), rev: 1 } });
  });

  it("refuses a write made on an older revision, with the current one", async () => {
    const { call, signIn } = setup();
    const token = await signIn(Keypair.random());
    await call("PUT", "/api/cuenta/boveda", { doc: doc(), rev: 0 }, token);
    expect(await call("PUT", "/api/cuenta/boveda", { doc: doc("QkJCQg=="), rev: 1 }, token)).toMatchObject({ status: 200, body: { rev: 2 } });
    expect(await call("PUT", "/api/cuenta/boveda", { doc: doc("Q0NDQw=="), rev: 1 }, token)).toMatchObject({ status: 409, body: { code: "Conflict", rev: 2 } });
  });

  it("accepts only an encrypted document: no extra fields, no plain JSON", async () => {
    const { call, signIn } = setup();
    const token = await signIn(Keypair.random());
    expect(await call("PUT", "/api/cuenta/boveda", { doc: { ...doc(), cuentas: [] }, rev: 0 }, token)).toMatchObject({ status: 400 });
    expect(await call("PUT", "/api/cuenta/boveda", { doc: { ...doc(), ct: "{\"cuentas\":[]}" }, rev: 0 }, token)).toMatchObject({ status: 400 });
  });

  it("closes a session", async () => {
    const { call, signIn } = setup();
    const token = await signIn(Keypair.random());
    expect(await call("DELETE", "/api/cuenta/sesion", {}, token)).toMatchObject({ status: 200 });
    expect(await call("GET", "/api/cuenta/boveda", {}, token)).toMatchObject({ status: 401 });
  });
});
