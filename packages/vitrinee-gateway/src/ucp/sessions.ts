/**
 * UCP checkout sessions (T122): what a platform created with
 * `POST /checkout-sessions` and completes later. They live next to the
 * orders: in Postgres on the platform (one row per session, scoped to its
 * comercio), in memory for the single-store gateway and the tests.
 *
 * A session stores its own quote and the exact x402 payment requirements it
 * handed the platform. `complete` settles against those stored requirements,
 * never against a fresh quote, so the platform signs for exactly what it saw.
 */
import { randomBytes } from "node:crypto";

import { VitrineeError, currencyDecimals, formatUnits, parseDecimal } from "@vitrinee/core";
import { z } from "zod";

import { sessionConsentSchema } from "./consent.js";

export const CHECKOUT_SESSION_STATUSES = ["incomplete", "ready_for_complete", "complete_in_progress", "completed", "canceled"] as const;
export type CheckoutSessionStatus = (typeof CHECKOUT_SESSION_STATUSES)[number];

/** The most line items one checkout may carry (T148). The same as the adapters' order limit. */
export const MAX_CHECKOUT_LINES = 10;

/** Six hours, UCP's default session lifetime. */
export const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

const addressSchema = z.object({
  first_name: z.string().max(100).optional(),
  last_name: z.string().max(100).optional(),
  street_address: z.string().max(300).optional(),
  extended_address: z.string().max(300).optional(),
  address_locality: z.string().max(100).optional(),
  address_region: z.string().max(100).optional(),
  address_country: z.string().regex(/^[A-Z]{2}$/).optional(),
  postal_code: z.string().max(20).optional(),
  phone_number: z.string().max(40).optional(),
});
export type UcpAddress = z.infer<typeof addressSchema>;

/** The x402 PaymentRequirements handed to the platform, kept verbatim. */
export const storedRequirementsSchema = z.looseObject({
  scheme: z.literal("exact"),
  network: z.string(),
  asset: z.string(),
  amount: z.string().regex(/^\d+$/),
  payTo: z.string(),
  maxTimeoutSeconds: z.number().int().positive(),
  extra: z.record(z.string(), z.unknown()).optional(),
});
export type StoredRequirements = z.infer<typeof storedRequirementsSchema>;

/** One line the platform asked for: a product and how many (T148). */
const sessionLineSchema = z.object({ productId: z.string().min(1).max(200), quantity: z.number().int().positive().max(100) });

/** The price of one line as quoted: what the order and the receipt are made from once paid, without asking the store again. */
const quotedLineSchema = z.object({
  /** The product this price is for: the line it was quoted for, checked again before the order is made. */
  productId: z.string().min(1).max(200),
  unitAtomic: z.string().regex(/^\d+$/),
  totalAtomic: z.string().regex(/^\d+$/),
  /** Unit and line total in the store's currency, decimal strings. */
  unitLocal: z.string(),
  totalLocal: z.string(),
  productSku: z.string(),
  productName: z.string(),
});

