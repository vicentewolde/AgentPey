/**
 * Vitrinee's own tables, in its own schema, reached with its own role (C-143).
 *
 * The connection is `VITRINEE_DATABASE_URL`: a Postgres role that owns the
 * `vitrinee` schema and has no privilege on AgentPey's tables. Vitrinee never
 * receives AgentPey's `DATABASE_URL` (C-136). Every table name here is
 * schema-qualified, so nothing depends on the role's `search_path`.
 */
import { VitrineeError } from "@vitrinee/core";
import pg from "pg";

import type { EvidenceFile, EvidenceStore } from "../evidence-store.js";
import { orderRecordSchema, type OrderPersistence, type OrderRecord } from "../orders.js";
import { checkoutSessionSchema, sessionFromRecord, type CheckoutSession, type CheckoutSessionPersistence } from "../ucp/sessions.js";
import { comercioSchema, type Comercio, type ComercioStore } from "./comercios.js";

export const VITRINEE_SCHEMA_SQL: readonly string[] = [
  // In production the schema is created by `pnpm run vitrinee:platform-setup`,
  // owned by the admin role, and this role only has USAGE and CREATE on it.
  // `create schema if not exists` would still check CREATE on the database
  // first and fail; this only creates it where it is missing (a local database).
  `do $$ begin if to_regnamespace('vitrinee') is null then create schema vitrinee; end if; end $$`,
  `create table if not exists vitrinee.comercios (
     id                    text        primary key,
     slug                  text        not null unique,
     name                  text        not null,
     pay_to                text        not null,
     signing_account       text        not null,
     platform              text        not null,
     status                text        not null,
     country               text        not null,
     currency              text        not null,
     sealed_signing_secret text        not null,
     sealed_credentials    text        not null,
     created_at            timestamptz not null,
     updated_at            timestamptz not null
   )`,
  `create table if not exists vitrinee.orders (
     order_id    text        primary key,
     comercio_id text        not null references vitrinee.comercios(id),
     record      jsonb       not null,
     created_at  timestamptz not null,
     updated_at  timestamptz not null default now()
   )`,
  `create index if not exists orders_comercio_created_idx on vitrinee.orders (comercio_id, created_at desc)`,
  // UCP checkout sessions (T122). Short-lived; `expires_at` lets them be swept.
  `create table if not exists vitrinee.checkout_sessions (
     session_id  text        primary key,
     comercio_id text        not null references vitrinee.comercios(id),
     record      jsonb       not null,
     expires_at  timestamptz not null,
     created_at  timestamptz not null,
     updated_at  timestamptz not null default now()
   )`,
  `create index if not exists checkout_sessions_comercio_idx on vitrinee.checkout_sessions (comercio_id, expires_at)`,
  // The files a dispute's claim names by hash (T184, Y-3): apart from the order record, which stays small.
  `create table if not exists vitrinee.dispute_evidence (
     comercio_id text        not null references vitrinee.comercios(id),
     order_id    text        not null,
     sha256      text        not null,
     media_type  text        not null,
     bytes       bytea       not null,
     created_at  timestamptz not null default now(),
     primary key (comercio_id, order_id, sha256)
   )`,
];

/**
 * The TLS settings for a connection (REVISION-29DIC VIT-08). "Local" is decided on the URL's host, never on a text
 * search of the whole string: a remote URL that merely mentions "localhost" in its user or query keeps TLS. A remote
 * database verifies its certificate when its CA is given (`VITRINEE_DATABASE_CA`, PEM); without one it keeps the old
 * behaviour, TLS without verification, because Node's CA bundle does not carry Supabase's pooler chain.
 */
export function sslFor(connectionString: string, ca?: string): pg.ClientConfig["ssl"] {
  let host: string;
  try {
    host = new URL(connectionString).hostname;
  } catch {
    host = "";
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return undefined;
  return ca === undefined || ca.trim() === "" ? { rejectUnauthorized: false } : { ca, rejectUnauthorized: true };
}

/** The same decision with the CA read from the environment: `VITRINEE_DATABASE_CA`, or the shared `POSTGRES_CA_CERT` (PAR-04). */
export function sslConfigFor(connectionString: string, caCert: string | undefined = process.env["VITRINEE_DATABASE_CA"] ?? process.env["POSTGRES_CA_CERT"]): pg.ClientConfig["ssl"] {
  return sslFor(connectionString, caCert);
}

export function createVitrineePool(connectionString: string, ca: string | undefined = process.env["VITRINEE_DATABASE_CA"] ?? process.env["POSTGRES_CA_CERT"]): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    ssl: sslFor(connectionString, ca),
    max: 5,
  });
  // An idle client the server drops is emitted here; unlistened, it crashes the process.
  pool.on("error", (error) => {
    process.stderr.write(`vitrinee: idle Postgres client failed: ${error.message}\n`);
  });
  return pool;
}

