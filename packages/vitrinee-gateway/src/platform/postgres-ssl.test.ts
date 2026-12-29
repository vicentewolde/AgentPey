import { describe, expect, it } from "vitest";

import { sslConfigFor, sslFor } from "./postgres.js";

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

describe("REVISION-29DIC VIT-08: sslFor", () => {
  it("leaves a local database without TLS", () => {
    expect(sslFor("postgres://u:p@localhost:5432/db")).toBeUndefined();
    expect(sslFor("postgres://u:p@127.0.0.1:5432/db")).toBeUndefined();
  });

  it("keeps TLS for a remote URL that only mentions localhost in the user or the query", () => {
    expect(sslFor("postgres://localhost:pw@db.remote.example/db")).toEqual({ rejectUnauthorized: false });
    expect(sslFor("postgres://u:p@db.remote.example/db?application_name=127.0.0.1")).toEqual({ rejectUnauthorized: false });
  });

  it("verifies the certificate when the CA is given", () => {
    expect(sslFor("postgres://u:p@db.remote.example/db", "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----")).toMatchObject({ rejectUnauthorized: true });
  });
});
