/**
 * REVISION-29DIC: tests for the UCP findings of docs/revision-29dic/vitrinee.md (VIT-03, VIT-04).
 * `it.fails` marks a real bug today: the assertion is the CORRECT behaviour and flips when it is fixed.
 */
import { MockStoreAdapter } from "@vitrinee/adapters";
import { UCP_REST_PREFIX } from "@vitrinee/core";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../app.js";
import { fakeFacilitator } from "../test/fake-facilitator.js";
import { AGENTPEY_PLATFORM_PROFILE, fakePlatformProfiles, fakeRegistry, testConfig } from "../test/fixtures.js";
import { listen } from "../test/listen.js";
import { SESSION_TTL_MS, MemoryCheckoutSessions } from "./sessions.js";

const READY = { line_items: [{ item: { id: "gorro-andes" }, quantity: 1 }] };

async function store(env: Record<string, string> = {}) {
  const registry = fakeRegistry();
  const clock = { now: new Date("2026-12-29T12:00:00.000Z") };
  const sessions = new MemoryCheckoutSessions();
  const app = createApp({
    platformProfiles: fakePlatformProfiles(),
    config: testConfig(env),
    adapter: new MockStoreAdapter(),
    facilitator: fakeFacilitator(),
    anchorer: registry.anchorer,
    registry: registry.registry,
    sessions,
    now: () => clock.now,
  });
  const { url, close } = await listen(app);
  const open = async (headers: Record<string, string> = {}) => {
    const res = await fetch(`${url}${UCP_REST_PREFIX}/checkout-sessions`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(READY) });
    return { status: res.status, body: (await res.json()) as { id?: string } };
  };
  return { open, close, clock, sessions };
}

/** The session map is private; its size is the only way to see whether anything ever removes an expired session. */
const storedCount = (sessions: MemoryCheckoutSessions): number => (sessions as unknown as { sessions: Map<string, unknown> }).sessions.size;

describe("VIT-03: anonymous checkout sessions are never swept or capped", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it.fails("expired sessions are removed once new ones are created (REVISION-29DIC VIT-03)", async () => {
    const s = await store();
    close = s.close;
    for (let i = 0; i < 20; i += 1) expect((await s.open()).status).toBe(201);
    expect(storedCount(s.sessions)).toBe(20);
    // A day later every one of them is long expired; the next creation is the natural moment to sweep.
    s.clock.now = new Date(s.clock.now.getTime() + SESSION_TTL_MS * 4);
    expect((await s.open()).status).toBe(201);
    expect(storedCount(s.sessions)).toBeLessThan(21);
  });

  it.fails("an anonymous caller that opens hundreds of sessions in a row is throttled at some point (REVISION-29DIC VIT-03)", async () => {
    const s = await store();
    close = s.close;
    const statuses: number[] = [];
    for (let i = 0; i < 300; i += 1) statuses.push((await s.open()).status);
    expect(statuses.some((status) => status === 429 || status === 503)).toBe(true);
  });

  it("a live session is kept and readable until it expires (guard)", async () => {
    const s = await store();
    close = s.close;
    const { body } = await s.open();
    expect(await s.sessions.get(body.id!)).toBeDefined();
  });
});

describe("VIT-04: ALLOWED_PLATFORMS is bypassed by naming an allowed platform in UCP-Agent", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it.fails("a request that only claims to be an allowed platform, with no proof of it, is refused (REVISION-29DIC VIT-04)", async () => {
    const s = await store({ ALLOWED_PLATFORMS: "https://agentpey.com" });
    close = s.close;
    // The header is written by the caller; nothing signed, no AP2 mandate.
    const claimed = await s.open({ "UCP-Agent": `profile="${AGENTPEY_PLATFORM_PROFILE}"` });
    expect(claimed.status).toBe(403);
  });

  it("a request that names no platform at all is refused when an allowlist is set (guard)", async () => {
    const s = await store({ ALLOWED_PLATFORMS: "https://agentpey.com" });
    close = s.close;
    expect((await s.open()).status).toBe(403);
  });
});