const sessionShape = z.object({
  id: z.string().regex(/^cs_[0-9a-z]+$/),
  status: z.enum(CHECKOUT_SESSION_STATUSES),
  createdAt: z.string(),
  updatedAt: z.string(),
  expiresAt: z.string(),
  /** What the platform asked for, in its order (T148). The same product may appear in two lines. */
  lines: z.array(sessionLineSchema).min(1).max(MAX_CHECKOUT_LINES),
  buyer: z.object({
    first_name: z.string().max(100).optional(),
    last_name: z.string().max(100).optional(),
    email: z.string().max(200).optional(),
    phone_number: z.string().max(40).optional(),
  }),
  /**
   * The buyer's consent, purpose by purpose (T149, VT-47). Set when the session
   * is created at a store whose adapter takes consent to its platform; absent
   * on a session opened before T149 or at a store that does not offer it, which
   * then answers without consent, as it did.
   */
  consent: sessionConsentSchema.optional(),
  destination: addressSchema.extend({ id: z.string().max(100) }).nullable(),
  /** The quote the requirements were built from, so a price change is noticed before charging. */
  quote: z
    .object({
      /** One per session line, in the same order. */
      lines: z.array(quotedLineSchema).min(1).max(MAX_CHECKOUT_LINES),
      /** Σ line totals: what the requirements charge. */
      totalAtomic: z.string().regex(/^\d+$/),
      totalLocal: z.string(),
      currency: z.string(),
      fx: z.object({ base: z.literal("USD"), quote: z.string(), rate: z.string(), asOf: z.string() }),
    })
    .nullable(),
  requirements: storedRequirementsSchema.nullable(),
  /** The signed transaction a `complete` settled or is settling. Set before settlement, so a retry finds it. */
  paymentKey: z.string().nullable(),
  completeIdempotencyKey: z.string().nullable(),
  orderId: z.string().nullable(),
  /**
   * The settlement, persisted the moment the facilitator confirms it and before
   * the order is created: a `complete` that failed after paying finishes from
   * here, never by settling again.
   */
  settlement: z
    .object({
      txHash: z.string(),
      network: z.string(),
      payer: z.string().optional(),
      payTo: z.string(),
      asset: z.string(),
      amountAtomic: z.string().regex(/^\d+$/),
      settledAt: z.string(),
    })
    .nullable()
    .default(null),
  /**
   * A settlement whose outcome is unknown (timeout, network error, a broadcast
   * transaction the facilitator gave up on). The checkout stays
   * `complete_in_progress` and is never settled again until someone reconciles it.
   */
  settleAttempt: z.object({ transaction: z.string().nullable(), error: z.string(), at: z.string() }).nullable().default(null),
  /**
   * Where the reconciliation of a held settlement stands (T180, X-32): how many times the payment was looked for and
   * when to look next, or why a person has to look (`review`). Never set for a checkout that settled normally.
   */
  reconcile: z
    .object({
      attempts: z.number().int().nonnegative(),
      nextAt: z.string().nullable(),
      lastReason: z.string().optional(),
      review: z.object({ reason: z.string(), at: z.string() }).nullable().default(null),
    })
    .nullable()
    .default(null),
  /**
   * AP2 (T134, R-15): set when the session is created with the extension
   * negotiated, and never cleared. From then on the checkout is security
   * locked: every 2026-08-25 response is signed, and `complete` needs a mandate
   * from this same platform profile, whatever a later request negotiates.
   * `mandate` is the closed mandate the charge was made under, kept as evidence.
   */
  ap2: z
    .object({ platformProfile: z.string().max(2_048), mandate: z.string().max(32_000).nullable() })
    .nullable()
    .default(null),
  /**
   * Where the platform that completes this checkout wants the order's events
   * (T147): its profile's `webhook_url`, read at `complete` and handed to the
   * order once it exists. Unvetted here; every delivery vets it again.
   */
  webhook: z
    .object({ url: z.string().max(2_048), platformProfile: z.string().max(2_048), version: z.enum(["2026-04-08", "2026-08-25"]), origin: z.string().max(2_048) })
    .nullable()
    .default(null),
});

/**
 * A session saved before T148 had one product at the top level (`productId`,
 * `quantity`) and a one-line quote. Sessions live six hours, so a deploy finds
 * some: they read back as one line, the same checkout.
 */