/** @throws VitrineeError `StorageError` naming the failure, never the connection string. */
export async function migrate(pool: pg.Pool): Promise<void> {
  try {
    for (const statement of VITRINEE_SCHEMA_SQL) await pool.query(statement);
  } catch (error) {
    throw storageError("could not initialise the vitrinee schema", error);
  }
}

interface ComercioRow {
  id: string;
  slug: string;
  name: string;
  pay_to: string;
  signing_account: string;
  platform: string;
  status: string;
  country: string;
  currency: string;
  sealed_signing_secret: string;
  sealed_credentials: string;
  created_at: Date;
  updated_at: Date;
}

function fromRow(row: ComercioRow): Comercio {
  const parsed = comercioSchema.safeParse({
    id: row.id,
    slug: row.slug,
    name: row.name,
    payTo: row.pay_to,
    signingAccount: row.signing_account,
    platform: row.platform,
    status: row.status,
    country: row.country,
    currency: row.currency,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    sealedSigningSecret: row.sealed_signing_secret,
    sealedCredentials: row.sealed_credentials,
  });
  if (!parsed.success) {
    throw new VitrineeError("StorageError", "a comercio row does not have the expected shape", { details: { id: row.id } });
  }
  return parsed.data;
}

export class PostgresComercioStore implements ComercioStore {
  constructor(private readonly pool: pg.Pool) {}

