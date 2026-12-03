#!/usr/bin/env node
/**
 * `pnpm run buyer:new -- --name <maria> [--per-tx 20] [--per-day 50] [--fund 15] [--index <n>] [--yes]` — signs up one simulated
 * person end to end, the way a real one would be signed up (T192, `P-27`):
 *
 * 1. a new Stellar wallet for them, whose secret goes to `.env.local` as `BUYER_<NAME>_SECRET_KEY` and is never
 *    printed. It needs no account and no XLM: it only signs in and, if ever, withdraws;
 * 2. their spending account: `buyer:onboard` derives their agent key, creates its account and deploys their
 *    `policy_rail` with these limits (AgentPey pays every fee, so the person never holds XLM);
 * 3. their agent's credential and Mandate: `mcp:setup --agent-index`;
 * 4. testnet USDC from AgentPey's reserve into their rail: `rail:topup` (skipped with `--fund 0`).
 *
 * Without `--yes` it only says what it would do and creates nothing. With it, it deploys and moves testnet USDC,
 * which needs the user's OK (CLAUDE.local.md). Run again with the same name, it picks up where it stopped: the wallet,
 * the rail and the documents are not made twice. Funding runs on every `--yes` run; pass `--fund 0` to skip it.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { AgentPassError, isAgentPassError } from "@agentpass/core";
import { Keypair } from "@stellar/stellar-sdk";

import { WALLETS_FILE, parseWalletsFile, type WalletsFile } from "../apps/mcp/src/wallets.js";
import { readEnvFile, upsertEnvValue, writeEnvFile } from "./lib/env-file.js";
import { parseBuyerNewArgs } from "./lib/simulated-buyer.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ENV_PATH = resolve(REPO_ROOT, ".env.local");
const WALLETS_PATH = resolve(REPO_ROOT, "apps/mcp", WALLETS_FILE);

const out = (line = ""): void => void process.stdout.write(`${line}\n`);
const row = (label: string, value: string): void => out(`  ${label.padEnd(12)} ${value}`);

async function readWallets(): Promise<WalletsFile | null> {
  try {
    return parseWalletsFile(await readFile(WALLETS_PATH, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Runs one of the repo's own commands with the terminal attached, and fails if it fails. */
function runStep(script: string, args: readonly string[]): Promise<void> {
  out(`\n── pnpm run ${script} ${args.join(" ")}`);
  return new Promise((done, fail) => {
    const child = spawn("pnpm", ["run", "--silent", script, "--", ...args], { cwd: REPO_ROOT, stdio: "inherit" });
    child.on("error", fail);
    child.on("exit", (code) =>
      code === 0 ? done() : fail(new AgentPassError("CommandFailed", `pnpm run ${script} failed`, { details: { script, exitCode: code } })),
    );
  });
}

async function main(): Promise<void> {
  const args = parseBuyerNewArgs(process.argv.slice(2));
  out("\nAgentPey buyer:new · one simulated person, signed up end to end · Stellar testnet\n");

  const env = await readEnvFile(ENV_PATH);
  const existing = env.get(args.secretKeyName)?.trim() ?? "";
  const wallet = existing === "" ? null : Keypair.fromSecret(existing);
  const listed = wallet === null ? undefined : (await readWallets())?.wallets.find((entry) => entry.wallet === wallet.publicKey());

  row("name", args.name);
  row("wallet", wallet === null ? `new, saved as ${args.secretKeyName} in .env.local (not shown)` : `${wallet.publicKey()} (already in .env.local)`);
  row("account", listed === undefined ? `new rail, ${args.perTx} USDC per payment · ${args.perDay} per day` : `${listed.rail} (index ${String(listed.agentIndex)}, already deployed)`);
  row("documents", listed?.credential !== undefined ? "already issued" : "credential and Mandate, issued and anchored");
  row("funding", args.fund === "0" ? "skipped" : `${args.fund} USDC from AgentPey's testnet reserve`);
  row("fees", "paid by AgentPey: the person holds no XLM");

  if (!args.confirmed) {
    out("\n  dry run      nothing created, deployed or sent. Add --yes to do it on testnet.\n");
    return;
  }

  let person = wallet;
  if (person === null) {
    person = Keypair.random();
    await writeEnvFile(ENV_PATH, upsertEnvValue(await readFile(ENV_PATH, "utf8"), args.secretKeyName, person.secret()));
    out(`\n  wallet       ${person.publicKey()} created; its secret is in .env.local as ${args.secretKeyName}`);
  }

  if (listed === undefined) await runStep("buyer:onboard", ["--principal", person.publicKey(), "--per-tx", args.perTx, "--per-day", args.perDay, ...(args.index === undefined ? [] : ["--index", args.index]), "--yes"]);
  const entry = (await readWallets())?.wallets.find((one) => one.wallet === person.publicKey());
  if (entry === undefined) throw new AgentPassError("ConfigError", "the person is not on the wallet list after buyer:onboard", { details: { wallet: person.publicKey() } });

  if (entry.credential === undefined) await runStep("mcp:setup", ["--principal", person.publicKey(), "--agent-index", String(entry.agentIndex)]);
  if (args.fund !== "0") await runStep("rail:topup", [entry.rail, args.fund, "--yes"]);

  out("\n  ready        the person can sign in and buy:");
  out(`               pnpm run buyer:shop -- --name ${args.name} search <text> --store tapline`);
  out("               (a local MCP server reads the list at start: restart it to serve this person)\n");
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