export function upgradeLegacySession(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || "lines" in raw) return raw;
  const { productId, quantity, quote, ...rest } = raw as Record<string, unknown>;
  if (typeof productId !== "string" || typeof quantity !== "number") return raw;
  const old = quote as { unitAtomic?: unknown; totalAtomic?: unknown; totalLocal?: unknown; currency?: unknown; fx?: unknown; productSku?: unknown; productName?: unknown } | null | undefined;
  const upgradedQuote =
    old === null || old === undefined
      ? null
      : {
          lines: [{ productId, unitAtomic: old.unitAtomic, totalAtomic: old.totalAtomic, unitLocal: unitOf(old.totalLocal, quantity, old.currency), totalLocal: old.totalLocal, productSku: old.productSku, productName: old.productName }],
          totalAtomic: old.totalAtomic,
          totalLocal: old.totalLocal,
          currency: old.currency,
          fx: old.fx,
        };
  return { ...rest, lines: [{ productId, quantity }], quote: upgradedQuote };
}

/** The unit price of a legacy one-line quote: its total over the quantity, exact because the total was unit × quantity. */
function unitOf(totalLocal: unknown, quantity: number, currency: unknown): unknown {
  if (typeof totalLocal !== "string" || typeof currency !== "string" || !Number.isInteger(quantity) || quantity <= 0) return totalLocal;
  try {
    const decimals = currencyDecimals(currency);
    return formatUnits(parseDecimal(totalLocal, decimals) / BigInt(quantity), decimals);
  } catch {
    return totalLocal;
  }
}

export const checkoutSessionSchema = z.preprocess(upgradeLegacySession, sessionShape);
export type CheckoutSession = z.infer<typeof sessionShape>;

export interface CheckoutSessionPersistence {
  get(id: string): Promise<CheckoutSession | undefined>;
  save(session: CheckoutSession): Promise<void>;
  /**
   * Checkouts held for reconciliation (T180): `complete_in_progress`, a settlement attempt of unknown outcome and no
   * settlement. Absent for a persistence that cannot list them: those stores reconcile nothing.
   */
  listStranded?(): Promise<CheckoutSession[]>;
  /**
   * Forgets the sessions that expired and never reached a payment (REVISION-29DIC VIT-03). Absent for a persistence
   * that sweeps by other means: the Postgres one is swept by the platform's own maintenance, not by requests.
   */
  sweepExpired?(now: Date): Promise<void>;
}

/** Sessions of one process, gone on restart. The single-store gateway and the tests use it. */
export class MemoryCheckoutSessions implements CheckoutSessionPersistence {
  private readonly sessions = new Map<string, CheckoutSession>();

  async get(id: string): Promise<CheckoutSession | undefined> {
    const session = this.sessions.get(id);
    return session === undefined ? undefined : structuredClone(session);
  }

  async save(session: CheckoutSession): Promise<void> {
    this.sessions.set(session.id, structuredClone(checkoutSessionSchema.parse(session)));
  }

  async sweepExpired(now: Date): Promise<void> {
    for (const [id, session] of this.sessions) {
      // A session whose payment may have moved stays, whatever its age: reconciliation still has to find it.
      if (Date.parse(session.expiresAt) < now.getTime() && session.status !== "complete_in_progress" && session.settlement === null) this.sessions.delete(id);
    }
  }

  get size(): number {
    return this.sessions.size;
  }

  async listStranded(): Promise<CheckoutSession[]> {
    return [...this.sessions.values()].filter(isStranded).map((session) => structuredClone(session));
  }
}

/** A checkout whose payment may have moved but whose outcome the store never learned (T180). */
export function isStranded(session: CheckoutSession): boolean {
  return session.status === "complete_in_progress" && session.settlement === null && session.settleAttempt !== null;
}

export function newSessionId(now: Date): string {
  return `cs_${now.getTime().toString(36)}${randomBytes(10).toString("hex")}`;
}

/** Parses a stored row back into a session. @throws VitrineeError `StorageError` for a row that no longer fits. */
export function sessionFromRecord(id: string, record: unknown): CheckoutSession {
  const parsed = checkoutSessionSchema.safeParse(record);
  if (!parsed.success) {
    throw new VitrineeError("StorageError", "a checkout session row does not have the expected shape", { details: { id } });
  }
  return parsed.data;
}
