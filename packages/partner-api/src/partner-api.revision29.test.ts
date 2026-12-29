/**
 * REVISION-29DIC regression tests for `@agentpey/partner-api`
 * (PAR-03, PAR-14/COM-03 address list, PAR-15, PAR-16, plus the good invariants).
 *
 * `it.fails(...)` = a finding that is real today: the test asserts the CORRECT behaviour, so the suite is green now
 * and the test starts failing (flip it to `it`) once the finding is fixed.
 */
import { createHmac } from "node:crypto";

import { hasErrorCode } from "@agentpass/core";
import type { ApiKey } from "@agentpey/directory";
import { describe, expect, it, vi } from "vitest";

import { authorizeRequest } from "./auth.js";
import { toErrorEnvelope } from "./envelope.js";
import { canonicalize, hashRequestBody, resolveIdempotency, type IdempotencyRecord } from "./idempotency.js";
import { requireAllowedReturnUrl, returnOriginSchema } from "./return-urls.js";
import { assertWebhookUrlShape, isPrivateAddress } from "./webhook-url.js";
import { signWebhookPayload, verifyWebhookSignature, WEBHOOK_REPLAY_WINDOW_MS } from "./webhooks.js";

/** Addresses the public internet never routes to. Each must be classified private. */
const MUST_BE_PRIVATE: readonly (readonly [string, string])[] = [
  ["::ffff:10.0.0.1", "v4-mapped RFC1918"],
  ["::ffff:172.16.0.1", "v4-mapped RFC1918 /12"],
  ["::ffff:192.168.0.1", "v4-mapped RFC1918 /16"],
  ["::ffff:100.64.0.1", "v4-mapped CGNAT"],
  ["::ffff:169.254.169.254", "v4-mapped metadata endpoint"],
  ["::ffff:0.0.0.0", "v4-mapped unspecified"],
  ["::ffff:7f00:1", "v4-mapped loopback, hex form"],
  ["::ffff:a00:1", "v4-mapped 10.0.0.1, hex form"],
  ["::ffff:c0a8:1", "v4-mapped 192.168.0.1, hex form"],
  ["::ffff:a9fe:a9fe", "v4-mapped metadata endpoint, hex form"],
  ["100.64.0.0", "CGNAT low edge"],
  ["100.127.255.255", "CGNAT high edge"],
  ["169.254.0.1", "link-local"],
  ["169.254.169.254", "cloud metadata"],
  ["0.0.0.0", "unspecified"],
  ["192.0.0.1", "192.0.0.0/24 IETF protocol assignments"],
  ["fc00::1", "unique local fc00::/7"],
  ["fdff:ffff::1", "unique local fc00::/7 top"],
  ["fe80::1", "link-local fe80::/10"],
  ["::1", "IPv6 loopback"],
  ["::", "IPv6 unspecified"],
  ["ff02::1", "multicast"],
];

/** Real gaps today (REVISION-29DIC PAR-14): the list misses these ranges. */
const GAPS: readonly (readonly [string, string])[] = [
  ["198.18.0.1", "198.18.0.0/15 benchmarking, low half"],
  ["198.19.255.255", "198.18.0.0/15 benchmarking, high half"],
  ["febf::1", "link-local fe80::/10 top"],
  ["64:ff9b::7f00:1", "NAT64 embedding 127.0.0.1"],
  ["2002:7f00:1::", "6to4 embedding 127.0.0.1"],
  ["100::1", "IPv6 discard-only 100::/64"],
  ["::7f00:1", "IPv4-compatible loopback"],
];

