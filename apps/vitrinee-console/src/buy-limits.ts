/**
 * `AGENT_MAX_USDC` is the operator's ceiling for one payment; the browser may ask for less, never more
 * (REVISION-29DIC WEB-13). Amounts are decimal strings with up to 7 places; compared as integers of 1e-7 USDC.
 */
function toStroops(amount: string): bigint {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0").slice(0, 7));
}

/** The smaller of what the request asked for and the operator's ceiling. */
export function capUsdc(requested: string, ceiling: string): string {
  return toStroops(requested) > toStroops(ceiling) ? ceiling : requested;
}
