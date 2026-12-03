/**
 * The pure parts of `buyer:new` and `buyer:shop` (T192, T194, `P-27`): the arguments, where a simulated person's key
 * lives in `.env.local`, and the few pieces of the MCP sign-in a script needs to do what Claude does in a browser.
 * Kept apart from the scripts so each rule has a test and no test touches the network.
 */
import { createHash, randomBytes } from "node:crypto";

import { AgentPassError, decimalAmountSchema } from "@agentpass/core";

import { DEFAULT_PER_DAY_USDC, DEFAULT_PER_TX_USDC, MAX_PER_DAY_USDC } from "./buyer-onboard-args.js";

/** What `buyer:new` puts in the rail when nothing is said: enough for any Tapline product (up to 13.7 USDC). */
export const DEFAULT_FUND_USDC = "15";
/** One simulated person never gets more from the reserve in one run; `rail:topup` caps each command at 100. */
export const MAX_FUND_USDC = 50;
export const DEFAULT_MCP_URL = "http://localhost:3010";

/**
 * Where the simulated person ships to. A test address, plainly labelled, so the store's order says what it is; never a
 * real person's data. Shopify needs a full one to open a checkout.
 */
export const SIMULATED_DESTINATION = {
  first_name: "Persona",
  last_name: "Simulada AgentPey",
  street_address: "Av. Providencia 1234",
  address_locality: "Providencia",
  address_region: "Metropolitana",
  address_country: "CL",
} as const;

const NAME = /^[a-z][a-z0-9-]{1,23}$/;

function invalid(message: string, details: Record<string, unknown>, usage: string): AgentPassError {
  return new AgentPassError("InvalidArguments", message, { details: { ...details, usage } });
}

/** `maria` → `BUYER_MARIA_SECRET_KEY`. Only lower-case letters, digits and dashes, so the key is always a valid name. */
export function buyerSecretKeyName(name: string): string {
  if (!NAME.test(name)) {
    throw new AgentPassError("InvalidArguments", "the name takes 2 to 24 lower-case letters, digits or dashes, starting with a letter", { details: { name } });
  }
  return `BUYER_${name.toUpperCase().replaceAll("-", "_")}_SECRET_KEY`;
}

/** Splits `--flag value` pairs and bare switches; refuses `--flag=value` and anything unknown. */
function splitArgs(input: readonly string[], valueFlags: ReadonlySet<string>, switches: ReadonlySet<string>, usage: string) {
  const argv = input.filter((arg) => arg !== "--");
  const values = new Map<string, string>();
  const on = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--") && arg.includes("=")) throw invalid("write each option and its value with a space, not =", { arg }, usage);
    if (switches.has(arg)) {
      on.add(arg);
    } else if (valueFlags.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw invalid(`${arg} needs a value`, { arg }, usage);
      if (values.has(arg)) throw invalid(`${arg} was given twice`, { arg }, usage);
      values.set(arg, value.trim());
      i++;
    } else if (arg.startsWith("--")) {
      throw invalid(`unknown option ${arg}`, { arg }, usage);
    } else {
      positional.push(arg);
    }
  }
  return { values, on, positional };
}

function positiveAmount(flag: string, value: string, usage: string): string {
  if (!decimalAmountSchema.safeParse(value).success || Number(value) <= 0) {
    throw invalid(`${flag} must be a positive USDC amount with at most seven decimals`, { [flag]: value }, usage);
  }
  return value;
}

export interface BuyerNewArgs {
  readonly name: string;
  readonly secretKeyName: string;
  readonly perTx: string;
  readonly perDay: string;
  /** USDC moved from AgentPey's testnet reserve into the rail; "0" skips it. */
  readonly fund: string;
  /** Their agent index, passed on to `buyer:onboard`; undefined means the next free one. */
  readonly index: string | undefined;
  readonly confirmed: boolean;
}

const NEW_USAGE = "usage: pnpm run buyer:new -- --name <maria> [--per-tx 20] [--per-day 50] [--fund 15] [--index <n>] [--yes]";

