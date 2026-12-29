/** A configuration the process must not start with (typed, so callers can tell it from a runtime failure). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * TLS settings for the Postgres pool (COM-07). Local databases get none. With `POSTGRES_CA_CERT` the server's
 * certificate is verified against it. Without it the connection is encrypted but unverified, as before, unless
 * `POSTGRES_REQUIRE_CA=1`, which refuses to start: set it once the CA is deployed.
 *
 * @throws ConfigError when `POSTGRES_REQUIRE_CA=1` and no CA is set.
 */
export function postgresSsl(url: string, env: Record<string, string | undefined>): { ca?: string; rejectUnauthorized: boolean } | undefined {
  if (/localhost|127\.0\.0\.1/.test(url)) return undefined;
  const ca = env.POSTGRES_CA_CERT;
  if (ca !== undefined && ca !== "") return { ca, rejectUnauthorized: true };
  if (env.POSTGRES_REQUIRE_CA === "1") throw new ConfigError("POSTGRES_REQUIRE_CA=1 necesita POSTGRES_CA_CERT");
  return { rejectUnauthorized: false };
}
