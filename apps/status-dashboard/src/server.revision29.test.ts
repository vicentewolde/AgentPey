import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import type { Tenant } from "@agentpey/directory";

import { createStatusServer } from "./server.js";

const at = new Date("2026-09-11T12:00:00.000Z");
const tenant: Tenant = {
  id: "tenant_01J7QW8VQEJPAXEPAYSTATUS09",
  partnerId: "partner_01J7QW8VQEJPAXEPAYSTATUS09",
  externalRef: "rev29",
  label: "Rev29 tenant",
  status: "active",
  createdAt: at,
  updatedAt: at,
};

const servers: ReturnType<typeof createStatusServer>[] = [];

async function start(): Promise<string> {
  const server = createStatusServer({
    directory: {
      countFundedRails: async () => 0,
      findTenant: async (id) => (id === tenant.id ? tenant : undefined),
      listMandates: async () => [],
      listAgents: async () => [],
    },
    vaultFactory: async () => ({ list: () => [], verify: () => ({ ok: true }), spentOn: async () => "0" }),
    readRailBalance: async () => "0",
    reserveAddress: "GAK6E5E7L63ZYFZZZFXDTYVG6MVAKILSHI5FITGH5U4ORACEZQ4GFP2K",
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe("WEB-12: the status dashboard requires an operator credential", () => {
  // REVISION-29DIC WEB-12: createStatusServer has no authentication at all.
  it.fails("answers 401 to a tenant status request with no Authorization header (REVISION-29DIC WEB-12)", async () => {
    const baseUrl = await start();
    const response = await fetch(`${baseUrl}/api/status/mandates?tenantId=${tenant.id}`);
    expect(response.status).toBe(401);
  });

  it("is read only: a write method on a known route is refused", async () => {
    const baseUrl = await start();
    const response = await fetch(`${baseUrl}/api/status/mandates?tenantId=${tenant.id}`, { method: "DELETE" });
    expect(response.status).toBe(405);
  });

  it("an unknown tenant is a 404-class answer, not a crash", async () => {
    const baseUrl = await start();
    const response = await fetch(`${baseUrl}/api/status/vault/tenant_unknown`);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});
