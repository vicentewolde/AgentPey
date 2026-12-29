import { describe, expect, it } from "vitest";

import { createAuditRequestLimiter } from "./audit-requests.js";
import { clientAddress } from "./client-address.js";

const socket = { remoteAddress: "10.0.0.9" } as never;

describe("clientAddress (REVISION-29DIC WEB-04)", () => {
  it("reads the last forwarded entry, not the one the visitor wrote", () => {
    expect(clientAddress({ headers: { "x-forwarded-for": "1.1.1.1, 9.9.9.9" }, socket })).toBe("9.9.9.9");
  });

  it("falls back to the socket peer", () => {
    expect(clientAddress({ headers: {}, socket })).toBe("10.0.0.9");
  });
});

describe("createAuditRequestLimiter memory bound (REVISION-29DIC WEB-04)", () => {
  it("stays bounded after 20k distinct keys and still limits a repeated one", () => {
    const limiter = createAuditRequestLimiter({ maxPerWindow: 2, windowMs: 3_600_000, clock: () => 1_000 });
    for (let i = 0; i < 20_000; i += 1) limiter.allow(`ip-${i}`);
    expect(limiter.allow("ip-19999")).toBe(true);
    expect(limiter.allow("ip-19999")).toBe(false);
  });
});
