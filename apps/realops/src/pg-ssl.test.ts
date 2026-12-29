import { describe, expect, it } from "vitest";

import { buildPgSsl } from "./pg-ssl.js";

describe("buildPgSsl (REVISION-29DIC WEB-11)", () => {
  it("verifies the server when a CA is set", () => {
    expect(buildPgSsl({ POSTGRES_CA_CERT: "PEM" })).toEqual({ ca: "PEM", rejectUnauthorized: true });
  });

  it("keeps the compatibility mode when no CA is set and verification is not required", () => {
    expect(buildPgSsl({})).toEqual({ rejectUnauthorized: false });
    expect(buildPgSsl({ POSTGRES_CA_CERT: "" })).toEqual({ rejectUnauthorized: false });
  });

  it("refuses a missing CA when verified TLS is required", () => {
    expect(() => buildPgSsl({ POSTGRES_REQUIRE_VERIFIED_TLS: "1" })).toThrowError(expect.objectContaining({ code: "ConfigError" }));
    expect(buildPgSsl({ POSTGRES_REQUIRE_VERIFIED_TLS: "1", POSTGRES_CA_CERT: "PEM" })).toEqual({ ca: "PEM", rejectUnauthorized: true });
  });
});
