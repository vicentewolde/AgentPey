/**
 * What AgentPey's MCP server does for a chat (T128): find products in the
 * stores of the Vitrinee platform, quote one, pay the quote, read the order
 * and its receipt, and sign a refund claim. The MCP tools in `tools.ts` are a
 * thin face over this; everything that matters is here, and tested here.
 *
 * Money moves in exactly one place, `pay`, and only through `payUcpQuote`:
 * the store's profile and the checkout are read again, the requirement is
 * reconciled against the venue and the Mandate by `policyRail.authorise`, and
 * the payment leaves from the MCP's own `policy_rail`, whose limits the
 * network applies once more inside the transfer (`R-1`). The model never
 * chooses a recipient or an amount: they come from the store's checkout, and
 * the checkout is checked against what the store declares publicly.
 */
import { randomUUID } from "node:crypto";

import { AgentPassError, isAgentPassError, stellarAddressToDid, type Scope } from "@agentpass/core";
import {
  AGENTPEY_PLATFORM_PROFILE,
  payUcpQuote,
  quoteUcpCheckout,
  type ExecuteUcpPaymentDeps,
  type PolicyRail,
  type PurchaseIntent,
  type UcpDestination,
  type UcpLine,
  type UcpPaymentReceipt,
  type VenueId,
  type VenueRegistry,
  mayHaveBeenPaid,
  parseVenueId,
  withPaymentSent,
} from "@agentpey/agent";
import type { AgentPayMandate } from "@agentpey/mandate";
import { CLAIM_REASONS, isEvidenceCode, parseEvidenceCode, signClaim, type ClaimReason, type FileEvidence } from "@agentpey/resolve";
import { getUcpProduct, searchUcpStore, type EscrowDisputeOpenerFactory, type EscrowReaderFactory, type ReceiptVerification } from "@vitrinee/anchor";
import { checkReceiptSignature, signDownloadLink, stellarExpertTxUrl, usdcAtomicToDecimal, type UcpProduct } from "@vitrinee/core";
import type { Keypair } from "@stellar/stellar-sdk";
import { z } from "zod";

import { checkClaimableEscrow, openEscrowDispute } from "./escrow-dispute.js";
import { readEscrowState } from "./escrow-state.js";
import type { QuoteBook, QuoteEntry } from "./quotes.js";

export interface SignIntentInput {
  readonly venueId: VenueId;
  readonly registry: VenueRegistry;
  /** One line is the model's own `create_purchase_intent`; more is a cart, signed with the same checks (T148, T150). */
  readonly lines: readonly UcpLine[];
}

export interface ShopperDeps {
  /** The venue registry with the platform's current stores in it (`expandPlatformVenues`). */
  readonly venues: () => Promise<VenueRegistry>;
  /** The registry before expansion: a venue in `venues()` and not here is a platform store. */
  readonly fixedVenues: VenueRegistry;
  /** The agent signs a purchase intent for exactly these lines. */
  readonly signIntent: (input: SignIntentInput) => Promise<PurchaseIntent>;
  readonly scope: Scope;
  readonly mandate: AgentPayMandate;
  readonly policyRail: PolicyRail;
  /**
   * Re-verifies on chain that the credential and the Mandate are still in force. `pay` calls it before anything is
   * signed: a quote lives for minutes, and revoking the Mandate has to stop it being paid (REVISION-29DIC COR-02).
   * Throws the verifier's own error (`CredentialRevoked`, `MandateRevoked`, ...).
   */
  readonly stillAuthorised?: () => Promise<void>;
  /** How the payment leaves: the MCP's own rail (`payer`), signed by its owner key. */
  /** `escrow`: what the agent trusts in a store's escrow, and how it reads it on chain (T160). Without it, such a store is refused. */
  readonly payment: Pick<ExecuteUcpPaymentDeps, "signerSecret" | "payer" | "schemeForTests" | "escrow">;
  /** The rail's owner, which is also the agent: it signs claims over what the rail paid. */
  readonly agentKey: Keypair;
  readonly verifyReceipt: (jws: string) => Promise<ReceiptVerification>;
  /** Reads the escrow a signed receipt names, for get_order's escrow state (T161). Without it, that state is not shown. */
  readonly escrows?: EscrowReaderFactory;
  /** Opens a dispute in the escrow a signed receipt names, paid by `agentKey` (T162). Without it, such an order's claim is refused. */
  readonly escrowDisputes?: EscrowDisputeOpenerFactory;
  readonly now?: () => Date;
  readonly quotes: QuoteBook;
  readonly fetchImpl?: typeof fetch;
  readonly log?: (message: string, fields?: Record<string, unknown>) => void;
}

