/**
 * The stores' permissions to appear in the ChatGPT app (src/permisos.ts), read
 * from the hosted panel's Postgres. Prints a summary and writes, for each
 * pending one, the draft email with its confirmation link to
 * `data/permisos/<domain>-<date>.txt` (git-ignored). Nothing is sent: a person
 * sends each email, after checking the ones whose address is not on the
 * store's own domain.
 *
 *   npx tsx scripts/permisos.ts --env <path/.env.local>
 *
 * The admin connection is `DATABASE_URL` in that file, acting as the
 * `comercios` role (`set role`), read-only. Never printed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

import pg from "pg";

import { localDataDir } from "../src/db.js";
import { confirmationEmail } from "../src/permisos.js";
import { pgStore, type Queryable } from "../src/store.js";

const ORIGIN = "https://panel.agentpey.com";
const out = (line = ""): void => void process.stdout.write(`${line}\n`);

const args = process.argv.slice(2);
const envIndex = args.indexOf("--env");
if (envIndex < 0 || args[envIndex + 1] === undefined) {
  process.stderr.write("Uso: npx tsx scripts/permisos.ts --env <path/.env.local>\n");
  process.exit(1);
}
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
  const all = await pgStore(client as unknown as Queryable).permisos();
  await client.query("rollback");
  const by = (s: string) => all.filter((p) => p.status === s);
  out(`Permisos: ${by("confirmado").length} confirmados, ${by("pendiente").length} pendientes, ${by("retirado").length} retirados.`);
  out();
  out("Confirmados (aparecen en la app):");
  for (const p of by("confirmado")) out(`- ${p.domain} · ${p.email} · desde ${p.confirmedAt?.slice(0, 10)}`);
  const pending = by("pendiente");
  if (pending.length > 0) {
    const dir = join(localDataDir(), "permisos");
    mkdirSync(dir, { recursive: true });
    out();
    out(`Pendientes (borradores en ${dir}):`);
    for (const p of pending) {
      const mail = confirmationEmail(p, ORIGIN);
      const file = join(dir, `${p.domain}-${p.createdAt.slice(0, 10)}.txt`);
      writeFileSync(file, `Para: ${mail.to}\nAsunto: ${mail.subject}\n\n${mail.body}\n`);
      out(`- ${p.domain} · ${p.email}${p.sameDomain ? "" : " · OJO: el correo no es del dominio de la tienda, revisar antes de enviar"}`);
    }
  }
} finally {
  await client.end();
}