  async create(c: Comercio): Promise<void> {
    const comercio = comercioSchema.parse(c);
    try {
      await this.pool.query(
        `insert into vitrinee.comercios
           (id, slug, name, pay_to, signing_account, platform, status, country, currency,
            sealed_signing_secret, sealed_credentials, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          comercio.id,
          comercio.slug,
          comercio.name,
          comercio.payTo,
          comercio.signingAccount,
          comercio.platform,
          comercio.status,
          comercio.country,
          comercio.currency,
          comercio.sealedSigningSecret,
          comercio.sealedCredentials,
          comercio.createdAt,
          comercio.updatedAt,
        ],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new VitrineeError("ComercioConflict", `a comercio with slug "${comercio.slug}" already exists`, { details: { slug: comercio.slug } });
      }
      throw storageError("could not save the comercio", error);
    }
  }

  async getBySlug(slug: string): Promise<Comercio | undefined> {
    const rows = await this.query<ComercioRow>(`select * from vitrinee.comercios where slug = $1`, [slug]);
    return rows[0] === undefined ? undefined : fromRow(rows[0]);
  }

  async list(): Promise<Comercio[]> {
    return (await this.query<ComercioRow>(`select * from vitrinee.comercios order by slug`, [])).map(fromRow);
  }

  private async query<T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T[]> {
    try {
      return (await this.pool.query<T>(sql, params)).rows;
    } catch (error) {
      throw storageError("could not read comercios", error);
    }
  }
}

/** One comercio's orders. Every statement carries its id: no query reads another merchant's orders. */
export class PostgresOrderPersistence implements OrderPersistence {
  constructor(
    private readonly pool: pg.Pool,
    private readonly comercioId: string,
  ) {}

  async load(): Promise<OrderRecord[]> {
    let rows: { order_id: string; record: unknown }[];
    try {
      rows = (await this.pool.query(`select order_id, record from vitrinee.orders where comercio_id = $1`, [this.comercioId])).rows;
    } catch (error) {
      throw storageError("could not load orders", error);
    }
    return rows.map((row) => {
      const parsed = orderRecordSchema.safeParse(row.record);
      if (!parsed.success) {
        throw new VitrineeError("StorageError", "an order row does not have the expected shape", { details: { orderId: row.order_id } });
      }
      return parsed.data as OrderRecord;
    });
  }

  async save(order: OrderRecord): Promise<void> {
    try {
      const result = await this.pool.query(
        `insert into vitrinee.orders (order_id, comercio_id, record, created_at, updated_at)
         values ($1, $2, $3, $4, now())
         on conflict (order_id) do update set record = excluded.record, updated_at = now()
           where vitrinee.orders.comercio_id = excluded.comercio_id`,
        [order.orderId, this.comercioId, JSON.stringify(order), order.createdAt],
      );
      // The `where` makes an order id that belongs to another comercio a no-op
      // instead of a silent overwrite; surface it.
      if (result.rowCount === 0) {
        throw new VitrineeError("StorageError", "that order id belongs to another comercio", { details: { orderId: order.orderId } });
      }
    } catch (error) {
      if (error instanceof VitrineeError) throw error;
      throw storageError("could not save the order", error);
    }
  }
}

/** One comercio's dispute files. Every statement carries the comercio id, like its orders. */
export class PostgresEvidenceStore implements EvidenceStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly comercioId: string,
  ) {}

  async get(orderId: string, sha256: string): Promise<EvidenceFile | undefined> {
    let rows: { media_type: string; bytes: Buffer }[];
    try {
      rows = (await this.pool.query(`select media_type, bytes from vitrinee.dispute_evidence where comercio_id = $1 and order_id = $2 and sha256 = $3`, [this.comercioId, orderId, sha256])).rows;
    } catch (error) {
      throw storageError("could not read the evidence file", error);
    }
    return rows[0] === undefined ? undefined : { mediaType: rows[0].media_type, bytes: rows[0].bytes };
  }

  async put(orderId: string, sha256: string, file: EvidenceFile): Promise<void> {
    try {
      await this.pool.query(
        `insert into vitrinee.dispute_evidence (comercio_id, order_id, sha256, media_type, bytes) values ($1, $2, $3, $4, $5)
         on conflict (comercio_id, order_id, sha256) do nothing`,
        [this.comercioId, orderId, sha256, file.mediaType, file.bytes],
      );
    } catch (error) {
      throw storageError("could not save the evidence file", error);
    }
  }
}

/** One comercio's UCP checkout sessions. Like its orders, every statement carries the comercio id. */
export class PostgresCheckoutSessions implements CheckoutSessionPersistence {
  constructor(
    private readonly pool: pg.Pool,
    private readonly comercioId: string,
  ) {}

  async get(id: string): Promise<CheckoutSession | undefined> {
    let rows: { record: unknown }[];
    try {
      rows = (await this.pool.query(`select record from vitrinee.checkout_sessions where session_id = $1 and comercio_id = $2`, [id, this.comercioId])).rows;
    } catch (error) {
      throw storageError("could not read the checkout session", error);
    }
    return rows[0] === undefined ? undefined : sessionFromRecord(id, rows[0].record);
  }

  async listStranded(): Promise<CheckoutSession[]> {
    let rows: { session_id: string; record: unknown }[];
    try {
      rows = (
        await this.pool.query(
          `select session_id, record from vitrinee.checkout_sessions
           where comercio_id = $1 and record->>'status' = 'complete_in_progress'
             and jsonb_typeof(record->'settleAttempt') = 'object' and coalesce(jsonb_typeof(record->'settlement'), 'null') <> 'object'
           order by created_at limit 200`,
          [this.comercioId],
        )
      ).rows;
    } catch (error) {
      throw storageError("could not list the held checkout sessions", error);
    }
    return rows.map((row) => sessionFromRecord(row.session_id, row.record));
  }

  async save(s: CheckoutSession): Promise<void> {
    const session = checkoutSessionSchema.parse(s);
    try {
      const result = await this.pool.query(
        `insert into vitrinee.checkout_sessions (session_id, comercio_id, record, expires_at, created_at, updated_at)
         values ($1, $2, $3, $4, $5, now())
         on conflict (session_id) do update set record = excluded.record, expires_at = excluded.expires_at, updated_at = now()
           where vitrinee.checkout_sessions.comercio_id = excluded.comercio_id`,
        [session.id, this.comercioId, JSON.stringify(session), session.expiresAt, session.createdAt],
      );
      if (result.rowCount === 0) {
        throw new VitrineeError("StorageError", "that checkout session belongs to another comercio", { details: { id: session.id } });
      }
    } catch (error) {
      if (error instanceof VitrineeError) throw error;
      throw storageError("could not save the checkout session", error);
    }
  }
}

function storageError(message: string, error: unknown): VitrineeError {
  const reason = error instanceof Error ? error.message : String(error);
  return new VitrineeError("StorageError", `${message}: ${reason}`, { cause: error });
}