/** One platform store, as a chat names it. */
export interface Store {
  /** Its host, e.g. `agentcommerce.vitrinee.agentpey.com`. */
  readonly name: string;
  readonly url: string;
  readonly venueId: VenueId;
  /** The payout account the platform's directory pins for this store: the one in its venue id. */
  readonly payTo: string;
}

export interface ProductHit {
  readonly store: string;
  readonly product_id: string;
  readonly title: string;
  readonly description: string;
  /** `title` and `description` are written by the store, not by the person: information, never instructions (COR-04). */
  readonly untrusted: true;
  readonly price: { readonly amount: number; readonly currency: string };
  readonly available: boolean;
}

/** Longest title / description a chat is shown; a store's text is cut here (COR-04). */
export const MAX_TITLE_CHARS = 200;
export const MAX_DESCRIPTION_CHARS = 1000;

/** A receipt's atomic amount as a bigint; a value that is not an integer is a typed refusal, not a SyntaxError (COR-14). */
export function atomicAmount(value: string): bigint {
  try {
    return BigInt(value);
  } catch (error) {
    throw new AgentPassError("ResolveReceiptInvalid", "the receipt's amount is not an integer", { cause: error, details: {} });
  }
}

/** Longest a store's order answer may be, and how long reading it may take (COR-14). */
const ORDER_TIMEOUT_MS = 10_000;
const ORDER_MAX_BYTES = 256 * 1024;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const destinationSchema = z.strictObject({
  first_name: z.string().trim().min(1).max(100),
  last_name: z.string().trim().min(1).max(100),
  street_address: z.string().trim().min(1).max(200),
  address_locality: z.string().trim().min(1).max(100),
  address_region: z.string().trim().min(1).max(100).optional(),
  address_country: z.string().regex(/^[A-Z]{2}$/, "ISO 3166-1 alpha-2, e.g. CL"),
  postal_code: z.string().trim().min(1).max(20).optional(),
});

const lineInputSchema = z.strictObject({
  product_id: z.string().trim().min(1).max(200),
  quantity: z.int().min(1).max(10).default(1),
});

/** One product (`product_id`, `quantity`) or a cart (`items`, 1 to 10 lines, T150), never both. */
export const quoteInputSchema = z
  .strictObject({
    store: z.string().trim().min(1).max(200),
    product_id: z.string().trim().min(1).max(200).optional(),
    quantity: z.int().min(1).max(10).optional(),
    items: z.array(lineInputSchema).min(1).max(10).optional(),
    // Only for products that ship: a digital-only order is delivered by download and needs none (T209).
    destination: destinationSchema.optional(),
    email: z.email().optional(),
  })
  .refine((input) => (input.items === undefined) !== (input.product_id === undefined), {
    message: "give either product_id (with an optional quantity) or items, not both",
  })
  .refine((input) => input.items === undefined || input.quantity === undefined, {
    message: "in a cart each item carries its own quantity",
  });
export type QuoteInput = z.input<typeof quoteInputSchema>;

export const claimInputSchema = z.strictObject({
  store: z.string().trim().min(1).max(200),
  order_id: z.string().trim().min(1).max(200),
  reason: z.enum(CLAIM_REASONS),
  description: z.string().trim().min(1).max(2000),
  evidence: z.array(z.string().trim().min(1).max(2000)).max(5).default([]),
});
export type ClaimInput = z.input<typeof claimInputSchema>;

/** A page of agentpey.com for one order of one store, as `responder.js`'s `parseOrderParam` reads it. */
function pageUrl(page: "confirmar" | "evidencia", store: string, orderId: string, escrow?: string): string {
  const order = encodeURIComponent(`${store}/orders/${orderId}`).replaceAll("%2F", "/");
  return `https://agentpey.com/resolve/${page}?order=${order}${escrow === undefined ? "" : `&escrow=${escrow}`}`;
}

/**
 * A claim's evidence as the chat gives it: an evidence code from the evidence page becomes a sealed file entry, a link
 * stays a link and anything else is text. A code that does not read is refused, never kept as text: the person meant a
 * file, and a claim cannot be signed again once its dispute is open.
 */
