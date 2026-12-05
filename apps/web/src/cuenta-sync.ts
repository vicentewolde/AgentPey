/**
 * T210 — the sync behind Cuenta global (agentpey.com/cuenta and its Chrome extension).
 *
 * What this server keeps is the person's notebook *already encrypted* in their browser: the same document the panel and
 * the extension write locally (`{v, kdf, salt, iv, ct, at}`, PBKDF2-SHA256 → AES-256-GCM, key from a master phrase that
 * never leaves the device). It cannot read it, and it holds no password: passwords live in Bitwarden.
 *
 * Who may read or replace a notebook is whoever holds the Stellar wallet it is filed under, proved once with the same
 * SEP-53 sign-in the rest of AgentPey uses. The proof buys a random token (30 days); only its SHA-256 is stored.
 *
 * Two copies edited at once are not silently overwritten: every write names the revision it was made on, and a write
 * on an older one is refused with 409 and the current revision, so the client merges and writes again.
 */
import { createHash, randomBytes } from "node:crypto";

import { AgentPassError, verifyStellarMessage } from "@agentpass/core";
import { StrKey } from "@stellar/stellar-sdk";
import { Pool } from "pg";
import { z } from "zod";

export const CUENTA_PATHS = ["/api/cuenta/sesion", "/api/cuenta/boveda"] as const;
export const CUENTA_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;
/** The ciphertext, base64. A notebook of a few hundred accounts is tens of KB; this leaves room under the 1 MB body limit. */
export const MAX_CT_CHARS = 900_000;

const b64 = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+=*$/);
export const encryptedDocSchema = z
  .object({
    v: z.literal(1),
    kdf: z.string().regex(/^PBKDF2-SHA256-\d{5,7}$/),
    salt: b64(64),
    iv: b64(32),
    ct: b64(MAX_CT_CHARS),
    at: z.string().max(40),
  })
  .strict();
export type EncryptedDoc = z.infer<typeof encryptedDocSchema>;

const signInSchema = z.object({ address: z.string(), nonce: z.string().min(1).max(100), signature: z.string().min(1).max(200) });
const writeSchema = z.object({ doc: encryptedDocSchema, rev: z.number().int().min(0) });

export interface StoredNotebook {
  readonly doc: EncryptedDoc;
  readonly rev: number;
  readonly updatedAt: string;
}

export interface CuentaStore {
  saveToken(tokenHash: string, address: string, expiresAt: Date): Promise<void>;
  /** The address a live token belongs to, or `undefined`. */
  addressFor(tokenHash: string): Promise<string | undefined>;
  dropToken(tokenHash: string): Promise<void>;
  read(address: string): Promise<StoredNotebook | undefined>;
  /** Writes when the stored revision is `expectedRev` (0 = none yet). Returns the new revision, or the current one on a clash. */
  write(address: string, doc: EncryptedDoc, expectedRev: number): Promise<{ readonly ok: true; readonly rev: number } | { readonly ok: false; readonly rev: number }>;
}

export interface CuentaDeps {
  readonly store: () => Promise<CuentaStore>;
  readonly takeChallenge: (nonce: string) => Promise<boolean>;
  readonly challengeMessage: (nonce: string) => string;
  readonly now?: () => number;
}

export interface CuentaRequest {
  readonly method: string;
  readonly pathname: string;
  readonly authorization: string | undefined;
  readonly body: () => Promise<unknown>;
}

export type CuentaResponse = { readonly status: number; readonly body: Record<string, unknown> };

export const hashToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

function bearer(header: string | undefined): string | undefined {
  const match = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(header ?? "");
  return match?.[1];
}

/** The wallet a live Cuenta global session belongs to, or `undefined` (T212's routes use it too). */
export async function sessionAddress(store: CuentaStore, authorization: string | undefined): Promise<string | undefined> {
  const token = bearer(authorization);
  return token === undefined ? undefined : store.addressFor(hashToken(token));
}

const refuse = (status: number, code: string, message: string): CuentaResponse => ({ status, body: { ok: false, code, message } });

