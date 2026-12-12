import { generateKeyPairSync, sign } from "node:crypto";

import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { MAX_PENDING, MAX_SKEW_MS, agentSigned, createMemoryBuzonStore, routeBuzon, type BuzonDeps } from "./cuenta-buzon.js";

const pub = { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" };

function agent() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url").toString("base64");
  return { id: raw, sign: (payload: string) => sign(null, Buffer.from(payload, "utf8"), privateKey).toString("base64") };
}

function setup() {
  let clock = Date.parse("2026-12-12T12:00:00Z");
  const store = createMemoryBuzonStore();
  const sessions = new Map<string, string>();
  const deps: BuzonDeps = { store: async () => store, addressFor: async (a) => sessions.get(a ?? ""), now: () => clock };
  const call = (method: string, pathname: string, body: unknown = {}, auth?: string) => routeBuzon({ method, pathname, authorization: auth, body: async () => body }, deps);
  const login = (wallet: string) => {
    const auth = `Bearer t-${wallet}`;
    sessions.set(auth, wallet);
    return auth;
  };
  const payload = (wallet: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ v: 1, wallet, at: new Date(clock).toISOString(), epk: pub, iv: "aXZpdml2aXZpdml2", ct: "Y2lmcmFkbw==", ...extra });
  return { call, login, payload, advance: (ms: number) => (clock += ms) };
}

describe("Cuenta global mailbox", () => {
  it("ignores other paths", async () => {
    expect(await setup().call("GET", "/api/cuenta/boveda")).toBeUndefined();
  });

  it("files the public key and agents under the signed-in wallet, and shows only the key publicly", async () => {
    const { call, login } = setup();
    const wallet = Keypair.random().publicKey();
    const a = agent();
    expect((await call("PUT", "/api/cuenta/buzon/config", { pub, agentes: [a.id] }))?.status).toBe(401);
    expect((await call("PUT", "/api/cuenta/buzon/config", { pub, agentes: [a.id] }, login(wallet)))?.status).toBe(200);
    const open = await call("GET", `/api/cuenta/buzon/llave/${wallet}`);
    expect(open?.status).toBe(200);
    expect(open?.body).toEqual({ ok: true, pub });
    expect((await call("PUT", "/api/cuenta/buzon/config", { pub: { kty: "EC", crv: "P-384", x: pub.x, y: pub.y }, agentes: [] }, login(wallet)))?.status).toBe(400);
  });

  it("takes a delivery only from an authorized agent with a good signature, and refuses replays and stale ones", async () => {
    const { call, login, payload, advance } = setup();
    const wallet = Keypair.random().publicKey();
    const auth = login(wallet);
    const ok = agent();
    const stranger = agent();
    await call("PUT", "/api/cuenta/buzon/config", { pub, agentes: [ok.id] }, auth);

    const p = payload(wallet);
    expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: p, agente: stranger.id, firma: stranger.sign(p) }))?.status).toBe(403);
    expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: p, agente: ok.id, firma: stranger.sign(p) }))?.status).toBe(400);
    const first = await call("POST", "/api/cuenta/buzon/entrega", { payload: p, agente: ok.id, firma: ok.sign(p) });
    expect(first?.body).toMatchObject({ ok: true, repetida: false });
    expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: p, agente: ok.id, firma: ok.sign(p) }))?.body).toMatchObject({ repetida: true });

    advance(MAX_SKEW_MS + 1000);
    expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: p, agente: ok.id, firma: ok.sign(p) }))?.status).toBe(400);

    const listed = await call("GET", "/api/cuenta/buzon", {}, auth);
    expect((listed?.body.entregas as unknown[]).length).toBe(1);
    expect((await call("GET", "/api/cuenta/buzon", {}, login(Keypair.random().publicKey())))?.body.entregas).toEqual([]);
    const id = first?.body.id as string;
    expect((await call("DELETE", "/api/cuenta/buzon", { ids: [id] }, auth))?.body).toEqual({ ok: true, borradas: 1 });
    expect(((await call("GET", "/api/cuenta/buzon", {}, auth))?.body.entregas as unknown[]).length).toBe(0);
  });

  it("refuses a delivery for a wallet without a mailbox, a tampered payload and a full mailbox", async () => {
    const { call, login, payload } = setup();
    const wallet = Keypair.random().publicKey();
    const a = agent();
    const p = payload(wallet);
    expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: p, agente: a.id, firma: a.sign(p) }))?.status).toBe(403);
    const auth = login(wallet);
    await call("PUT", "/api/cuenta/buzon/config", { pub, agentes: [a.id] }, auth);
    const tampered = p.replace("Y2lmcmFkbw==", "b3Rybw==");
    expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: tampered, agente: a.id, firma: a.sign(p) }))?.status).toBe(400);
    for (let i = 0; i < MAX_PENDING; i++) {
      const q = payload(wallet, { ct: Buffer.from(`c${i}`).toString("base64") });
      expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: q, agente: a.id, firma: a.sign(q) }))?.status).toBe(200);
    }
    const extra = payload(wallet, { ct: "ZXh0cmE=" });
    expect((await call("POST", "/api/cuenta/buzon/entrega", { payload: extra, agente: a.id, firma: a.sign(extra) }))?.status).toBe(429);
  });

  it("checks Ed25519 signatures with the raw public key", () => {
    const a = agent();
    expect(agentSigned(a.id, "hola", a.sign("hola"))).toBe(true);
    expect(agentSigned(a.id, "hola!", a.sign("hola"))).toBe(false);
    expect(agentSigned("AAAA", "hola", a.sign("hola"))).toBe(false);
  });
});
