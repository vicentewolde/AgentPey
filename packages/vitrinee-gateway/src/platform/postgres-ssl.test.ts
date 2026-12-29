import { describe, expect, it } from "vitest";

import { sslConfigFor } from "./postgres.js";

describe("sslConfigFor (REVISION-29DIC PAR-04)", () => {
  const remote = "postgres://u:p@db.example/x";

  it("verifies the server certificate when a provider CA is configured", () => {
    expect(sslConfigFor(remote, "-----BEGIN CERTIFICATE-----")).toEqual({ ca: "-----BEGIN CERTIFICATE-----", rejectUnauthorized: true });
  });

  it("keeps the encrypted-but-unverified connection when no CA is configured", () => {
    expect(sslConfigFor(remote, undefined)).toEqual({ rejectUnauthorized: false });
    expect(sslConfigFor(remote, "")).toEqual({ rejectUnauthorized: false });
  });

  it("uses no TLS for localhost", () => {
    expect(sslConfigFor("postgres://u:p@localhost/x", "ca")).toBeUndefined();
  });
});
