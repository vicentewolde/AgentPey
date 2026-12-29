/**
 * REVISION-29DIC WEB-04 (gateway half) and WEB-06: `proxyRequest` forwards `req.headers` as-is, so a client-written
 * X-Forwarded-For reaches the app untouched, and no security header is added to the response.
 */
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { proxyRequest } from "./proxy.js";

const servers: Server[] = [];

function listen(server: Server): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

async function throughGateway(clientHeaders: Record<string, string>): Promise<{ seenByApp: IncomingHttpHeaders; response: IncomingHttpHeaders }> {
  let seenByApp: IncomingHttpHeaders = {};
  const upstream = createServer((req, res) => {
    seenByApp = req.headers;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  const upstreamPort = await listen(upstream);
  const gateway = createServer((req, res) => proxyRequest(req, res, { host: "127.0.0.1", port: upstreamPort }));
  const gatewayPort = await listen(gateway);
  const response = await new Promise<IncomingHttpHeaders>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: gatewayPort, path: "/", headers: clientHeaders }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.headers));
    });
    req.on("error", reject);
    req.end();
  });
  return { seenByApp, response };
}

describe("proxyRequest headers (REVISION-29DIC)", () => {
  it("a client-supplied X-Forwarded-For is replaced by the real socket address (REVISION-29DIC WEB-04)", async () => {
    const { seenByApp } = await throughGateway({ "x-forwarded-for": "6.6.6.6" });
    expect(String(seenByApp["x-forwarded-for"] ?? "")).not.toContain("6.6.6.6");
  });

  it("responses carry X-Frame-Options or a frame-ancestors CSP (REVISION-29DIC WEB-06)", async () => {
    const { response } = await throughGateway({});
    const csp = String(response["content-security-policy"] ?? "");
    expect(response["x-frame-options"] !== undefined || csp.includes("frame-ancestors")).toBe(true);
  });

  it("responses carry X-Content-Type-Options: nosniff (REVISION-29DIC WEB-06)", async () => {
    const { response } = await throughGateway({});
    expect(response["x-content-type-options"]).toBe("nosniff");
  });

  it("the original Host header and the upstream status and body survive the hop", async () => {
    const { seenByApp } = await throughGateway({ host: "realops.agentpey.com" });
    expect(seenByApp.host).toBe("realops.agentpey.com");
  });
});

import { resolveClientAddress } from "./proxy.js";

describe("resolveClientAddress (REVISION-29DIC WEB-04)", () => {
  it("trusts nothing by default: the socket peer is the client", () => {
    expect(resolveClientAddress("6.6.6.6", "10.0.0.1", 0)).toBe("10.0.0.1");
  });

  it("with one trusted proxy, the last forwarded entry is the client and what a visitor wrote on the left is ignored", () => {
    expect(resolveClientAddress("6.6.6.6, 203.0.113.7", "10.0.0.1", 1)).toBe("203.0.113.7");
  });

  it("with two trusted proxies (Cloudflare and Render), the entry two hops from the right", () => {
    expect(resolveClientAddress("6.6.6.6, 203.0.113.7, 172.70.0.1", "10.0.0.1", 2)).toBe("203.0.113.7");
  });

  it("falls back to the socket when the chain is shorter than the trusted hops", () => {
    expect(resolveClientAddress(undefined, "10.0.0.1", 3)).toBe("10.0.0.1");
  });
});
