/**
 * REVISION-29DIC: tests for the platform findings of docs/revision-29dic/vitrinee.md (VIT-05, VIT-10).
 * `it.fails` marks a real bug today: the assertion is the CORRECT behaviour and flips when it is fixed.
 */
import { randomBytes } from "node:crypto";

import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { MemoryComercioStore } from "./comercios.js";
import { createSecretBox, generateMasterKey } from "./secret-box.js";
import { StorefrontPool } from "./storefronts.js";
import { WalletSessions } from "./wallet-session.js";

describe("VIT-05: StorefrontPool.lookups grows with every distinct slug", () => {
  /** A comercio store that counts how many queries reach it. */
  function countingPool() {
    const inner = new MemoryComercioStore();
    const queries: string[] = [];
    const comercios = Object.assign(inner, {
      getBySlug: async (slug: string) => {
        queries.push(slug);
        return undefined;
      },
    });
    const pool = new StorefrontPool({ comercios, box: createSecretBox(generateMasterKey()), env: {}, ordersFor: () => ({ load: async () => [], save: async () => {} }) });
    return { pool, queries };
  }
  /** The cache is private; its size is the only way to see whether anything bounds it. */
  const cacheSize = (pool: StorefrontPool): number => (pool as unknown as { lookups: Map<string, unknown> }).lookups.size;

  it("keeps a bounded number of cached lookups however many distinct slugs are asked for (REVISION-29DIC VIT-05)", async () => {
    const { pool } = countingPool();
    for (let i = 0; i < 5_000; i += 1) await pool.get(`nope-${i}`);
    expect(cacheSize(pool)).toBeLessThanOrEqual(1_000);
  });

  it("answers an unknown slug as unknown, and asks the database once per TTL for the same slug (guard)", async () => {
    const { pool, queries } = countingPool();
    expect(await pool.get("ghost")).toBeUndefined();
    expect(await pool.get("ghost")).toBeUndefined();
    expect(queries).toEqual(["ghost"]);
  });
});

describe("VIT-10: 2000 pending login challenges lock every owner out", () => {
  const HOST = "vitrinee.test";

  it("an anonymous flood of challenges for random accounts does not stop a real owner from signing in (REVISION-29DIC VIT-10)", () => {
    const clock = { t: Date.parse("2026-12-29T12:00:00Z") };
    const sessions = new WalletSessions({ sessionKey: randomBytes(32), now: () => clock.t });
    for (let i = 0; i < 2_000; i += 1) sessions.issueChallenge(Keypair.random().publicKey(), HOST);
    const owner = Keypair.random().publicKey();
    expect(() => sessions.issueChallenge(owner, HOST)).not.toThrow();
  }, 30_000);

  it("challenges expire, so the ceiling is released five minutes later (guard)", () => {
    const clock = { t: Date.parse("2026-12-29T12:00:00Z") };
    const sessions = new WalletSessions({ sessionKey: randomBytes(32), now: () => clock.t });
    for (let i = 0; i < 2_000; i += 1) sessions.issueChallenge(Keypair.random().publicKey(), HOST);
    clock.t += 5 * 60_000 + 1;
    expect(() => sessions.issueChallenge(Keypair.random().publicKey(), HOST)).not.toThrow();
  }, 30_000);

  it("asking again replaces the account's earlier challenge (one live challenge per account)", () => {
    const sessions = new WalletSessions({ sessionKey: randomBytes(32) });
    const owner = Keypair.random().publicKey();
    const first = sessions.issueChallenge(owner, HOST);
    sessions.issueChallenge(owner, HOST);
    expect(() => sessions.verifyProof(owner, first.nonce, "AAAA")).toThrow(expect.objectContaining({ code: "WalletProofInvalid", message: expect.stringContaining("unknown") }));
  });

  it("a challenge is single use even when the signature is wrong (guard)", () => {
    const sessions = new WalletSessions({ sessionKey: randomBytes(32) });
    const owner = Keypair.random().publicKey();
    const { nonce } = sessions.issueChallenge(owner, HOST);
    expect(() => sessions.verifyProof(owner, nonce, "AAAA")).toThrow(expect.objectContaining({ code: "WalletProofInvalid" }));
    expect(() => sessions.verifyProof(owner, nonce, "AAAA")).toThrow(expect.objectContaining({ code: "WalletProofInvalid" }));
  });

  it("a session cookie stops working once its owner signs out, wherever a copy of it is (REVISION-29DIC VIT-15)", () => {
    const sessions = new WalletSessions({ sessionKey: randomBytes(32) });
    const owner = Keypair.random().publicKey();
    const cookie = sessions.sessionCookie(owner, true).split(";")[0]!;
    expect(sessions.readSession(cookie)).toBe(owner);
    sessions.revoke(cookie);
    expect(sessions.readSession(cookie)).toBeUndefined();
    // Another session of the same account is untouched.
    const other = sessions.sessionCookie(owner, true).split(";")[0]!;
    expect(sessions.readSession(other)).toBe(owner);
  });

  it("a session cookie with a tampered payload or MAC is not a session (guard)", () => {
    const sessions = new WalletSessions({ sessionKey: randomBytes(32) });
    const owner = Keypair.random().publicKey();
    const cookie = sessions.sessionCookie(owner, true).split(";")[0]!;
    expect(sessions.readSession(cookie)).toBe(owner);
    const [name, value] = cookie.split("=") as [string, string];
    const [payload, mac] = value.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify({ v: 1, sub: Keypair.random().publicKey(), exp: Date.now() + 1e9 })).toString("base64url");
    expect(sessions.readSession(`${name}=${forged}.${mac}`)).toBeUndefined();
    expect(sessions.readSession(`${name}=${payload}.${mac.slice(0, -2)}xx`)).toBeUndefined();
  });
});
