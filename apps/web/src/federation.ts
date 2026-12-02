/**
 * AgentPey Names: a domain as a verified payment name on Stellar, `vicente*agentpey.com`.
 *
 * Two public documents, both read by any Stellar wallet:
 *
 * - `/.well-known/stellar.toml` (SEP-1) names this domain's federation server and its accounts;
 * - `/federation` (SEP-2) turns `name*domain` into an account (`type=name`) and an account back into its first name
 *   (`type=id`).
 *
 * The names live in `apps/web/names.json`, not in code: adding a person or a domain is a reviewed change to that file.
 * Every value here is public by design (a Stellar address is public), so both routes are open to every origin, as
 * SEP-1 requires of the TOML.
 */
import { readFileSync } from "node:fs";

import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";

export const STELLAR_TOML_PATH = "/.well-known/stellar.toml";
export const FEDERATION_PATH = "/federation";

/** The part before `*`: lower-case, no `*`, `@` allowed (SEP-2 lets the name be an email). */
const NAME = /^[a-z0-9._@+-]{1,64}$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const namesFileSchema = z.strictObject({
  domains: z.record(
    z.string().regex(DOMAIN, "a lower-case domain, e.g. agentpey.com"),
    z.strictObject({
      names: z.record(
        z.string().regex(NAME, "a lower-case name without *"),
        z.string().refine((account) => StrKey.isValidEd25519PublicKey(account), "a Stellar account, G..."),
      ),
    }),
  ),
});
export type NamesFile = z.infer<typeof namesFileSchema>;

export function parseNamesFile(text: string): NamesFile {
  return namesFileSchema.parse(JSON.parse(text));
}

export function readNamesFile(path: string): NamesFile {
  return parseNamesFile(readFileSync(path, "utf8"));
}

/** Both routes are public documents: any origin may read them (SEP-1 requires it of the TOML). */
export const FEDERATION_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "*",
} as const;

/** A TOML basic string: quotes, backslashes and control characters escaped. */
function tomlString(value: string): string {
  return `"${value.replace(/[\\"]/g, (char) => `\\${char}`).replace(/[\u0000-\u001f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}

/**
 * The domain's `stellar.toml`, or undefined for a domain with no names (it then answers 404, as before). `ACCOUNTS`
 * lists each account once, in the file's order.
 */
export function stellarToml(file: NamesFile, domain: string): string | undefined {
  const entry = file.domains[domain.toLowerCase()];
  if (entry === undefined) return undefined;
  const accounts = [...new Set(Object.values(entry.names))];
  return [
    "# AgentPey Names: payment names on Stellar for this domain (SEP-1, SEP-2).",
    `FEDERATION_SERVER=${tomlString(`https://${domain.toLowerCase()}${FEDERATION_PATH}`)}`,
    `ACCOUNTS=[${accounts.map(tomlString).join(", ")}]`,
    "",
    "[DOCUMENTATION]",
    `ORG_NAME=${tomlString("AgentPey")}`,
    `ORG_URL=${tomlString("https://agentpey.com")}`,
    "",
  ].join("\n");
}

export interface FederationAnswer {
  readonly status: number;
  readonly body: Record<string, string>;
}

const notFound: FederationAnswer = { status: 404, body: { detail: "not found" } };

/** One SEP-2 query: `type=name` with `q=name*domain`, or `type=id` with `q=G...`. */
export function resolveFederation(file: NamesFile, params: URLSearchParams): FederationAnswer {
  const q = (params.get("q") ?? "").trim();
  const type = (params.get("type") ?? "").trim();
  if (q === "" || type === "") return { status: 400, body: { detail: "q and type are required" } };

  if (type === "name") {
    const star = q.lastIndexOf("*");
    if (star <= 0 || star === q.length - 1) return { status: 400, body: { detail: "q must be name*domain" } };
    const name = q.slice(0, star).toLowerCase();
    const domain = q.slice(star + 1).toLowerCase();
    const account = file.domains[domain]?.names[name];
    return account === undefined ? notFound : { status: 200, body: { stellar_address: `${name}*${domain}`, account_id: account } };
  }

  if (type === "id") {
    if (!StrKey.isValidEd25519PublicKey(q)) return { status: 400, body: { detail: "q must be a Stellar account, G..." } };
    for (const [domain, entry] of Object.entries(file.domains)) {
      for (const [name, account] of Object.entries(entry.names)) {
        if (account === q) return { status: 200, body: { stellar_address: `${name}*${domain}`, account_id: account } };
      }
    }
    return notFound;
  }

  return { status: 501, body: { detail: "only type=name and type=id are supported" } };
}
