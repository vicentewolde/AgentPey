import { describe, expect, it } from "vitest";

import { sslFor } from "./postgres.js";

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
