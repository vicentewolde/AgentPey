// Same helper as apps/web/src/pg-ssl.ts: each app is a separate package, so it is kept as a copy (REVISION-29DIC WEB-11).
import { AgentPassError } from "@agentpass/core";

/**
 * The TLS options for a Postgres `Pool`, built in one place (REVISION-29DIC WEB-11).
 *
 * - `POSTGRES_CA_CERT` set: the server certificate is verified against it.
 * - Not set: the pilot's documented compatibility mode, encrypted but not authenticated, unless
 *   `POSTGRES_REQUIRE_VERIFIED_TLS=1`, which turns the missing CA into a `ConfigError` so a deployment can refuse it.
 */
export function buildPgSsl(env: Readonly<Record<string, string | undefined>> = process.env): { ca: string; rejectUnauthorized: true } | { rejectUnauthorized: false } {
  const ca = env.POSTGRES_CA_CERT;
  if (ca !== undefined && ca !== "") return { ca, rejectUnauthorized: true };
  if (env.POSTGRES_REQUIRE_VERIFIED_TLS === "1") {
    throw new AgentPassError("ConfigError", "POSTGRES_REQUIRE_VERIFIED_TLS=1 but POSTGRES_CA_CERT is not set", {
      details: { key: "POSTGRES_CA_CERT" },
    });
  }
  return { rejectUnauthorized: false };
}
