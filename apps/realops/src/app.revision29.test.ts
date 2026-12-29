import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, describe, expect, it } from "vitest";

import { MAGIC_LINK_TTL_MS, createMemoryStore, hashToken, issueMagicLink, type RealOpsStore } from "./accounts.js";
import { SESSION_COOKIE, createRealOpsServer, type MagicLinkDelivery } from "./app.js";
import { TEST_TARGETS } from "./testing.js";

const servers: Server[] = [];
afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

interface Harness {
  readonly store: RealOpsStore;
  readonly baseUrl: string;
  readonly sent: { email: string; link: string }[];
  advance(ms: number): void;
}

async function start(options: { delivery?: MagicLinkDelivery; publicUrl?: string; secureCookies?: boolean } = {}): Promise<Harness> {
  const store = createMemoryStore();
  const sent: { email: string; link: string }[] = [];
  let clock = Date.now();
  const server = createRealOpsServer({
    store,
    targets: TEST_TARGETS,
    signalDeskUrl: "https://signaldesk.example",
    agentpeyBaseUrl: "https://agentpey.example",
    baseUrl: options.publicUrl ?? "http://127.0.0.1",
    delivery: options.delivery ?? { mode: "email", send: async (email, link) => void sent.push({ email, link }) },
    secureCookies: options.secureCookies ?? false,
    now: () => new Date(clock),
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { store, baseUrl: `http://127.0.0.1:${port}`, sent, advance: (ms) => void (clock += ms) };
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
    redirect: "manual",
  };
}

function localLink(harness: Harness, link: string): string {
  return link.replace(/^https?:\/\/[^/]+\//, `${harness.baseUrl}/`);
}

describe("WEB-02: unverified login must not be open in production", () => {
  // REVISION-29DIC WEB-02: onscreen mode over an https base URL logs in any email.
  it("refuses POST /entrar without verification when the base URL is https (REVISION-29DIC WEB-02)", async () => {
    const harness = await start({ delivery: { mode: "onscreen" }, publicUrl: "https://realops.example", secureCookies: true });
    const response = await fetch(`${harness.baseUrl}/entrar`, form({ email: "victim@example.com", alias: "Eve" }));

    // Correct behavior: no session cookie is handed out without proving the email.
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe("WEB-10: POST /entrar is rate limited", () => {
  // REVISION-29DIC WEB-10: no limit, every POST emails and creates an account.
  it("answers 429 on the fourth request for the same email and sends at most 3 links (REVISION-29DIC WEB-10)", async () => {
    const harness = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const response = await fetch(`${harness.baseUrl}/entrar`, form({ email: "target@example.com", alias: "Spam" }));
      statuses.push(response.status);
    }

    expect(statuses[3]).toBe(429);
    expect(harness.sent.length).toBeLessThanOrEqual(3);
  });
});

describe("WEB-15: the magic link", () => {
  // REVISION-29DIC WEB-15: GET redeems, so a link previewer burns it.
  it("a GET on the link does not consume it (REVISION-29DIC WEB-15)", async () => {
    const harness = await start();
    await fetch(`${harness.baseUrl}/entrar`, form({ email: "a@example.com", alias: "Ana" }));
    const link = localLink(harness, harness.sent[0]!.link);
    const token = link.split("/entrar/")[1]!;

    await fetch(link, { redirect: "manual" });

    const row = await harness.store.findMagicLink(hashToken(token));
    expect(row?.usedAt).toBeNull();
  });

  it("is single use: the second redemption of the same link is refused and gives no cookie", async () => {
    const harness = await start();
    await fetch(`${harness.baseUrl}/entrar`, form({ email: "b@example.com", alias: "Bea" }));
    const link = localLink(harness, harness.sent[0]!.link);

    const first = await fetch(link, { method: "POST", redirect: "manual" });
    const second = await fetch(link, { method: "POST", redirect: "manual" });

    expect(first.status).toBe(302);
    expect(first.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=`);
    expect(second.status).toBe(400);
    expect(second.headers.get("set-cookie")).toBeNull();
  });

  it("expires after 15 minutes", async () => {
    const harness = await start();
    await fetch(`${harness.baseUrl}/entrar`, form({ email: "c@example.com", alias: "Cai" }));
    const link = localLink(harness, harness.sent[0]!.link);

    harness.advance(MAGIC_LINK_TTL_MS + 1000);
    const response = await fetch(link, { method: "POST", redirect: "manual" });

    expect(MAGIC_LINK_TTL_MS).toBe(15 * 60 * 1000);
    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("an unknown token is refused", async () => {
    const harness = await start();
    const response = await fetch(`${harness.baseUrl}/entrar/${"A".repeat(43)}`, { redirect: "manual" });
    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("carries 256 bits of entropy and stores only the SHA-256 hash", async () => {
    const issued = issueMagicLink("acc_1", new Date());
    expect(Buffer.from(issued.token, "base64url")).toHaveLength(32);
    expect(issued.link.tokenHash).toBe(hashToken(issued.token));
    expect(issued.link.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(issued.link)).not.toContain(issued.token);
    expect(issueMagicLink("acc_1").token).not.toBe(issued.token);
  });

  it("the stored row (what a database leak would expose) cannot be used as a token", async () => {
    const harness = await start();
    await fetch(`${harness.baseUrl}/entrar`, form({ email: "d@example.com", alias: "Dan" }));
    const token = harness.sent[0]!.link.split("/entrar/")[1]!;
    const response = await fetch(`${harness.baseUrl}/entrar/${hashToken(token)}`, { redirect: "manual" });
    expect(response.status).toBe(400);
  });
});

describe("WEB-16: logout and session cookie", () => {
  // REVISION-29DIC WEB-16: GET /salir ends the session, so a cross-site <img> logs the person out.
  it("GET /salir does not end the session (REVISION-29DIC WEB-16)", async () => {
    const harness = await start();
    await fetch(`${harness.baseUrl}/entrar`, form({ email: "e@example.com", alias: "Eli" }));
    const login = await fetch(localLink(harness, harness.sent[0]!.link), { method: "POST", redirect: "manual" });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

    await fetch(`${harness.baseUrl}/salir`, { headers: { cookie }, redirect: "manual" });

    const agents = await fetch(`${harness.baseUrl}/agentes`, { headers: { cookie }, redirect: "manual" });
    expect(agents.status).toBe(200);
  });

  it("the session cookie is HttpOnly, SameSite=Lax, Path=/ and Secure when configured", async () => {
    const harness = await start({ secureCookies: true });
    await fetch(`${harness.baseUrl}/entrar`, form({ email: "f@example.com", alias: "Fay" }));
    const login = await fetch(localLink(harness, harness.sent[0]!.link), { method: "POST", redirect: "manual" });
    const setCookie = login.headers.get("set-cookie")!;

    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toMatch(/Max-Age=\d+/);
  });

  it("an anonymous visitor to /agentes is sent to sign in", async () => {
    const harness = await start();
    const response = await fetch(`${harness.baseUrl}/agentes`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/entrar");
  });

  it("POST /salir ends the session server side and clears the cookie", async () => {
    const harness = await start();
    await fetch(`${harness.baseUrl}/entrar`, form({ email: "g@example.com", alias: "Gus" }));
    const login = await fetch(localLink(harness, harness.sent[0]!.link), { method: "POST", redirect: "manual" });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

    const out = await fetch(`${harness.baseUrl}/salir`, { method: "POST", headers: { cookie }, redirect: "manual" });
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");

    const after = await fetch(`${harness.baseUrl}/agentes`, { headers: { cookie }, redirect: "manual" });
    expect(after.status).toBe(302);
  });
});

describe("HTML escaping of user data", () => {
  it("renders a hostile alias as text on the agents page", async () => {
    const harness = await start({ delivery: { mode: "onscreen" } });
    const alias = `<script>alert(1)</script>`;
    const login = await fetch(`${harness.baseUrl}/entrar`, form({ email: "h@example.com", alias }));
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

    const html = await (await fetch(`${harness.baseUrl}/agentes`, { headers: { cookie } })).text();

    expect(html).not.toContain(alias);
    expect(html).toContain("&lt;script&gt;");
  });

  it("does not reflect a hostile email into the sign-in error page unescaped", async () => {
    const harness = await start();
    const response = await fetch(`${harness.baseUrl}/entrar`, form({ email: `"><img src=x onerror=alert(1)>`, alias: "x" }));
    const html = await response.text();

    expect(response.status).toBe(400);
    expect(html).not.toContain("<img src=x onerror");
  });
});