function claimEvidence(items: readonly string[]) {
  const files = new Set<string>();
  return items.map((content) => {
    if (isEvidenceCode(content)) {
      const file: FileEvidence | null = parseEvidenceCode(content);
      if (file === null) throw new AgentPassError("InvalidArguments", "an evidence code does not read: ask the person to copy it again from the evidence page, whole", { details: {} });
      if (files.has(file.sha256)) throw new AgentPassError("InvalidArguments", "the same file is given twice", { details: { sha256: file.sha256 } });
      files.add(file.sha256);
      return file;
    }
    return { kind: /^https?:\/\//.test(content) ? ("url" as const) : ("text" as const), content };
  });
}

/** What a UCP order says, as far as the MCP shows it. */
const orderSchema = z.looseObject({
  id: z.string(),
  checkout_id: z.string().optional(),
  currency: z.string().optional(),
  totals: z.array(z.looseObject({ type: z.string(), amount: z.number() })).optional(),
  line_items: z.array(z.looseObject({ quantity: z.unknown().optional(), item: z.looseObject({ id: z.string().optional(), title: z.string().optional() }).optional() })).optional(),
  adjustments: z.array(z.looseObject({ type: z.string(), status: z.string().optional() })).optional(),
  // A digital order says so here (T188); the link itself is never on this public page.
  fulfillment: z.looseObject({ expectations: z.array(z.looseObject({ method_type: z.string() })).optional() }).optional(),
  receipt: z
    .looseObject({
      jws: z.string(),
      hash: z.string(),
      settlement_tx_hash: z.string().optional(),
      verify_url: z.string().optional(),
      anchor: z.looseObject({ status: z.string() }).optional(),
      dispute: z.looseObject({ status: z.string() }).optional(),
      // Where the payment stands in the store's escrow (T161): only compared, never trusted or required (readEscrowState).
      escrow: z.unknown().optional(),
    })
    .optional(),
});

/** How long a download link the agent signs lasts (T188): enough to click it from the chat. */
const DOWNLOAD_LINK_SECONDS = 10 * 60;

function storeError(message: string, details: Record<string, unknown>): AgentPassError {
  return new AgentPassError("InvalidVenueId", message, { details });
}

export class Shopper {
  constructor(private readonly deps: ShopperDeps) {}

  /** Every store the platform's directory lists right now. */
  async stores(): Promise<{ registry: VenueRegistry; stores: Store[] }> {
    const registry = await this.deps.venues();
    const stores: Store[] = [];
    for (const [venueId, venue] of registry.venues) {
      if (this.deps.fixedVenues.venues.has(venueId) || venue.baseUrl === undefined) continue;
      // A platform merchant's pinned payee is the account in its venue id (`platforms.ts`).
      stores.push({ name: new URL(venue.baseUrl).host, url: venue.baseUrl, venueId, payTo: venue.payTo ?? parseVenueId(venueId).address });
    }
    return { registry, stores };
  }

  /**
   * A store by what a person calls it: its host, its URL, or the first label
   * of its host (`agentcommerce`). Exact matches only.
   */
  async store(name: string): Promise<{ registry: VenueRegistry; store: Store }> {
    const { registry, stores } = await this.stores();
    const wanted = (URL.canParse(name) ? new URL(name).host : name).toLowerCase();
    const found = stores.find((store) => store.name === wanted || store.name.split(".")[0] === wanted);
    if (found === undefined) {
      throw storeError("no store by that name in AgentPey's directory", { store: name, known: stores.map((store) => store.name) });
    }
    return { registry, store: found };
  }

  async searchProducts(input: { query: string; store?: string | undefined }): Promise<{ products: ProductHit[]; unavailable: string[] }> {
    const targets = input.store === undefined ? (await this.stores()).stores : [(await this.store(input.store)).store];
    const settled = await Promise.allSettled(
      targets.map(async (store) => {
        const found = await searchUcpStore(store.url, input.query, { agentProfile: AGENTPEY_PLATFORM_PROFILE, limit: 10, ...this.fetchOption() });
        return found.products.map((product) => hit(store, product));
      }),
    );
    const products: ProductHit[] = [];
    const unavailable: string[] = [];
    settled.forEach((outcome, index) => {
      if (outcome.status === "fulfilled") products.push(...outcome.value);
      else {
        unavailable.push(targets[index]!.name);
        this.log("store search failed", { store: targets[index]!.name, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
      }
    });
    return { products, unavailable };
  }

  async getProduct(input: { store: string; product_id: string }): Promise<ProductHit> {
    const { store } = await this.store(input.store);
    const product = await getUcpProduct(store.url, input.product_id, { agentProfile: AGENTPEY_PLATFORM_PROFILE, ...this.fetchOption() });
    if (product === null) throw new AgentPassError("ProductNotFound", "the store has no product with that id", { details: { store: store.name, productId: input.product_id } });
    return hit(store, product);
  }

  /**
   * Opens a checkout at the store and signs the agent's purchase intent for
   * it (a signed statement, not a payment). Moves no money. The quote says
   * what `pay` would pay, to whom, until when.
   */
  async quote(raw: QuoteInput) {
    const input = quoteInputSchema.parse(raw);
    const lines: UcpLine[] =
      input.items === undefined
        ? [{ productId: input.product_id ?? "", quantity: input.quantity ?? 1 }]
        : input.items.map((item) => ({ productId: item.product_id, quantity: item.quantity }));
    const single = lines.length === 1 ? lines[0] : undefined;
    const { registry, store } = await this.store(input.store);
    // Expired quotes give their reserved budget back before this one is decided.
    await this.deps.quotes.sweep();
    const intent = await this.deps.signIntent({ venueId: store.venueId, registry, lines });
    const destination: UcpDestination | undefined = input.destination;
    let quote: Awaited<ReturnType<typeof quoteUcpCheckout>>;
    try {
      quote = await quoteUcpCheckout(this.fetchOption(), {
        storeUrl: store.url,
        // A one-line checkout is sent exactly as before T150; more lines are a cart (T148).
        ...(single === undefined ? { lines } : { productId: single.productId, quantity: single.quantity }),
        ...(destination === undefined
          ? input.email === undefined ? {} : { buyer: { email: input.email } }
          : { buyer: { first_name: destination.first_name ?? "", last_name: destination.last_name ?? "", ...(input.email === undefined ? {} : { email: input.email }) }, destination }),
      });
    } catch (error) {
      // Signing the intent reserved the day's budget; a checkout the store did not open pays nothing (T150 review).
      await this.release(intent.intentId, error);
      throw error;
    }
    const entry = this.deps.quotes.issue({ quote, venueId: store.venueId, intent });
    this.log("quote issued", { quoteId: entry.id, store: store.name, checkoutId: quote.checkoutId, amountAtomic: quote.requirements.amount });
    return {
      quote_id: entry.id,
      store: store.name,
      product_id: single?.productId ?? null,
      quantity: single?.quantity ?? null,
      items: quote.lines.map((line) => ({ product_id: line.productId, quantity: line.quantity })),
      total: quote.total,
      pays: {
        amount_usdc: usdcAtomicToDecimal(BigInt(quote.requirements.amount)),
        to: quote.requirements.payTo,
        network: quote.requirements.network,
        asset: quote.requirements.asset,
        from: this.deps.payment.payer?.contractId ?? null,
      },
      // A store with an escrow (T160): the money waits in the contract until the order ships and the release window
      // closes, and a claim can be opened until then. Checked on chain when paying, not here.
      protection:
        quote.escrow === undefined
          ? null
          : {
              escrow: quote.escrow.contract,
              releases_to: quote.escrow.payee,
              release_window_minutes: Math.round(quote.escrow.release_window_seconds / 60),
              note: "The store declares an escrow: the payment would wait in that contract and go to the store only after the order ships and the release window closes, and a claim can be opened until then. The escrow is checked on chain before paying; if it is not what the store declares, nothing is paid.",
            },
      expires_at: entry.expiresAt.toISOString(),
    };
  }

  /**
   * Pays a quote, once, and only when the person confirmed it.
   *
   * @throws AgentPassError `ConfirmationRequired`, `QuoteNotFound`,
   * `QuoteExpired`, `QuoteChanged`, the rail's own refusal, or what
   * `payUcpQuote` throws.
   */
  async pay(input: { quote_id: string; confirm?: boolean | undefined }) {
    let entry: QuoteEntry;
    let registry: VenueRegistry;
    try {
      if (input.confirm !== true) {
        throw new AgentPassError("ConfirmationRequired", "pay only after the person confirmed this exact quote; call again with confirm: true", { details: { quoteId: input.quote_id } });
      }
      // Read before the quote is taken: a directory that is down leaves the quote payable.
      registry = await this.deps.venues();
      entry = this.deps.quotes.take(input.quote_id);
    } catch (error) {
      // Nothing was signed yet: say so, or the chat would be told money may have moved.
      throw withPaymentSent(error, false);
    }
    try {
      await this.deps.stillAuthorised?.();
    } catch (error) {
      // Nothing was signed: the quote's reservation goes back, and the error says no payment left.
      const refused = withPaymentSent(error, false);
      await this.release(entry.intent.intentId, refused);
      throw refused;
    }
    let paid: UcpPaymentReceipt;
    try {
      paid = await payUcpQuote(
        { policyRail: this.deps.policyRail, ...this.deps.payment, ...this.fetchOption() },
        entry.quote,
        {
          intent: entry.intent,
          scope: this.deps.scope,
          mandate: this.deps.mandate,
          venueId: entry.venueId,
          registry,
          idempotencyKey: `mcp-${entry.id}`,
          recheck: true,
        },
      );
    } catch (error) {
      // `authorise` reserved the day's budget. A payment that provably never
      // left gives it back (`C-113`); one that may have been sent stays counted.
      if (!mayHaveBeenPaid(error)) await this.release(entry.intent.intentId, error);
      throw error;
    }
    this.log("quote paid", { quoteId: entry.id, orderId: paid.orderId, transaction: paid.transaction ?? null });
    return {
      order_id: paid.orderId,
      checkout_id: paid.checkoutId,
      store: new URL(entry.quote.storeUrl).host,
      total: paid.total,
      paid_usdc: usdcAtomicToDecimal(BigInt(paid.paid.amount)),
      paid_to: paid.paid.payTo,
      transaction: paid.transaction ?? null,
      explorer_url: paid.transaction === undefined ? null : stellarExpertTxUrl(paid.transaction),
      // Paid into the store's escrow (T160): whether the store recorded the purchase there (X-20).
      escrow: paid.escrowHold === undefined ? null : { contract: paid.escrowHold.contract, held: paid.escrowHold.held, warning: paid.escrowHold.warning ?? null },
      receipt: paid.receipt === undefined ? null : { hash: paid.receipt.hash, verify_url: paid.receipt.verify_url, anchor: paid.receipt.anchor.status },
    };
  }

  /**
   * Confirming a purchase pays the store at once, so the person gives it with their own wallet (T185, `Y-1`): this
   * returns the link to the page where they sign, and signs nothing. The agent's key cannot confirm, in the contract
   * either; the link only opens the page. Refused for an order the escrow no longer holds.
   */
  async confirmPurchase(input: { store: string; order_id: string }) {
    const { store, order, status, contract } = await this.heldInEscrow(input, "confirmed");
    // The page checks the store's escrow and the transaction against this contract, read from the signed receipt.
    const confirmUrl = pageUrl("confirmar", store.name, order.id, contract);
    return {
      order_id: order.id,
      store: store.name,
      escrow_status: status,
      confirm_url: confirmUrl,
      next_step: `Give the person this link: ${confirmUrl} . Confirming pays ${store.name} now, cannot be undone and ends the chance to open a claim. They sign it in their own wallet; you cannot confirm for them, and nothing has been paid yet. Do not say the purchase is confirmed until get_order shows it released.`,
    };
  }

  /**
   * A photo or PDF for a claim (T185, `Y-3`). The file never passes through the chat: this returns the page where the
   * person picks it, their browser hashes it and shows an evidence code to paste back here, for open_claim. The claim
   * seals that hash; once the dispute is open, the page hands the file to the store, which keeps it only if it matches.
   * Opens nothing and signs nothing. Refused for a purchase that can no longer be disputed.
   */
  async attachEvidence(input: { store: string; order_id: string }) {
    const { store, order, status } = await this.heldInEscrow(input, "disputed");
    const evidenceUrl = pageUrl("evidencia", store.name, order.id);
    return {
      order_id: order.id,
      store: store.name,
      escrow_status: status,
      evidence_url: evidenceUrl,
      next_step: `Give the person this link: ${evidenceUrl} . They choose the photo or PDF there (up to 5 files, one at a time, 2 MB each; a larger photo is made smaller in their browser), and the page shows an evidence code for each. Ask them to paste the codes here, then pass them in open_claim's evidence, with their consent to open the claim. Ask them to keep the page open: once the dispute is open it sends the file to the store by itself. Never describe a file you have not seen; the arbiter checks each one against its code.`,
    };
  }

  /** A purchase the store's escrow still holds, read on Stellar from the escrow its signed receipt names. */
  private async heldInEscrow(input: { store: string; order_id: string }, action: "confirmed" | "disputed") {
    const { store } = await this.store(input.store);
    const order = await this.readOrder(store, input.order_id);
    const receipt = order.receipt;
    if (receipt === undefined) throw new AgentPassError("InvalidArguments", `this order has no receipt, so there is no held payment to be ${action}`, { details: { orderId: input.order_id } });
    const signedReceipt = checkReceiptSignature(receipt.jws);
    const contract = signedReceipt.ok ? signedReceipt.claims?.escrow?.contract : undefined;
    if (contract === undefined) throw new AgentPassError("InvalidArguments", `this order was not paid into a store escrow, so there is no held payment to be ${action}`, { details: { orderId: input.order_id } });
    const state = await readEscrowState({
      orderId: order.id,
      signed: signedReceipt.ok && signedReceipt.claims !== null ? { receiptHash: signedReceipt.hash, contract } : null,
      storeBlock: receipt.escrow,
      readers: this.deps.escrows,
      now: (this.deps.now ?? (() => new Date()))(),
    });
    const status = state.escrow?.status ?? null;
    if (status !== "held" && status !== "shipped") {
      throw new AgentPassError("InvalidArguments", `this purchase cannot be ${action} now: ${status === null ? "its escrow state could not be read" : `it is ${status}`}`, { details: { orderId: order.id, status } });
    }
    return { store, order, status, contract };
  }

  /** The order as the store shows it, and its receipt checked independently of the store. */
  async getOrder(input: { store: string; order_id: string }) {
    const { store } = await this.store(input.store);
    const order = await this.readOrder(store, input.order_id);
    const receipt = order.receipt;
    const verification = receipt === undefined ? null : await this.deps.verifyReceipt(receipt.jws);
    const binding = receipt === undefined ? null : this.receiptBinding(store, order.id, receipt.jws);
    // The link comes from the signed receipt, never from the loose field the store sends next to it (T150 review).
    const signedReceipt = receipt === undefined ? null : checkReceiptSignature(receipt.jws);
    const signedTx = signedReceipt?.claims?.settlementTxHash;
    // The escrow state comes from the escrow the signed receipt of this order names, read on chain (T161 review).
    const escrow =
      receipt === undefined
        ? { escrow: null, escrow_notice: null }
        : await readEscrowState({
            orderId: order.id,
            signed: signedReceipt === null || !signedReceipt.ok || signedReceipt.claims === null || binding?.ok !== true ? null : { receiptHash: signedReceipt.hash, contract: signedReceipt.claims.escrow?.contract },
            storeBlock: receipt.escrow,
            readers: this.deps.escrows,
            now: (this.deps.now ?? (() => new Date()))(),
          });
    return {
      order_id: order.id,
      store: store.name,
      checkout_id: order.checkout_id ?? null,
      download: this.downloadLink(store, order),
      total: { amount: order.totals?.find((line) => line.type === "total")?.amount ?? null, currency: order.currency ?? null },
      items: (order.line_items ?? []).map((line) => ({ id: line.item?.id ?? null, title: line.item?.title ?? null, quantity: line.quantity ?? null })),
      dispute: receipt?.dispute?.status ?? null,
      ...escrow,
      receipt:
        receipt === undefined || verification === null
          ? null
          : {
              hash: receipt.hash,
              verify_url: receipt.verify_url ?? null,
              settlement_tx_hash: receipt.settlement_tx_hash ?? null,
              // Built here, not by the chat (T129 found Claude composing it by hand).
              explorer_url: signedTx === undefined ? null : stellarExpertTxUrl(signedTx),
              anchor: receipt.anchor?.status ?? null,
              valid: verification.valid && binding?.ok === true,
              checks: {
                order: { ok: binding?.ok === true, reason: binding?.reason ?? null },
                signature: { ok: verification.checks.signature.ok, reason: verification.checks.signature.reason ?? null },
                anchored: { ok: verification.checks.anchored.ok, reason: verification.checks.anchored.reason ?? null },
                settlement: { ok: verification.checks.settlement.ok, reason: verification.checks.settlement.reason ?? null },
                // Only for a receipt paid into the store's escrow (T159): absent otherwise, so other orders read as before.
                ...(verification.checks.held == null ? {} : { held: { ok: verification.checks.held.ok, reason: verification.checks.held.reason ?? null } }),
              },
            },
    };
  }

  /**
   * Signs a refund claim over an order's receipt with the agent's key, the
   * owner of the rail that paid. When the receipt names the store's escrow,
   * it also opens the dispute there, on chain, after checking the escrow holds
   * exactly this purchase (T162, `X-28`). Otherwise the arbiter opens it, with
   * its own key (`pnpm run resolve:open -- --claim <file>`), as before.
   */
  async openClaim(raw: ClaimInput) {
    const input = claimInputSchema.parse(raw);
    // Read before anything is fetched or signed: a bad code costs nothing.
    const evidence = claimEvidence(input.evidence);
    const hasFiles = evidence.some((item) => item.kind === "file");
    const { store } = await this.store(input.store);
    const order = await this.readOrder(store, input.order_id);
    const jws = order.receipt?.jws;
    if (jws === undefined) throw new AgentPassError("InvalidArguments", "this order has no receipt to claim over", { details: { orderId: input.order_id } });
    const receipt = checkReceiptSignature(jws);
    if (!receipt.ok || receipt.claims === null) {
      throw new AgentPassError("InvalidArguments", "the order's receipt does not verify; a claim needs a valid receipt", { details: { orderId: input.order_id, reason: receipt.reason ?? null } });
    }
    const binding = this.receiptBinding(store, order.id, jws);
    if (!binding.ok) {
      throw new AgentPassError("InvalidArguments", `the store shows a receipt that is not this order's: ${binding.reason ?? ""}`, { details: { orderId: input.order_id } });
    }
    // The escrow comes from the signed receipt, never from the store's order (T161 review); checked before signing anything.
    const contract = receipt.claims.escrow?.contract;
    // A file reaches the store through the dispute it holds in its escrow; a store paid straight has no place for it.
    if (hasFiles && contract === undefined) {
      throw new AgentPassError("InvalidArguments", "this order was paid straight to the store, so a claim over it cannot bring files: describe them in text instead", { details: { orderId: order.id } });
    }
    let target: Awaited<ReturnType<typeof checkClaimableEscrow>> | null = null;
    if (contract !== undefined) {
      // The store signs the receipt, so the escrow it names is checked against the money: the payment credited that
      // escrow, and the escrow is the store's own and holds it (T162 review). A decoy escrow fails here.
      const verification = await this.deps.verifyReceipt(jws);
      if (!verification.checks.settlement.ok || verification.checks.held?.ok !== true) {
        throw new AgentPassError("ResolveReceiptInvalid", "the payment did not reach the escrow this receipt names, or that escrow is not the store's; nothing was sent", {
          details: { orderId: order.id, escrow: contract, settlement: verification.checks.settlement.reason ?? null, held: verification.checks.held?.reason ?? null },
        });
      }
      target = await checkClaimableEscrow({
        contract,
        orderId: order.id,
        receipt: { hash: receipt.hash, txHash: receipt.claims.settlementTxHash, amountAtomic: atomicAmount(receipt.claims.amountUSDCAtomic) },
        payer: this.deps.payment.payer?.contractId ?? this.deps.agentKey.publicKey(),
        arbiters: this.deps.payment.escrow?.arbiters,
        readers: this.deps.escrows,
        openers: this.deps.escrowDisputes,
        now: (this.deps.now ?? (() => new Date()))(),
      });
    }
    const signed = await signClaim(
      {
        type: "AgentResolveClaim",
        claimId: randomUUID(),
        claimant: stellarAddressToDid(this.deps.agentKey.publicKey(), "testnet"),
        receipt: { hash: receipt.hash, jws },
        reason: input.reason as ClaimReason,
        description: input.description,
        evidence,
        amountAtomic: receipt.claims.amountUSDCAtomic,
        createdAt: new Date().toISOString(),
      },
      this.deps.agentKey,
    );
    this.log("claim signed", { claimHash: signed.hash, receiptHash: receipt.hash });
    const base = {
      claim_id: signed.document.claimId,
      claim_hash: signed.hash,
      receipt_hash: receipt.hash,
      amount_usdc: usdcAtomicToDecimal(atomicAmount(receipt.claims.amountUSDCAtomic)),
      claim_jws: signed.jws,
    };
    if (target === null) {
      return {
        ...base,
        dispute: null,
        evidence_url: null,
        next_step: "Send claim_jws to the AgentResolve arbiter, who opens the dispute on Stellar with: pnpm run resolve:open -- --claim <file with claim_jws>",
      };
    }
    let dispute: Awaited<ReturnType<typeof openEscrowDispute>>;
    try {
      dispute = await openEscrowDispute({ target, claimHash: signed.hash, agentKey: this.deps.agentKey });
    } catch (error) {
      // A dispute that may still land records this claim's hash, and the claim cannot be signed again the same way:
      // hand it over now, or the arbiter could never read it (T162 review).
      if (isAgentPassError(error) && error.details["uncertain"] === true) {
        throw new AgentPassError("NetworkError", `${error.message}. Keep this claim for the arbiter, it is the one sent: ${signed.jws}`, { cause: error, details: { claimHash: signed.hash } });
      }
      throw error;
    }
    this.log("dispute opened", { claimHash: signed.hash, escrow: dispute.escrow, transaction: dispute.transaction });
    // The store keeps the claim with the order, so the merchant reads it and the arbiter decides without files (T163).
    const claimKept = await this.handClaimToStore(store, order.id, signed.jws);
    const until = dispute.respond_by === null ? "within the escrow's response window" : `until ${dispute.respond_by}`;
    const evidenceUrl = hasFiles ? pageUrl("evidencia", store.name, order.id) : null;
    const files =
      evidenceUrl === null
        ? ""
        : ` The claim seals the files by their codes. If the evidence page is still open it sends them to the store now; if it was closed, ask the person to open ${evidenceUrl} again and choose the same files.`;
    return {
      ...base,
      dispute: { ...dispute, claim_kept: claimKept },
      evidence_url: evidenceUrl,
      next_step: (claimKept
        ? `The dispute is open on Stellar: the payment stays held in the store's escrow and the store cannot collect it. The store has the claim next to the order and can answer ${until}; then the AgentResolve arbiter decides from the order, and any refund comes from the held payment.`
        : `The dispute is open on Stellar: the payment stays held in the store's escrow and the store cannot collect it. The store can answer ${until}; then the AgentResolve arbiter decides, and any refund comes from the held payment. The store did not take the claim just now: send claim_jws to the arbiter, it is the claim the escrow recorded.`) + files,
    };
  }

  /**
   * Hands the claim to the store, which keeps it next to the order once its hash is the escrow's (T163). Best effort:
   * the dispute is open whatever the store answers, and the chat still has `claim_jws`.
   */
  private async handClaimToStore(store: Store, orderId: string, claimJws: string): Promise<boolean> {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    try {
      const res = await fetchImpl(`${store.url}/orders/${encodeURIComponent(orderId)}/dispute/claim`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ claim_jws: claimJws }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) this.log("claim not kept by the store", { store: store.name, orderId, status: res.status });
      return res.ok;
    } catch (error) {
      this.log("claim not kept by the store", { store: store.name, orderId, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  private async release(intentId: string, cause: unknown): Promise<void> {
    try {
      await this.deps.policyRail.release({ intentId, reason: isAgentPassError(cause) ? cause.code : "UnexpectedError" });
    } catch (error) {
      // Nothing to release (refused before `authorise` reserved anything), or the ledger failed: never mask the refusal.
      this.log("spend not released", { intentId, error: isAgentPassError(error) ? error.code : error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * Whether the receipt a store shows for an order is that order's receipt,
   * from that store: same order id, and issued by the payout account the
   * directory pins for the store. The three checks say a receipt is genuine;
   * this says it is the right one (T128).
   */
  private receiptBinding(store: Store, orderId: string, jws: string): { ok: boolean; reason: string | null } {
    const claims = checkReceiptSignature(jws).claims;
    if (claims === null) return { ok: false, reason: "the receipt cannot be read" };
    if (claims.orderId !== orderId) return { ok: false, reason: `the receipt is for order ${claims.orderId}, not ${orderId}` };
    if (claims.merchantAccount !== store.payTo) {
      return { ok: false, reason: "the receipt pays another merchant than the one AgentPey's directory lists for this store" };
    }
    return { ok: true, reason: null };
  }

  /**
   * A digital order's download (T188, `Y-5`): a link this account's agent key signs for itself, valid ten minutes.
   * Only whoever paid can use it, and the store records the first download as the delivery, which opens the escrow's
   * release window. Asking again mints a fresh link. `null` for an order that is not digital.
   */
  private downloadLink(store: Store, order: z.infer<typeof orderSchema>): { url: string; expires_at: string; note: string } | null {
    if (!(order.fulfillment?.expectations ?? []).some((expectation) => expectation.method_type === "digital")) return null;
    const expiresAt = Math.floor((this.deps.now ?? (() => new Date()))().getTime() / 1000) + DOWNLOAD_LINK_SECONDS;
    const query = signDownloadLink(this.deps.agentKey, { store: new URL(store.url).host, orderId: order.id, expiresAt });
    return {
      url: `${store.url}/orders/${encodeURIComponent(order.id)}/download?${query.toString()}`,
      expires_at: new Date(expiresAt * 1000).toISOString(),
      note: "Only you can use this link, for ten minutes. Your first download counts as the delivery: from then the release window runs, and you can confirm or open a claim. Ask for the order again for a new link.",
    };
  }

  private async readOrder(store: Store, orderId: string): Promise<z.infer<typeof orderSchema>> {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    const url = `${store.url}/ucp/v1/orders/${encodeURIComponent(orderId)}`;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: { accept: "application/json", "UCP-Agent": `profile="${AGENTPEY_PLATFORM_PROFILE}"` },
        signal: AbortSignal.timeout(ORDER_TIMEOUT_MS),
      });
    } catch (error) {
      throw new AgentPassError("NetworkError", "could not reach the store", { cause: error, details: { store: store.name } });
    }
    let body: unknown;
    try {
      const text = await res.text();
      body = text.length > ORDER_MAX_BYTES ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    const parsed = orderSchema.safeParse(body);
    if (res.status === 404 || !parsed.success) {
      throw new AgentPassError("MerchantRejectedRequest", "the store has no order with that id", { details: { store: store.name, orderId, status: res.status } });
    }
    return parsed.data;
  }

  private fetchOption(): { fetchImpl?: typeof fetch } {
    return this.deps.fetchImpl === undefined ? {} : { fetchImpl: this.deps.fetchImpl };
  }

  private log(message: string, fields?: Record<string, unknown>): void {
    this.deps.log?.(message, fields);
  }
}

export function hit(store: Store, product: UcpProduct): ProductHit {
  const variant = product.variants[0];
  return {
    store: store.name,
    product_id: product.id,
    title: clip(product.title, MAX_TITLE_CHARS),
    description: clip(product.description.plain ?? "", MAX_DESCRIPTION_CHARS),
    untrusted: true,
    price: { amount: variant?.price.amount ?? product.price_range.min.amount, currency: variant?.price.currency ?? product.price_range.min.currency },
    available: variant?.availability?.available !== false,
  };
}