/** Answers the sync's routes, or `undefined` for any other path. */
export async function routeCuenta(request: CuentaRequest, deps: CuentaDeps): Promise<CuentaResponse | undefined> {
  if (!(CUENTA_PATHS as readonly string[]).includes(request.pathname)) return undefined;
  const now = deps.now ?? Date.now;

  if (request.pathname === "/api/cuenta/sesion" && request.method === "POST") {
    const parsed = signInSchema.safeParse(await request.body());
    if (!parsed.success || !StrKey.isValidEd25519PublicKey(parsed.data.address)) {
      return refuse(400, "InvalidArguments", "falta la wallet, el desafío o la firma");
    }
    // Spent by being presented, before the signature is looked at: a wrong signature cannot be retried on it.
    if (!(await deps.takeChallenge(parsed.data.nonce))) {
      return refuse(400, "InvalidArguments", "ese desafío no existe, ya se usó o venció; pide uno nuevo");
    }
    if (!verifyStellarMessage(parsed.data.address, deps.challengeMessage(parsed.data.nonce), parsed.data.signature)) {
      return refuse(400, "InvalidSignature", "la firma no corresponde a esa wallet");
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now() + CUENTA_TOKEN_TTL_MS);
    await (await deps.store()).saveToken(hashToken(token), parsed.data.address, expiresAt);
    return { status: 200, body: { ok: true, token, address: parsed.data.address, expira: expiresAt.toISOString() } };
  }

  const token = bearer(request.authorization);
  if (token === undefined) return refuse(401, "Unauthorized", "falta la sesión de Cuenta global");
  const store = await deps.store();

  if (request.pathname === "/api/cuenta/sesion" && request.method === "DELETE") {
    await store.dropToken(hashToken(token));
    return { status: 200, body: { ok: true } };
  }

  const address = await store.addressFor(hashToken(token));
  if (address === undefined) return refuse(401, "Unauthorized", "la sesión venció o se cerró; conecta la wallet otra vez");

  if (request.pathname === "/api/cuenta/boveda" && request.method === "GET") {
    const found = await store.read(address);
    return { status: 200, body: { ok: true, address, doc: found?.doc ?? null, rev: found?.rev ?? 0, actualizada: found?.updatedAt ?? null } };
  }
  if (request.pathname === "/api/cuenta/boveda" && request.method === "PUT") {
    const parsed = writeSchema.safeParse(await request.body());
    if (!parsed.success) return refuse(400, "InvalidArguments", "eso no es una libreta cifrada de Cuenta global");
    const written = await store.write(address, parsed.data.doc, parsed.data.rev);
    if (!written.ok) return { status: 409, body: { ok: false, code: "Conflict", message: "otra copia se guardó antes; junta y vuelve a guardar", rev: written.rev } };
    return { status: 200, body: { ok: true, rev: written.rev } };
  }
  return refuse(405, "MethodNotAllowed", `${request.method} no se usa en ${request.pathname}`);
}

/** For tests and local runs. */
export function createMemoryCuentaStore(now: () => number = Date.now): CuentaStore {
  const tokens = new Map<string, { address: string; expiresAt: Date }>();
  const notebooks = new Map<string, StoredNotebook>();
  return {
    async saveToken(tokenHash, address, expiresAt) {
      tokens.set(tokenHash, { address, expiresAt });
    },
    async addressFor(tokenHash) {
      const row = tokens.get(tokenHash);
      return row !== undefined && row.expiresAt.getTime() > now() ? row.address : undefined;
    },
    async dropToken(tokenHash) {
      tokens.delete(tokenHash);
    },
    async read(address) {
      return notebooks.get(address);
    },
    async write(address, doc, expectedRev) {
      const current = notebooks.get(address)?.rev ?? 0;
      if (current !== expectedRev) return { ok: false, rev: current };
      notebooks.set(address, { doc, rev: current + 1, updatedAt: new Date(now()).toISOString() });
      return { ok: true, rev: current + 1 };
    },
  };
}

const CREATE_TABLES_SQL = `
create table if not exists cuenta_sesiones (
  token_hash text primary key,
  address text not null,
  expires_at timestamptz not null
);
create index if not exists cuenta_sesiones_expires on cuenta_sesiones (expires_at);
create table if not exists cuenta_bovedas (
  address text primary key,
  doc jsonb not null,
  rev integer not null,
  updated_at timestamptz not null default now()
);`;

export async function createPostgresCuentaStore(options: { readonly connectionString: string }): Promise<CuentaStore> {
  const postgresCa = process.env.POSTGRES_CA_CERT;
  const pool = new Pool({
    connectionString: options.connectionString,
    ssl: postgresCa === undefined || postgresCa === "" ? { rejectUnauthorized: false } : { ca: postgresCa, rejectUnauthorized: true },
  });
  pool.on("error", () => undefined); // an idle client the server drops must not crash the process
  try {
    await pool.query(CREATE_TABLES_SQL);
  } catch (error) {
    throw new AgentPassError("ConfigError", "could not reach or initialise the Cuenta global store's Postgres database", { cause: error });
  }
  return {
    async saveToken(tokenHash, address, expiresAt) {
      await pool.query("delete from cuenta_sesiones where expires_at < now()");
      await pool.query("insert into cuenta_sesiones (token_hash, address, expires_at) values ($1, $2, $3)", [tokenHash, address, expiresAt]);
    },
    async addressFor(tokenHash) {
      const { rows } = await pool.query<{ address: string }>("select address from cuenta_sesiones where token_hash = $1 and expires_at > now()", [tokenHash]);
      return rows[0]?.address;
    },
    async dropToken(tokenHash) {
      await pool.query("delete from cuenta_sesiones where token_hash = $1", [tokenHash]);
    },
    async read(address) {
      const { rows } = await pool.query<{ doc: EncryptedDoc; rev: number; updated_at: Date }>("select doc, rev, updated_at from cuenta_bovedas where address = $1", [address]);
      const row = rows[0];
      return row === undefined ? undefined : { doc: row.doc, rev: row.rev, updatedAt: row.updated_at.toISOString() };
    },
    async write(address, doc, expectedRev) {
      const { rows } =
        expectedRev === 0
          ? await pool.query<{ rev: number }>(
              "insert into cuenta_bovedas (address, doc, rev) values ($1, $2, 1) on conflict (address) do nothing returning rev",
              [address, JSON.stringify(doc)],
            )
          : await pool.query<{ rev: number }>(
              "update cuenta_bovedas set doc = $2, rev = rev + 1, updated_at = now() where address = $1 and rev = $3 returning rev",
              [address, JSON.stringify(doc), expectedRev],
            );
      if (rows[0] !== undefined) return { ok: true, rev: rows[0].rev };
      const current = await pool.query<{ rev: number }>("select rev from cuenta_bovedas where address = $1", [address]);
      return { ok: false, rev: current.rows[0]?.rev ?? 0 };
    },
  };
}
