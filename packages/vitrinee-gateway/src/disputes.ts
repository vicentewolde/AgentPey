/**
 * A dispute's documents, kept with the order (Fase 9, T163, X-29).
 *
 * A dispute in the store's `purchase-escrow` holds two hashes: the buyer's claim (`claim_hash`, opened from the chat
 * in T162) and the merchant's answer (`response_hash`). The documents themselves live here, next to the order, so the
 * merchant reads the claim and the arbiter reads both without anyone passing files around. Nothing here is trusted
 * for its content: the store keeps a document only when its hash is the one the escrow holds, and whoever reads it
 * hashes it again against the chain.
 *
 * The merchant answers with its wallet. The escrow's `respond` needs the payout account's signature, and the store
 * never holds that key (VT-8): `prepare` builds the transaction for the wallet to sign, and `submit` sends it only
 * after reading back that it is exactly that call, for this order and this document, from the payout account.
 *
 * `submit` is idempotent (T163 review): an answer whose hash the escrow already holds is kept without sending
 * anything, so a send that landed but could not be confirmed, or a restart in between, never loses the document.
 * The store checks a response with the arbiter's own schema, so it never sends a hash the arbiter would refuse.
 *
 * Every route is public, like the order itself: the chain is the gate. Reads and the two answer steps are CORS-open
 * to AgentPey's responder page only.
 *
 * A claim may bring files (T184, `Y-3`): the claim names each by its sha256 and the escrow seals the claim, so the store
 * keeps a file only when it is one the sealed claim names, and hands it out only on a read link signed by the arbiter,
 * the payout account or the claimant. Never public: a photo of a parcel can show a person's address.
 */
import { createHash } from "node:crypto";

import { canonicalJson, jwsDocumentHash } from "@agentpass/core";
import { EVIDENCE_READ_MAX_SECONDS, MAX_EVIDENCE_FILE_BYTES, claimFiles, evidenceFileHash, sniffEvidenceType, verifyEvidenceRead, type FileEvidence } from "@agentpey/resolve/evidence";
import { agentResolveResponseSchema } from "@agentpey/resolve/response";
import { decodeEscrowCall, type EscrowClient, type EscrowPurchase, type EscrowReaderFactory } from "@vitrinee/anchor";
import { VitrineeError, stellarExpertTxUrl } from "@vitrinee/core";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import type { StoreEscrow } from "./config.js";
import { MemoryEvidenceStore, type EvidenceStore } from "./evidence-store.js";
import type { OrderRecord, OrderStore } from "./orders.js";

/** AgentPey's responder page, the one origin allowed to call these routes from a browser. */
export const DISPUTE_PAGE_ORIGINS: readonly string[] = ["https://agentpey.com"];
/** How long a prepared `respond` stays valid: long enough to read it in the wallet and sign. */
export const RESPOND_VALID_SECONDS = 300;
/** A response document is text written by a person: bounded so the order record stays small. */
const MAX_RESPONSE_BYTES = 16 * 1024;
const MAX_CLAIM_BYTES = 32 * 1024;
/** What a merchant's `respond` may charge it: a Soroban call costs well under this; anything above is not ours. */
const MAX_RESPOND_FEE_STROOPS = 10_000_000n;

/** The claim's own fields the store holds an answer to: its id and the amount asked. Read from a claim already hash-checked. */
const claimPayloadSchema = z.looseObject({
  claimId: z.string(),
  amountAtomic: z.string().regex(/^[1-9]\d*$/),
  claimant: z.string().optional(),
  evidence: z.array(z.looseObject({ kind: z.string() })).optional(),
});
const readQuerySchema = z.strictObject({ reader: z.string().regex(/^G[A-Z2-7]{55}$/), exp: z.string().regex(/^\d{1,12}$/), sig: z.string().regex(/^[0-9a-f]{128}$/) });
const claimBodySchema = z.strictObject({ claim_jws: z.string().trim().min(1).max(MAX_CLAIM_BYTES) });
const prepareBodySchema = z.strictObject({ response: z.record(z.string(), z.unknown()) });
/** Without `signed_xdr`: only to hand over the document of an answer the escrow already holds. */
const submitBodySchema = z.strictObject({ response: z.record(z.string(), z.unknown()), signed_xdr: z.string().min(1).max(64 * 1024).optional() });