describe("PAR-14 / COM-03: isPrivateAddress covers every non-public range", () => {
  it.each(MUST_BE_PRIVATE)("classifies %s as private (%s)", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.fails.each(GAPS)("classifies %s as private (%s) (REVISION-29DIC PAR-14)", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it("does not over-block ordinary public addresses", () => {
    for (const address of ["1.1.1.1", "8.8.8.8", "100.63.255.255", "100.128.0.0", "198.17.255.255", "198.20.0.0", "::ffff:8.8.8.8", "2606:4700:4700::1111"]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });
});

describe("COM-03: odd IPv4 spellings are normalised by URL parsing and refused at registration", () => {
  it.each([
    ["https://2130706433/", "decimal 127.0.0.1"],
    ["https://0x7f000001/", "hex 127.0.0.1"],
    ["https://0177.0.0.1/", "octal 127.0.0.1"],
    ["https://127.1/", "short form 127.0.0.1"],
    ["https://0/", "0.0.0.0"],
    ["https://[::ffff:7f00:1]/", "v4-mapped loopback literal"],
    ["https://[::ffff:10.0.0.1]/", "v4-mapped 10.0.0.1 literal"],
    ["https://[fc00::1]/", "unique-local literal"],
    ["https://[fe80::1]/", "link-local literal"],
    ["https://100.64.0.1/", "CGNAT literal"],
    ["https://198.18.0.1/", "benchmarking literal"],
  ])("refuses %s (%s)", (url) => {
    expect(() => assertWebhookUrlShape(url)).toThrowError(expect.objectContaining({ code: "WebhookUrlNotAllowed" }));
  });
});

describe("PAR-03: untyped errors must not leak their text to the partner", () => {
  it.fails("toErrorEnvelope hides the message of a non-AgentPassError (REVISION-29DIC PAR-03)", () => {
    const envelope = toErrorEnvelope(new Error("connect ECONNREFUSED 10.0.0.5:5432 (db.internal)"));
    expect(envelope.message).not.toContain("10.0.0.5");
    expect(envelope.message).not.toContain("ECONNREFUSED");
  });

  it("still gives typed errors their code and message (good invariant)", () => {
    const envelope = toErrorEnvelope(new (class extends Error {})("x"));
    expect(envelope.code).toBe("unknown");
    expect(envelope.ok).toBe(false);
  });
});

describe("PAR-15: canonicalize must not depend on the process locale", () => {
  it.fails("orders keys by UTF-16 code unit, not localeCompare (REVISION-29DIC PAR-15)", () => {
    // Code-unit order puts "B" (0x42) before "a" (0x61); ICU localeCompare puts "a" before "B".
    expect(Object.keys(canonicalize({ a: 1, B: 2 }) as Record<string, number>)).toEqual(["B", "a"]);
  });

  it("hashes bodies with reordered keys identically (good invariant)", () => {
    expect(hashRequestBody({ a: 1, b: { y: 1, x: 2 } })).toBe(hashRequestBody({ b: { x: 2, y: 1 }, a: 1 }));
  });
});

describe("PAR-16: return_url origins", () => {
  it.fails("a registered origin must be https (REVISION-29DIC PAR-16)", () => {
    expect(returnOriginSchema.safeParse("http://shop.example").success).toBe(false);
  });

  it.fails("a return_url over http to a public host is refused (REVISION-29DIC PAR-16)", () => {
    expect(() => requireAllowedReturnUrl("http://shop.example/done", ["http://shop.example"])).toThrow();
  });

  it("an https origin registered exactly is accepted, a lookalike or credentialed host is not (good invariant)", () => {
    expect(requireAllowedReturnUrl("https://shop.example/done", ["https://shop.example"])).toBe("https://shop.example/done");
    for (const bad of ["https://shop.example.attacker.test/x", "https://shop.example@attacker.test/x", "javascript:alert(1)"]) {
      expect(() => requireAllowedReturnUrl(bad, ["https://shop.example"]), bad).toThrowError(
        expect.objectContaining({ code: "ReturnUrlNotAllowed" }),
      );
    }
  });
});

describe("good invariants: API-key authorisation", () => {
  const SECRET = "ap_test_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const key: ApiKey = {
    id: "apk_00000000000000000000000000",
    partnerId: "ptn_00000000000000000000000000",
    name: "k",
    keyHash: "0".repeat(64),
    scopes: ["tenants:read"],
    createdAt: new Date("2026-01-01T00:00:00Z"),
    revokedAt: null,
  };

  it("an unknown or revoked secret and a malformed header both answer InvalidApiKey (no oracle between them)", async () => {
    const none = vi.fn().mockResolvedValue(undefined);
    await expect(authorizeRequest(`Bearer ${SECRET}`, "tenants:read", none)).rejects.toSatisfy((e: unknown) => hasErrorCode(e, "InvalidApiKey"));
    await expect(authorizeRequest("Bearer nope", "tenants:read", none)).rejects.toSatisfy((e: unknown) => hasErrorCode(e, "InvalidApiKey"));
  });

  it("a database failure during authenticate fails closed as InvalidApiKey", async () => {
    const boom = vi.fn().mockRejectedValue(new Error("pg down"));
    await expect(authorizeRequest(`Bearer ${SECRET}`, "tenants:read", boom)).rejects.toSatisfy((e: unknown) => hasErrorCode(e, "InvalidApiKey"));
  });

  it("a key without the scope is refused with ScopeNotGranted", async () => {
    await expect(authorizeRequest(`Bearer ${SECRET}`, "payments:authorize", async () => key)).rejects.toSatisfy((e: unknown) =>
      hasErrorCode(e, "ScopeNotGranted"),
    );
  });
});

describe("good invariants: webhook HMAC and replay window", () => {
  const SECRET = "whsec_test";
  const BODY = '{"type":"purchase.settled"}';
  const NOW = 1_800_000_000_000;

  it("accepts a fresh signature and a signature exactly at the 5-minute edge", () => {
    expect(verifyWebhookSignature(SECRET, signWebhookPayload(SECRET, NOW, BODY), BODY, NOW)).toEqual({ ok: true });
    const edge = NOW - WEBHOOK_REPLAY_WINDOW_MS;
    expect(verifyWebhookSignature(SECRET, signWebhookPayload(SECRET, edge, BODY), BODY, NOW)).toEqual({ ok: true });
  });

  it("rejects 1 ms past the window in both directions as stale", () => {
    const old = NOW - WEBHOOK_REPLAY_WINDOW_MS - 1;
    const future = NOW + WEBHOOK_REPLAY_WINDOW_MS + 1;
    expect(verifyWebhookSignature(SECRET, signWebhookPayload(SECRET, old, BODY), BODY, NOW)).toEqual({ ok: false, reason: "stale-timestamp" });
    expect(verifyWebhookSignature(SECRET, signWebhookPayload(SECRET, future, BODY), BODY, NOW)).toEqual({ ok: false, reason: "stale-timestamp" });
  });

  it("rejects a wrong secret, a tampered body and a re-stamped timestamp as bad-signature", () => {
    const header = signWebhookPayload(SECRET, NOW, BODY);
    expect(verifyWebhookSignature("other", header, BODY, NOW)).toEqual({ ok: false, reason: "bad-signature" });
    expect(verifyWebhookSignature(SECRET, header, `${BODY} `, NOW)).toEqual({ ok: false, reason: "bad-signature" });
    const restamped = header.replace(`t=${NOW}`, `t=${NOW + 1}`);
    expect(verifyWebhookSignature(SECRET, restamped, BODY, NOW)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("rejects a malformed header, and the signature really is HMAC-SHA256 over `${t}.${body}`", () => {
    expect(verifyWebhookSignature(SECRET, "garbage", BODY, NOW)).toEqual({ ok: false, reason: "malformed-header" });
    const expected = createHmac("sha256", SECRET).update(`${NOW}.${BODY}`, "utf8").digest("hex");
    expect(signWebhookPayload(SECRET, NOW, BODY)).toBe(`t=${NOW},v1=${expected}`);
  });
});

describe("good invariants: resolveIdempotency decision", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const body = { tenant_id: "t" };
  const record = (createdAt: Date, requestHash = hashRequestBody(body)): IdempotencyRecord => ({
    partnerId: "p",
    key: "k",
    requestHash,
    responseStatus: 201,
    responseBody: {},
    createdAt,
  });

  it("replays inside the TTL, conflicts on a different body, proceeds once expired", async () => {
    const fresh = record(new Date(now.getTime() - 60_000));
    await expect(resolveIdempotency({ partnerId: "p", idempotencyKeyHeader: "k", body, lookup: async () => fresh, now })).resolves.toEqual({ kind: "replay", record: fresh });
    await expect(resolveIdempotency({ partnerId: "p", idempotencyKeyHeader: "k", body: { other: 1 }, lookup: async () => fresh, now })).rejects.toSatisfy((e: unknown) =>
      hasErrorCode(e, "IdempotencyKeyConflict"),
    );
    const stale = record(new Date(now.getTime() - 25 * 60 * 60 * 1000));
    await expect(resolveIdempotency({ partnerId: "p", idempotencyKeyHeader: "k", body, lookup: async () => stale, now })).resolves.toEqual({ kind: "proceed" });
  });
});
