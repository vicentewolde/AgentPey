/**
 * Cuenta global's mailbox: how a helper agent (the person's own finance agent) drops new card movements, card debts
 * and balances into the encrypted notebook without ever opening it.
 *
 * - The notebook makes an ECDH P-256 key pair. The private key stays inside the notebook (encrypted with the master
 *   phrase); the public key and the list of agents allowed to deliver are filed here under the wallet (`PUT …/config`).
 * - An agent encrypts each delivery to that public key (ECDH + HKDF-SHA256 + AES-256-GCM) and signs the exact payload
 *   with its own Ed25519 key. This server checks the agent is on the list and the signature is good, refuses replays,
 *   and keeps only the ciphertext. It cannot read a delivery.
 * - The panel or the extension, signed in with the wallet, lists the deliveries, decrypts them, merges them into the
 *   notebook and deletes them here.
 */
import { createHash, createPublicKey, verify } from "node:crypto";

import { AgentPassError } from "@agentpass/core";
import { StrKey } from "@stellar/stellar-sdk";
import { Pool } from "pg";
import { z } from "zod";

export const BUZON_PREFIX = "/api/cuenta/buzon";
/** Deliveries waiting per wallet. The notebook empties the mailbox each time it opens. */
export const MAX_PENDING = 300;
/** A signed delivery older or newer than this is refused (clock skew plus a slow agent). */
export const MAX_SKEW_MS = 15 * 60_000;
export const MAX_PAYLOAD_CHARS = 300_000;
export const MAX_AGENTS = 5;

const b64 = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+=*$/);
const b64url = z.string().min(20).max(100).regex(/^[A-Za-z0-9_-]+$/);
const p256Jwk = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: b64url, y: b64url }).strip();
/** An agent is its raw Ed25519 public key, base64 (32 bytes → 44 chars). */
const agentKey = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);

export const configSchema = z.object({ pub: p256Jwk, agentes: z.array(agentKey).max(MAX_AGENTS) }).strict();
export type BuzonConfig = z.infer<typeof configSchema>;

/** What the agent signs, as a JSON string, so the bytes checked are the bytes signed. */
const payloadSchema = z
  .object({
    v: z.literal(1),
    wallet: z.string(),
    at: z.string().max(40),
    epk: p256Jwk,
    iv: b64(32),
    ct: b64(MAX_PAYLOAD_CHARS),
  })
  .strict();
const deliverySchema = z.object({ payload: z.string().min(1).max(MAX_PAYLOAD_CHARS + 2000), agente: agentKey, firma: b64(200) }).strict();
const deleteSchema = z.object({ ids: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(MAX_PENDING) }).strict();

export interface BuzonItem {
  readonly id: string;
  readonly payload: string;
  readonly agente: string;
  readonly firma: string;
  readonly recibido: string;
}

export interface BuzonStore {
  getConfig(address: string): Promise<BuzonConfig | undefined>;
  setConfig(address: string, config: BuzonConfig): Promise<void>;
  /** Adds unless the id is already there or the wallet has `MAX_PENDING` waiting. */
  add(address: string, item: BuzonItem): Promise<"ok" | "duplicate" | "full">;
  list(address: string): Promise<readonly BuzonItem[]>;
  remove(address: string, ids: readonly string[]): Promise<number>;
}

export interface BuzonDeps {
  readonly store: () => Promise<BuzonStore>;
  /** The wallet of a live Cuenta global session (`cuenta-sync.ts`), or `undefined`. */
  readonly addressFor: (authorization: string | undefined) => Promise<string | undefined>;
  readonly now?: () => number;
}

export interface BuzonRequest {
  readonly method: string;
  readonly pathname: string;
  readonly authorization: string | undefined;
  readonly body: () => Promise<unknown>;
}

export type BuzonResponse = { readonly status: number; readonly body: Record<string, unknown> };

const refuse = (status: number, code: string, message: string): BuzonResponse => ({ status, body: { ok: false, code, message } });

