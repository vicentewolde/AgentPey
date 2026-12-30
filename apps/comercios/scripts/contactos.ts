/**
 * The requests for help left at the end of the free review
 * (src/revision-contacto.ts), read from the hosted panel's Postgres. Prints
 * them, newest last. Nothing is sent: a person answers each one by hand.
 *
 *   npx tsx scripts/contactos.ts --env <path/.env.local> [--desde 2026-12-29]
 *
 * The admin connection is `DATABASE_URL` in that file, acting as the
 * `comercios` role (`set role`), read-only. Never printed.
 */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

import pg from "pg";

import { INTERESTS } from "../src/revision-contacto.js";
import { pgStore, type Queryable } from "../src/store.js";

const out = (line = ""): void => void process.stdout.write(`${line}\n`);

const args = process.argv.slice(2);
const envIndex = args.indexOf("--env");
if (envIndex < 0 || args[envIndex + 1] === undefined) {
  process.stderr.write("Uso: npx tsx scripts/contactos.ts --env <path/.env.local> [--desde AAAA-MM-DD]\n");
  process.exit(1);
}
const since = args.includes("--desde") ? args[args.indexOf("--desde") + 1] ?? "" : "";
const env = parseEnv(readFileSync(args[envIndex + 1]!, "utf8"));
if (env.DATABASE_URL === undefined) {
  process.stderr.write("Falta DATABASE_URL en ese archivo\n");
  process.exit(1);
}

const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();
try {
  await client.query("begin read only");
  await client.query("set local role comercios");
  const all = (await pgStore(client as unknown as Queryable).contactos()).filter((c) => c.at >= since);
  await client.query("rollback");
  out(`Solicitudes de ayuda desde la revisión gratis: ${all.length}${since ? ` (desde ${since})` : ""}.`);
  for (const c of all) {
    out();
    out(`- ${c.at.slice(0, 16).replace("T", " ")} UTC · ${c.domain}${c.score !== undefined ? ` (${c.score}/100)` : ""}${c.rubro ? ` · ${c.rubro}` : ""}`);
    out(`  Correo: ${c.email}`);
    out(`  Quiere: ${c.interests.length === 0 ? "(no marcó nada)" : c.interests.map((i) => INTERESTS[i]).join("; ")}`);
    if (c.message !== "") out(`  Mensaje: ${c.message}`);
  }
} finally {
  await client.end();
}