function claimPayload(jws: string): z.infer<typeof claimPayloadSchema> | null {
  const part = jws.split(".")[1];
  if (part === undefined) return null;
  try {
    const parsed = claimPayloadSchema.safeParse(JSON.parse(Buffer.from(part, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** sha256 of the document's canonical JSON, lowercase hex: `responseHash` in `@agentpey/resolve`. */
export function disputeResponseHash(document: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(document), "utf8").digest("hex");
}

export interface DisputeDeps {
  orders: OrderStore;
  /** The store's escrow, as `verifyStoreEscrow` read it; `undefined` for a store paid directly (no routes then). */
  escrow: StoreEscrow | undefined;
  readers: EscrowReaderFactory;
  /** Builds and sends `respond`; the store's own client of its escrow. */
  writer: Pick<EscrowClient, "prepareRespond" | "submitSigned">;
  networkPassphrase: string;
  allowedOrigins?: readonly string[];
  now?: () => Date;
  log?: (message: string, fields?: Record<string, unknown>) => void;
  /** The files of the claims (T184). Memory when absent. */
  evidence?: EvidenceStore;
  /** The escrow just moved for this order (a claim or an answer landed): tell the platform now (T165). */
  onChange?: (orderId: string) => void;
}

function refused(message: string, details: Record<string, unknown>): VitrineeError {
  return new VitrineeError("DisputeRefused", message, { details });
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new VitrineeError("ValidationError", "the request body does not have the expected shape", { details: { issues: parsed.error.issues.map((i) => i.message) } });
  return parsed.data;
}

export function registerDisputes(app: Express, deps: DisputeDeps): void {
  const escrow = deps.escrow;
  if (escrow === undefined) return;
  const origins = deps.allowedOrigins ?? DISPUTE_PAGE_ORIGINS;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const payeeDid = `did:stellar:testnet:${escrow.payee}`;
  const evidence = deps.evidence ?? new MemoryEvidenceStore();
  // Dispute files held only in memory vanish on restart, and the store could not hand them to the arbiter (VIT-21).
  if (deps.evidence === undefined) log("dispute evidence is kept in memory: it is lost on restart", { escrow: escrow.contract });

  const cors = (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get("origin");
    if (origin !== undefined && origins.includes(origin)) {
      res.set("Access-Control-Allow-Origin", origin);
      res.set("Vary", "Origin");
      res.set("Access-Control-Allow-Methods", "GET, POST");
      res.set("Access-Control-Allow-Headers", "content-type");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
  app.use("/orders/:id/dispute", cors);

  /** The order, paid into this store's escrow; refused otherwise. */
  const heldOrder = (id: string): OrderRecord => {
    const record = deps.orders.get(id);
    if (record === undefined || record.hold?.escrow !== escrow.contract || record.receipt === null) {
      throw new VitrineeError("OrderNotFound", `no order "${id}" paid into this store's escrow`, { details: { orderId: id } });
    }
    return record;
  };
  const purchaseOf = async (id: string): Promise<EscrowPurchase> => {
    let purchase: EscrowPurchase | null;
    try {
      purchase = await deps.readers(escrow.contract).get(id);
    } catch (error) {
      throw new VitrineeError("NetworkError", "could not read the store's escrow on Stellar", { cause: error, details: { orderId: id } });
    }
    if (purchase === null) throw refused("the escrow holds no purchase for this order", { orderId: id });
    return purchase;
  };

  /**
   * A response the arbiter will accept, answering this order's dispute: the arbiter's own schema, exactly as it parses
   * (trimmed, no extra fields), from the payout account, about this receipt and the claim the escrow holds, and a
   * partial amount below what was claimed and paid. Its hash is the one `respond` would anchor.
   */
  const checkDocument = (record: OrderRecord, purchase: EscrowPurchase, document: Record<string, unknown>): string => {
    if (Buffer.byteLength(canonicalJson(document), "utf8") > MAX_RESPONSE_BYTES) throw refused("the response is too long", { limitBytes: MAX_RESPONSE_BYTES });
    const parsed = agentResolveResponseSchema.safeParse(document);
    if (!parsed.success) throw new VitrineeError("ValidationError", "the response does not have the expected shape", { details: { issues: parsed.error.issues.map((i) => i.message) } });
    const response = parsed.data;
    if (canonicalJson(response) !== canonicalJson(document)) throw refused("the response must be exactly as its schema reads it: trimmed text and no extra fields", {});
    if (response.respondent !== payeeDid) throw refused("only the store's payout account answers a dispute in its escrow", { respondent: response.respondent });
    if (response.receiptHash !== record.receipt?.hash) throw refused("the response is about another receipt than this order's", { receiptHash: response.receiptHash });
    if (purchase.claimHash === null || response.claimHash !== purchase.claimHash) throw refused("the response answers another claim than the one in the escrow", { claimHash: response.claimHash });
    const claim = record.dispute?.claimJws === undefined ? null : claimPayload(record.dispute.claimJws);
    if (claim === null) throw refused("the store does not have this dispute's claim yet, so it cannot check the answer against it", { orderId: record.orderId });
    if (response.claimId !== claim.claimId) throw refused("the response answers another claim than the one in the escrow", { claimId: response.claimId });
    if (response.acceptedAtomic !== null) {
      const accepted = BigInt(response.acceptedAtomic);
      if (accepted >= BigInt(claim.amountAtomic) || accepted >= purchase.amountAtomic) throw refused("a partial acceptance must be less than the amount claimed", { accepted: response.acceptedAtomic });
    }
    return disputeResponseHash(document);
  };

  /** The escrow takes an answer now: a dispute open, its window not over. Returns until when. */
  const checkOpen = (record: OrderRecord, purchase: EscrowPurchase): Date => {
    if (purchase.status === "responded") throw refused("the store already answered this dispute", { orderId: record.orderId });
    if (purchase.status !== "disputed" || purchase.openedAt === null) throw refused("this order has no open dispute to answer", { status: purchase.status });
    const respondBy = new Date((purchase.openedAt + escrow.responseWindowSeconds) * 1000);
    // The contract refuses from the second after the window (`now > opened_at + response_window`).
    if (now().getTime() > respondBy.getTime()) throw refused(`the time to answer ended on ${respondBy.toISOString()}`, { respondBy: respondBy.toISOString() });
    return respondBy;
  };

  const keep = async (id: string, document: Record<string, unknown>, hash: string, transaction: string | null) => {
    await deps.orders.update(id, (order) => {
      order.dispute = { ...order.dispute, response: { document, hash, transaction } };
    });
    log("dispute response kept", { orderId: id, responseHash: hash, transaction });
    deps.onChange?.(id);
  };

  /** The files the kept claim names; none until the claim is kept. */
  const filesOf = (record: OrderRecord): FileEvidence[] => {
    const claim = record.dispute?.claimJws === undefined ? null : claimPayload(record.dispute.claimJws);
    return claimFiles(claim?.evidence ?? []);
  };

  const view = (record: OrderRecord, purchase: EscrowPurchase | null = null) => {
    const response = record.dispute?.response;
    return {
      order_id: record.orderId,
      escrow: escrow.contract,
      payee: escrow.payee,
      // Until when the store may answer, while a dispute is open: the page shows it. Null when unknown.
      respond_by: purchase?.status === "disputed" && purchase.openedAt !== null ? new Date((purchase.openedAt + escrow.responseWindowSeconds) * 1000).toISOString() : null,
      claim_jws: record.dispute?.claimJws ?? null,
      // The claim's files and whether the store has each; reading one takes a signed link (T184).
      evidence: filesOf(record).map((f) => ({ sha256: f.sha256, media_type: f.mediaType, bytes: f.bytes, name: f.name, kept: (record.dispute?.evidenceKept ?? []).includes(f.sha256) })),
      response:
        response === undefined
          ? null
          : { document: response.document, hash: response.hash, transaction: response.transaction, explorer_url: response.transaction === null ? null : stellarExpertTxUrl(response.transaction) },
    };
  };

  app.get("/orders/:id/dispute", async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const record = heldOrder(String(req.params["id"]));
    // The deadline is a convenience: a failed read leaves it out, never the documents.
    const purchase = await purchaseOf(record.orderId).catch(() => null);
    res.json(view(record, purchase));
  });

  // The buyer's claim, kept once its hash is the escrow's claim_hash. Anyone may bring it: only the real one fits.
  app.post("/orders/:id/dispute/claim", async (req: Request, res: Response) => {
    const id = String(req.params["id"]);
    const record = heldOrder(id);
    const { claim_jws: claimJws } = parse(claimBodySchema, req.body);
    const purchase = await purchaseOf(id);
    if (purchase.claimHash === null) throw refused("the escrow has no claim for this order", { status: purchase.status });
    if (jwsDocumentHash(claimJws) !== purchase.claimHash) throw refused("this claim is not the one the escrow holds", { claimHash: purchase.claimHash });
    if (record.dispute?.claimJws !== claimJws) {
      await deps.orders.update(id, (order) => {
        order.dispute = { ...order.dispute, claimJws };
      });
      log("dispute claim kept", { orderId: id, claimHash: purchase.claimHash });
      deps.onChange?.(id);
    }
    res.json(view(heldOrder(id), purchase));
  });

  // A file of the claim, kept once it is one the claim names and that claim is still the one the escrow seals (T184).
  app.post(
    "/orders/:id/dispute/evidence",
    express.raw({ type: () => true, limit: MAX_EVIDENCE_FILE_BYTES }),
    async (req: Request, res: Response) => {
      const id = String(req.params["id"]);
      const record = heldOrder(id);
      const claimJws = record.dispute?.claimJws;
      if (claimJws === undefined) throw refused("the store does not have this dispute's claim yet: send the claim first", { orderId: id });
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (bytes.byteLength === 0) throw new VitrineeError("ValidationError", "send the file as the request body", { details: {} });
      const sha256 = evidenceFileHash(bytes);
      const entry = filesOf(record).find((f) => f.sha256 === sha256);
      if (entry === undefined) throw refused("the claim names no file with this hash", { sha256 });
      const declared = (req.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (entry.bytes !== bytes.byteLength || sniffEvidenceType(bytes) !== entry.mediaType || declared !== entry.mediaType) {
        throw refused("the file is not of the type and size the claim names", { sha256 });
      }
      // The claim the store kept could be stale only if the chain moved on; read it again before keeping anything.
      const purchase = await purchaseOf(id);
      if (purchase.claimHash === null || jwsDocumentHash(claimJws) !== purchase.claimHash) throw refused("this claim is not the one the escrow holds", { orderId: id });
      await evidence.put(id, sha256, { mediaType: entry.mediaType, bytes });
      if (!(record.dispute?.evidenceKept ?? []).includes(sha256)) {
        await deps.orders.update(id, (order) => {
          order.dispute = { ...order.dispute, evidenceKept: [...(order.dispute?.evidenceKept ?? []), sha256] };
        });
        log("dispute evidence kept", { orderId: id, sha256, bytes: bytes.byteLength });
      }
      res.json(view(heldOrder(id), purchase));
    },
  );

  // A file of the claim, to someone in the dispute, on a link they signed for a few minutes (T184).
  app.get("/orders/:id/dispute/evidence/:sha256", async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const id = String(req.params["id"]);
    const sha256 = String(req.params["sha256"]);
    const record = heldOrder(id);
    const query = readQuerySchema.safeParse(req.query);
    if (!query.success) throw new VitrineeError("EvidenceReadDenied", "a file of a dispute opens only with a signed read link", { details: {} });
    const { reader, exp, sig } = query.data;
    const expiresAt = Number(exp);
    const nowSeconds = Math.floor(now().getTime() / 1000);
    if (expiresAt < nowSeconds || expiresAt > nowSeconds + EVIDENCE_READ_MAX_SECONDS) throw new VitrineeError("EvidenceReadDenied", "the read link has expired or reaches too far ahead", { details: { exp: expiresAt } });
    const claim = record.dispute?.claimJws === undefined ? null : claimPayload(record.dispute.claimJws);
    const claimant = claim?.claimant?.split(":").pop();
    const parties = [escrow.arbiter, escrow.payee, ...(claimant === undefined ? [] : [claimant])];
    if (!parties.includes(reader) || !verifyEvidenceRead({ escrow: escrow.contract, orderId: id, sha256, reader, expiresAt }, sig, nowSeconds)) {
      throw new VitrineeError("EvidenceReadDenied", "only the arbiter, the store's payout account or the claimant may read this file", { details: {} });
    }
    const entry = filesOf(record).find((f) => f.sha256 === sha256);
    const file = entry === undefined ? undefined : await evidence.get(id, sha256);
    if (entry === undefined || file === undefined) throw new VitrineeError("OrderNotFound", "the store keeps no such file for this dispute", { details: { orderId: id, sha256 } });
    log("dispute evidence read", { orderId: id, sha256, reader });
    res.set({ "Content-Type": entry.mediaType, "Content-Disposition": `attachment; filename="${sha256.slice(0, 16)}"`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" });
    res.send(file.bytes);
  });

  app.post("/orders/:id/dispute/response/prepare", async (req: Request, res: Response) => {
    const id = String(req.params["id"]);
    const record = heldOrder(id);
    const { response } = parse(prepareBodySchema, req.body);
    const purchase = await purchaseOf(id);
    const respondBy = checkOpen(record, purchase);
    const hash = checkDocument(record, purchase, response);
    const xdr = await deps.writer.prepareRespond({ orderRef: id, responseHash: hash }, escrow.payee, RESPOND_VALID_SECONDS);
    res.json({ xdr, response_hash: hash, payee: escrow.payee, respond_by: respondBy.toISOString(), network_passphrase: deps.networkPassphrase });
  });

  app.post("/orders/:id/dispute/response/submit", async (req: Request, res: Response) => {
    const id = String(req.params["id"]);
    const record = heldOrder(id);
    const body = parse(submitBodySchema, req.body);
    const purchase = await purchaseOf(id);
    const hash = checkDocument(record, purchase, body.response);
    // Sent only if it is exactly respond(this order, this document) on this escrow, from the payout account.
    const call = body.signed_xdr === undefined ? null : decodeEscrowCall(body.signed_xdr, deps.networkPassphrase);
    const args = call?.args ?? [];
    const orderRef = args[0] instanceof Uint8Array ? Buffer.from(args[0]).toString("utf8") : null;
    const signedHash = args[1] instanceof Uint8Array ? Buffer.from(args[1]).toString("hex") : null;
    const exact =
      call !== null && call.contract === escrow.contract && call.fn === "respond" && args.length === 2 && orderRef === id && signedHash === hash && call.source === escrow.payee && call.feeStroops <= MAX_RESPOND_FEE_STROOPS;
    if (body.signed_xdr !== undefined && !exact) throw refused("the signed transaction is not this store's respond for this order and this response", { orderId: id });
    // The escrow already holds this answer: a send that landed earlier. Keep the document; send nothing.
    if (purchase.status === "responded" && purchase.responseHash === hash) {
      await keep(id, body.response, hash, call?.hash ?? record.dispute?.response?.transaction ?? null);
      res.json(view(heldOrder(id), purchase));
      return;
    }
    const signedXdr = body.signed_xdr;
    if (call === null || signedXdr === undefined) throw refused("the escrow does not hold this answer yet: send it with its signed transaction", { orderId: id });
    checkOpen(record, purchase);
    try {
      await deps.writer.submitSigned("respond", signedXdr);
    } catch (error) {
      // It may have landed anyway: the same request, sent again, keeps it once the escrow shows it.
      throw new VitrineeError("EscrowError", "the answer could not be confirmed on Stellar; send the same answer again in a minute", { cause: error, details: { orderId: id, transaction: call.hash } });
    }
    const after = await purchaseOf(id);
    if (after.responseHash !== hash) {
      throw new VitrineeError("EscrowError", "the respond transaction landed but the escrow holds another answer", { details: { orderId: id, transaction: call.hash } });
    }
    await keep(id, body.response, hash, call.hash);
    res.json(view(heldOrder(id), after));
  });
}