/** Ed25519 signature check over the payload's UTF-8 bytes, with the agent's raw public key. */
export function agentSigned(agente: string, payload: string, firma: string): boolean {
  try {
    const raw = Buffer.from(agente, "base64");
    if (raw.length !== 32) return false;
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" });
    return verify(null, Buffer.from(payload, "utf8"), key, Buffer.from(firma, "base64"));
  } catch {
    return false;
  }
}

/** Answers the mailbox's routes, or `undefined` for any other path. */
export async function routeBuzon(request: BuzonRequest, deps: BuzonDeps): Promise<BuzonResponse | undefined> {
  const { pathname, method } = request;
  if (pathname !== BUZON_PREFIX && !pathname.startsWith(`${BUZON_PREFIX}/`)) return undefined;
  const now = deps.now ?? Date.now;

  // Public: the key an agent encrypts to, and nothing else.
  const keyPath = /^\/api\/cuenta\/buzon\/llave\/(G[A-Z2-7]{55})$/.exec(pathname);
  if (keyPath !== null && method === "GET") {
    const config = await (await deps.store()).getConfig(keyPath[1]!);
    if (config === undefined) return refuse(404, "NotFound", "esa wallet no tiene buzón activado");
    return { status: 200, body: { ok: true, pub: config.pub } };
  }

  // An agent's delivery: no session, a signature instead.
  if (pathname === `${BUZON_PREFIX}/entrega` && method === "POST") {
    const parsed = deliverySchema.safeParse(await request.body());
    if (!parsed.success) return refuse(400, "InvalidArguments", "eso no es una entrega firmada para el buzón");
    let payload: z.infer<typeof payloadSchema>;
    try {
      const inner = payloadSchema.safeParse(JSON.parse(parsed.data.payload));
      if (!inner.success) return refuse(400, "InvalidArguments", "la entrega no trae wallet, fecha y texto cifrado válidos");
      payload = inner.data;
    } catch {
      return refuse(400, "InvalidArguments", "la entrega no es JSON");
    }
    if (!StrKey.isValidEd25519PublicKey(payload.wallet)) return refuse(400, "InvalidArguments", "la wallet de la entrega no es válida");
    const at = Date.parse(payload.at);
    if (!Number.isFinite(at) || Math.abs(now() - at) > MAX_SKEW_MS) return refuse(400, "Stale", "la entrega está fuera de hora; fírmala de nuevo");
    const store = await deps.store();
    const config = await store.getConfig(payload.wallet);
    if (config === undefined || !config.agentes.includes(parsed.data.agente)) return refuse(403, "Forbidden", "ese agente no está autorizado en ese buzón");
    if (!agentSigned(parsed.data.agente, parsed.data.payload, parsed.data.firma)) return refuse(400, "InvalidSignature", "la firma no corresponde al agente");
    const id = createHash("sha256").update(parsed.data.payload, "utf8").digest("hex");
    const added = await store.add(payload.wallet, { id, payload: parsed.data.payload, agente: parsed.data.agente, firma: parsed.data.firma, recibido: new Date(now()).toISOString() });
    if (added === "full") return refuse(429, "Full", `el buzón ya tiene ${MAX_PENDING} entregas sin abrir`);
    return { status: 200, body: { ok: true, id, repetida: added === "duplicate" } };
  }

  const address = await deps.addressFor(request.authorization);
  if (address === undefined) return refuse(401, "Unauthorized", "falta la sesión de Cuenta global");
  const store = await deps.store();

  if (pathname === `${BUZON_PREFIX}/config`) {
    if (method === "GET") {
      const config = await store.getConfig(address);
      return { status: 200, body: { ok: true, address, config: config ?? null } };
    }
    if (method === "PUT") {
      const parsed = configSchema.safeParse(await request.body());
      if (!parsed.success) return refuse(400, "InvalidArguments", "falta la llave pública P-256 o la lista de agentes");
      await store.setConfig(address, parsed.data);
      return { status: 200, body: { ok: true } };
    }
  }
  if (pathname === BUZON_PREFIX) {
    if (method === "GET") return { status: 200, body: { ok: true, address, entregas: await store.list(address) } };
    if (method === "DELETE") {
      const parsed = deleteSchema.safeParse(await request.body());
      if (!parsed.success) return refuse(400, "InvalidArguments", "faltan los ids de las entregas que se abrieron");
      return { status: 200, body: { ok: true, borradas: await store.remove(address, parsed.data.ids) } };
    }
  }
  return refuse(405, "MethodNotAllowed", `${method} no se usa en ${pathname}`);
}

