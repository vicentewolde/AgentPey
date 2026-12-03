#!/usr/bin/env node
/**
 * `pnpm run buyer:shop -- --name <maria> [--mcp http://localhost:3010] <search|quote|pay|order> …` — a simulated
 * person shops through AgentPey's MCP server the way Claude or ChatGPT does it for a real one (T194, `P-27`):
 *
 * - signs in with the same OAuth: registers a client, opens the authorization, asks for the challenge and signs it with
 *   their wallet (SEP-53), exactly what the sign-in page does with a wallet extension, then trades the code for a
 *   token with PKCE;
 * - calls the same tools over Streamable HTTP: `search_products`, `quote`, `pay` (with `confirm: true`, the person's
 *   yes) and `get_order`.
 *
 * Each command signs in again, so `quote` and `pay` are two runs: the person reads the quote and only then pays it,
 * like in a chat. A quote lives in the server's memory, so both runs must hit the same running server. The wallet's
 * secret comes from `.env.local` (`buyer:new` put it there) and is never printed; the token neither.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { AgentPassError, isAgentPassError, signStellarMessage } from "@agentpass/core";
import { Keypair } from "@stellar/stellar-sdk";

import { readEnvFile } from "./lib/env-file.js";
import { SIMULATED_DESTINATION, parseBuyerShopArgs, parseMcpReply, pkcePair, readLoginRequest, type ShopCommand } from "./lib/simulated-buyer.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ENV_PATH = resolve(REPO_ROOT, ".env.local");
/** A loopback redirect: the server allows any, and nothing has to listen there, since approve returns it as JSON. */
const REDIRECT_URI = "http://127.0.0.1:8765/callback";

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: unknown }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text === "" ? null : (JSON.parse(text) as unknown) };
}

function expectOk(step: string, reply: { status: number; json: unknown }): Record<string, unknown> {
  if (reply.status < 200 || reply.status >= 300 || typeof reply.json !== "object" || reply.json === null) {
    throw new AgentPassError("NetworkError", `${step} failed with HTTP ${String(reply.status)}`, { details: { answer: reply.json } });
  }
  return reply.json as Record<string, unknown>;
}

/** The whole sign-in, as Claude and the sign-in page do it together; returns the access token. */
async function signIn(mcpUrl: string, wallet: Keypair): Promise<string> {
  const client = expectOk("register", await postJson(`${mcpUrl}/register`, { redirect_uris: [REDIRECT_URI], client_name: "AgentPey persona simulada" }));
  const clientId = String(client["client_id"]);
  const pkce = pkcePair();
  const authorize = new URL(`${mcpUrl}/authorize`);
  authorize.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT_URI, code_challenge: pkce.challenge, code_challenge_method: "S256", scope: "shop", state: "buyer-shop" }).toString();
  const page = await fetch(authorize, { redirect: "manual" });
  if (page.status >= 300 && page.status < 400) {
    throw new AgentPassError("NetworkError", "the sign-in page redirected instead of answering", { details: { location: page.headers.get("location") } });
  }
  if (!page.ok) throw new AgentPassError("NetworkError", `authorize failed with HTTP ${String(page.status)}`, { details: { answer: await page.text() } });
  const request = readLoginRequest(await page.text());

  const challenge = expectOk("challenge", await postJson(`${mcpUrl}/authorize/challenge`, { request, account: wallet.publicKey() }));
  const signature = signStellarMessage(wallet, String(challenge["message"]));
  const approved = expectOk("approve", await postJson(`${mcpUrl}/authorize/approve`, { request, account: wallet.publicKey(), challenge: challenge["challenge"], signature }));
  const code = new URL(String(approved["redirect"])).searchParams.get("code");
  if (code === null) throw new AgentPassError("NetworkError", "the sign-in did not return a code", {});

  const token = expectOk("token", await postJson(`${mcpUrl}/token`, { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: pkce.verifier }));
  return String(token["access_token"]);
}

/** One tool call over Streamable HTTP; returns its structured result, or throws with the tool's own error. */
async function callTool(mcpUrl: string, token: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${mcpUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const reply = parseMcpReply(res.headers.get("content-type"), await res.text()) as { result?: { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] }; error?: unknown } | null;
  if (!res.ok || reply === null || reply.error !== undefined) throw new AgentPassError("NetworkError", `${name} failed with HTTP ${String(res.status)}`, { details: { answer: reply?.error ?? reply } });
  const result = reply.result ?? {};
  if (result.isError === true) throw new AgentPassError("CommandFailed", `${name} was refused`, { details: { answer: result.structuredContent ?? result.content?.[0]?.text ?? null } });
  return result.structuredContent ?? result.content?.[0]?.text ?? null;
}

function toolCall(command: ShopCommand): { name: string; args: Record<string, unknown> } {
  switch (command.kind) {
    case "search":
      return { name: "search_products", args: { query: command.query, ...(command.store === undefined ? {} : { store: command.store }) } };
    case "quote":
      return { name: "quote", args: { store: command.store, product_id: command.productId, quantity: command.quantity, destination: SIMULATED_DESTINATION } };
    case "pay":
      return { name: "pay", args: { quote_id: command.quoteId, confirm: true } };
    case "order":
      return { name: "get_order", args: { store: command.store, order_id: command.orderId } };
  }
}

async function main(): Promise<void> {
  const args = parseBuyerShopArgs(process.argv.slice(2));
  const secret = (await readEnvFile(ENV_PATH)).get(args.secretKeyName)?.trim() ?? "";
  if (secret === "") {
    throw new AgentPassError("ConfigError", `${args.secretKeyName} is missing from .env.local`, { details: { fix: `pnpm run buyer:new -- --name ${args.name} --yes` } });
  }
  const wallet = Keypair.fromSecret(secret);
  const token = await signIn(args.mcpUrl, wallet);
  process.stderr.write(`signed in as ${wallet.publicKey()} at ${args.mcpUrl}\n`);
  const { name, args: input } = toolCall(args.command);
  process.stdout.write(`${JSON.stringify(await callTool(args.mcpUrl, token, name, input), null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  if (isAgentPassError(error)) {
    process.stderr.write(`\n${error.code}: ${error.message}\n`);
    if (Object.keys(error.details).length > 0) process.stderr.write(`${JSON.stringify(error.details, null, 2)}\n`);
  } else {
    process.stderr.write(`\nUnexpected failure: ${String(error)}\n`);
  }
  process.exitCode = 1;
}