export function parseBuyerNewArgs(input: readonly string[]): BuyerNewArgs {
  const { values, on, positional } = splitArgs(input, new Set(["--name", "--per-tx", "--per-day", "--fund", "--index"]), new Set(["--yes"]), NEW_USAGE);
  if (positional.length > 0) throw invalid("unexpected argument", { arg: positional[0] }, NEW_USAGE);
  const name = values.get("--name") ?? "";
  if (name === "") throw invalid("--name is required: a short label for the simulated person, e.g. maria", {}, NEW_USAGE);
  const perTx = positiveAmount("--per-tx", values.get("--per-tx") ?? DEFAULT_PER_TX_USDC, NEW_USAGE);
  const perDay = positiveAmount("--per-day", values.get("--per-day") ?? DEFAULT_PER_DAY_USDC, NEW_USAGE);
  if (Number(perTx) > Number(perDay)) throw invalid("--per-tx cannot be above --per-day", { perTx, perDay }, NEW_USAGE);
  if (Number(perDay) > Number(MAX_PER_DAY_USDC)) throw invalid(`--per-day is at most ${MAX_PER_DAY_USDC} USDC`, { perDay }, NEW_USAGE);
  const fund = values.get("--fund") ?? DEFAULT_FUND_USDC;
  if (fund !== "0") {
    positiveAmount("--fund", fund, NEW_USAGE);
    if (Number(fund) > MAX_FUND_USDC) throw invalid(`--fund is at most ${String(MAX_FUND_USDC)} USDC`, { fund }, NEW_USAGE);
  }
  // An attempt that stopped after creating the agent's account leaves that index used: a new run picks another one.
  const index = values.get("--index");
  if (index !== undefined && !/^[1-9][0-9]{0,8}$/.test(index)) throw invalid("--index must be a whole number from 1", { index }, NEW_USAGE);
  return { name, secretKeyName: buyerSecretKeyName(name), perTx, perDay, fund, index, confirmed: on.has("--yes") };
}

export type ShopCommand =
  | { readonly kind: "search"; readonly query: string; readonly store: string | undefined }
  | { readonly kind: "quote"; readonly store: string; readonly productId: string; readonly quantity: number }
  | { readonly kind: "pay"; readonly quoteId: string }
  | { readonly kind: "order"; readonly store: string; readonly orderId: string };

export interface BuyerShopArgs {
  readonly name: string;
  readonly secretKeyName: string;
  readonly mcpUrl: string;
  readonly command: ShopCommand;
}

const SHOP_USAGE = [
  "usage: pnpm run buyer:shop -- --name <maria> [--mcp http://localhost:3010] <command>",
  "  search <text> [--store tapline]",
  "  quote --store tapline --product <id> [--quantity 1]",
  "  pay <quote_id>",
  "  order --store tapline <order_id>",
].join("\n");

export function parseBuyerShopArgs(input: readonly string[]): BuyerShopArgs {
  const { values, positional } = splitArgs(input, new Set(["--name", "--mcp", "--store", "--product", "--quantity"]), new Set(), SHOP_USAGE);
  const name = values.get("--name") ?? "";
  if (name === "") throw invalid("--name is required: the simulated person buyer:new created", {}, SHOP_USAGE);
  const mcpUrl = (values.get("--mcp") ?? DEFAULT_MCP_URL).replace(/\/+$/, "");
  if (!URL.canParse(mcpUrl) || !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(mcpUrl)) {
    throw invalid("--mcp must be https, or http on localhost", { mcp: mcpUrl }, SHOP_USAGE);
  }
  const [verb, ...rest] = positional;
  const store = values.get("--store");
  let command: ShopCommand;
  switch (verb) {
    case "search": {
      const query = rest.join(" ").trim();
      if (query === "") throw invalid("search needs some text", {}, SHOP_USAGE);
      command = { kind: "search", query, store };
      break;
    }
    case "quote": {
      const productId = values.get("--product") ?? "";
      if (store === undefined || productId === "") throw invalid("quote needs --store and --product", {}, SHOP_USAGE);
      const quantity = Number(values.get("--quantity") ?? "1");
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw invalid("--quantity is a whole number from 1 to 10", { quantity }, SHOP_USAGE);
      command = { kind: "quote", store, productId, quantity };
      break;
    }
    case "pay": {
      if (rest.length !== 1) throw invalid("pay takes exactly one quote id", {}, SHOP_USAGE);
      command = { kind: "pay", quoteId: rest[0]! };
      break;
    }
    case "order": {
      if (store === undefined || rest.length !== 1) throw invalid("order needs --store and one order id", {}, SHOP_USAGE);
      command = { kind: "order", store, orderId: rest[0]! };
      break;
    }
    default:
      throw invalid("give a command: search, quote, pay or order", { command: verb ?? null }, SHOP_USAGE);
  }
  return { name, secretKeyName: buyerSecretKeyName(name), mcpUrl, command };
}

/** A PKCE pair (RFC 7636, S256), as any MCP client makes one. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** The signed authorization request the sign-in page carries in `const DATA = {...};`. */
export function readLoginRequest(html: string): string {
  const match = /const DATA = (\{.*?\});\s*$/m.exec(html);
  if (match?.[1] !== undefined) {
    const data: unknown = JSON.parse(match[1]);
    if (typeof data === "object" && data !== null && typeof (data as { request?: unknown }).request === "string") return (data as { request: string }).request;
  }
  throw new AgentPassError("NetworkError", "the sign-in page did not carry an authorization request", {});
}

/** One JSON-RPC answer from Streamable HTTP, whether it came as JSON or as a server-sent event. */
export function parseMcpReply(contentType: string | null, text: string): unknown {
  if (contentType?.includes("text/event-stream") === true) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("");
    return data === "" ? null : JSON.parse(data);
  }
  return JSON.parse(text);
}