/** For tests and local runs. */
export function createMemoryBuzonStore(): BuzonStore {
  const configs = new Map<string, BuzonConfig>();
  const items = new Map<string, BuzonItem[]>();
  return {
    async getConfig(address) {
      return configs.get(address);
    },
    async setConfig(address, config) {
      configs.set(address, config);
    },
    async add(address, item) {
      const list = items.get(address) ?? [];
      if (list.some((x) => x.id === item.id)) return "duplicate";
      if (list.length >= MAX_PENDING) return "full";
      items.set(address, [...list, item]);
      return "ok";
    },
    async list(address) {
      return items.get(address) ?? [];
    },
    async remove(address, ids) {
      const list = items.get(address) ?? [];
      const kept = list.filter((x) => !ids.includes(x.id));
      items.set(address, kept);
      return list.length - kept.length;
    },
  };
}

const CREATE_TABLES_SQL = `
create table if not exists cuenta_buzon_config (
  address text primary key,
  config jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists cuenta_buzon (
  id text primary key,
  address text not null,
  payload text not null,
  agente text not null,
  firma text not null,
  recibido timestamptz not null default now()
);
create index if not exists cuenta_buzon_address on cuenta_buzon (address, recibido);`;

export async function createPostgresBuzonStore(options: { readonly connectionString: string }): Promise<BuzonStore> {
  const postgresCa = process.env.POSTGRES_CA_CERT;
  const pool = new Pool({
    connectionString: options.connectionString,
    ssl: postgresCa === undefined || postgresCa === "" ? { rejectUnauthorized: false } : { ca: postgresCa, rejectUnauthorized: true },
  });
  pool.on("error", () => undefined);
  try {
    await pool.query(CREATE_TABLES_SQL);
  } catch (error) {
    throw new AgentPassError("ConfigError", "could not reach or initialise the Cuenta global mailbox's Postgres database", { cause: error });
  }
  return {
    async getConfig(address) {
      const { rows } = await pool.query<{ config: BuzonConfig }>("select config from cuenta_buzon_config where address = $1", [address]);
      return rows[0]?.config;
    },
    async setConfig(address, config) {
      await pool.query(
        "insert into cuenta_buzon_config (address, config) values ($1, $2) on conflict (address) do update set config = excluded.config, updated_at = now()",
        [address, JSON.stringify(config)],
      );
    },
    async add(address, item) {
      const count = await pool.query<{ n: string }>("select count(*) as n from cuenta_buzon where address = $1", [address]);
      if (Number(count.rows[0]?.n ?? 0) >= MAX_PENDING) return "full";
      const { rowCount } = await pool.query(
        "insert into cuenta_buzon (id, address, payload, agente, firma, recibido) values ($1, $2, $3, $4, $5, $6) on conflict (id) do nothing",
        [item.id, address, item.payload, item.agente, item.firma, item.recibido],
      );
      return rowCount === 0 ? "duplicate" : "ok";
    },
    async list(address) {
      const { rows } = await pool.query<{ id: string; payload: string; agente: string; firma: string; recibido: Date }>(
        "select id, payload, agente, firma, recibido from cuenta_buzon where address = $1 order by recibido",
        [address],
      );
      return rows.map((r) => ({ id: r.id, payload: r.payload, agente: r.agente, firma: r.firma, recibido: r.recibido.toISOString() }));
    },
    async remove(address, ids) {
      const { rowCount } = await pool.query("delete from cuenta_buzon where address = $1 and id = any($2)", [address, ids]);
      return rowCount ?? 0;
    },
  };
}
