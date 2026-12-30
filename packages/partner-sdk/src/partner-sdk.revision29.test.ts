/**
 * REVISION-29DIC tests for `@agentpey/partner-sdk` (PAR-12, PAR-13, plus the Authorization-header invariant).
 * `fetch` is replaced by a recording stub: nothing leaves the process.
 *
 * `it.fails(...)` = a finding that is real today; the test asserts the CORRECT behaviour and flips when fixed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPartnerClient } from "./index.js";

const API_KEY = "ap_test_revision29-key";

function stubFetch(): { urls: string[]; headers: Headers[] } {
  const seen = { urls: [] as string[], headers: [] as Headers[] };
  vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
    seen.urls.push(String(input));
    seen.headers.push(new Headers(init?.headers));
    return new Response(JSON.stringify({ ok: true, data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  });
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PAR-12: the API key must not travel over plaintext http to a remote host", () => {
  it("rejects http:// to a public host at construction (REVISION-29DIC PAR-12)", () => {
    expect(() => createPartnerClient({ baseUrl: "http://api.partner.example", apiKey: API_KEY })).toThrowError(expect.objectContaining({ code: "ConfigError" }));
  });

  it("still allows http:// to loopback for local development (good invariant)", () => {
    expect(() => createPartnerClient({ baseUrl: "http://127.0.0.1:3000", apiKey: API_KEY })).not.toThrow();
    expect(() => createPartnerClient({ baseUrl: "http://localhost:3000", apiKey: API_KEY })).not.toThrow();
  });

  it("rejects non-http(s) schemes and empty keys (good invariant)", () => {
    expect(() => createPartnerClient({ baseUrl: "ftp://x.example", apiKey: API_KEY })).toThrowError(expect.objectContaining({ code: "ConfigError" }));
    expect(() => createPartnerClient({ baseUrl: "https://x.example", apiKey: "" })).toThrowError(expect.objectContaining({ code: "ConfigError" }));
  });
});

describe("PAR-13: a baseUrl path prefix is kept", () => {
  it("https://host/api + /v1/webhook_endpoints requests https://host/api/v1/webhook_endpoints (REVISION-29DIC PAR-13)", async () => {
    const seen = stubFetch();
    const client = createPartnerClient({ baseUrl: "https://host.example/api", apiKey: API_KEY });
    await client.listWebhookEndpoints();
    expect(seen.urls[0]).toBe("https://host.example/api/v1/webhook_endpoints");
  });

  it("without a prefix the request goes to /v1/... on the given host (good invariant)", async () => {
    const seen = stubFetch();
    const client = createPartnerClient({ baseUrl: "https://host.example", apiKey: API_KEY });
    await client.listWebhookEndpoints();
    expect(seen.urls[0]).toBe("https://host.example/v1/webhook_endpoints");
  });

  it("sends the key only as a Bearer Authorization header, never in the URL (good invariant)", async () => {
    const seen = stubFetch();
    const client = createPartnerClient({ baseUrl: "https://host.example", apiKey: API_KEY });
    await client.listWebhookEndpoints();
    expect(seen.headers[0]?.get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(seen.urls[0]).not.toContain(API_KEY);
  });
});
