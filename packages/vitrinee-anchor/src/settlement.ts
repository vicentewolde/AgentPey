/**
 * Check 3: the settlement transaction the receipt cites exists on Stellar,
 * succeeded, and moved exactly the receipt's USDC from the payer to the
 * merchant, or, when the receipt declares an escrow (T159), to that escrow
 * contract. Read from Horizon, which exposes per-transaction effects.
 */
import { USDC_TESTNET, parseDecimal, type ReceiptClaims } from "@vitrinee/core";

export interface SettlementCheck {
  ok: boolean;
  reason?: string;
  ledger?: number;
  closedAt?: string;
}

interface HorizonEffect {
  type: string;
  account?: string;
  /** Set on `contract_debited`/`contract_credited`: the smart account the USDC left or reached. */
  contract?: string;
  amount?: string;
  asset_code?: string;
  asset_issuer?: string;
}

const usdc = (e: HorizonEffect): boolean => e.asset_code === USDC_TESTNET.code && e.asset_issuer === USDC_TESTNET.issuer;

type SettlementClaims = Pick<ReceiptClaims, "settlementTxHash" | "payerAccount" | "merchantAccount" | "amountUSDCAtomic" | "escrow">;
type SettlementOptions = { horizonUrl: string; fetchImpl?: typeof fetch; attempts?: number; timeoutMs?: number };

/** How long one Horizon read may take: a slow node must not hold a verification open (REVISION-29DIC VIT-07). */
const HORIZON_TIMEOUT_MS = 5_000;
const EFFECTS_PAGE = 200;
/** A transaction with more effects than this many pages is not a payment this verifier understands. */
const EFFECTS_MAX_PAGES = 5;

/**
 * Never throws: a Horizon that hangs, answers something that is not JSON, or an amount that does not parse is a
 * failed check with a reason, not a 500 for whoever asked (REVISION-29DIC VIT-07).
 */
export async function checkSettlement(claims: SettlementClaims, options: SettlementOptions): Promise<SettlementCheck> {
  try {
    return await readSettlement(claims, options);
  } catch (error) {
    return { ok: false, reason: `could not read the settlement from Horizon: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}` };
  }
}

async function readSettlement(claims: SettlementClaims, options: SettlementOptions): Promise<SettlementCheck> {
  const rawFetch = options.fetchImpl ?? fetch;
  const fetchImpl = (url: string): Promise<Response> => rawFetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? HORIZON_TIMEOUT_MS) });
  const base = options.horizonUrl.replace(/\/+$/, "");
  const attempts = options.attempts ?? 1;

  let tx: { successful: boolean; ledger: number; created_at: string } | undefined;
  for (let attempt = 0; attempt < attempts && tx === undefined; attempt += 1) {
    const res = await fetchImpl(`${base}/transactions/${claims.settlementTxHash}`);
    if (res.status === 200) tx = (await res.json()) as typeof tx;
    else if (res.status !== 404) return { ok: false, reason: `Horizon answered ${res.status}` };
    else if (attempt + 1 < attempts) await new Promise((r) => setTimeout(r, 1_000));
  }
  if (tx === undefined) return { ok: false, reason: "settlement transaction not found on Stellar testnet" };
  if (!tx.successful) return { ok: false, reason: "settlement transaction failed on chain", ledger: tx.ledger };

  const effects: HorizonEffect[] = [];
  let next: string | undefined = `${base}/transactions/${claims.settlementTxHash}/effects?limit=${EFFECTS_PAGE}`;
  for (let page = 0; next !== undefined && page < EFFECTS_MAX_PAGES; page += 1) {
    const res = await fetchImpl(next);
    if (res.status !== 200) return { ok: false, reason: `Horizon effects answered ${res.status}` };
    const body = (await res.json()) as { _embedded: { records: HorizonEffect[] }; _links?: { next?: { href?: string } } };
    effects.push(...body._embedded.records);
    // A full page may be followed by another; a short one is the end.
    next = body._embedded.records.length >= EFFECTS_PAGE ? body._links?.next?.href : undefined;
  }

  const expected = BigInt(claims.amountUSDCAtomic);
  const amountMatches = (e: HorizonEffect): boolean => usdc(e) && e.amount !== undefined && parseDecimal(e.amount, 7) === expected;
  const moved = (type: string, account: string): boolean =>
    effects.some((e) => e.type === type && e.account === account && amountMatches(e));
  // A smart account payer (C..., e.g. AgentPey's policy_rail) is debited as
  // `contract_debited`, and that effect's `account` is the transaction's
  // source, the facilitator's channel. Matching on `account` there would
  // credit the payment to whoever submitted it (VT-22).
  const payerDebited = claims.payerAccount.startsWith("C")
    ? effects.some((e) => e.type === "contract_debited" && e.contract === claims.payerAccount && amountMatches(e))
    : moved("account_debited", claims.payerAccount);

  if (!payerDebited) {
    return { ok: false, reason: "the payer was not debited the receipt's USDC amount in that transaction", ledger: tx.ledger };
  }
  if (claims.escrow !== undefined) {
    // A contract is credited as `contract_credited`, the contract in `contract` and the transaction's source in
    // `account` (X-14): matching on `account` would credit the payment to whoever submitted it.
    const escrow = claims.escrow.contract;
    if (!effects.some((e) => e.type === "contract_credited" && e.contract === escrow && amountMatches(e))) {
      return { ok: false, reason: "the store's escrow was not credited the receipt's USDC amount in that transaction", ledger: tx.ledger };
    }
  } else if (!moved("account_credited", claims.merchantAccount)) {
    return { ok: false, reason: "the merchant was not credited the receipt's USDC amount in that transaction", ledger: tx.ledger };
  }
  return { ok: true, ledger: tx.ledger, closedAt: tx.created_at };
}
