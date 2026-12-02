import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { parseNamesFile, resolveFederation, stellarToml, type NamesFile } from "./federation.js";

const ana = Keypair.random().publicKey();
const ventas = Keypair.random().publicKey();
const FILE: NamesFile = { domains: { "agentpey.com": { names: { ana, "ana.bis": ana } }, "tumarca.cl": { names: { ventas } } } };
const ask = (query: Record<string, string>) => resolveFederation(FILE, new URLSearchParams(query));

describe("the names file", () => {
  it("the one in the repo reads", () => {
    const text = readFileSync(fileURLToPath(new URL("../names.json", import.meta.url)), "utf8");
    expect(parseNamesFile(text).domains["agentpey.com"]).toBeDefined();
  });

  it("refuses an account that is not a Stellar key, a name with *, and an upper-case domain", () => {
    expect(() => parseNamesFile(JSON.stringify({ domains: { "agentpey.com": { names: { ana: "GABC" } } } }))).toThrow();
    expect(() => parseNamesFile(JSON.stringify({ domains: { "agentpey.com": { names: { "a*b": ana } } } }))).toThrow();
    expect(() => parseNamesFile(JSON.stringify({ domains: { "AgentPey.com": { names: {} } } }))).toThrow();
  });
});

describe("stellar.toml (SEP-1)", () => {
  it("names the federation server and each account once", () => {
    const toml = stellarToml(FILE, "agentpey.com");
    expect(toml).toBeDefined();
    expect(toml).toContain('FEDERATION_SERVER="https://agentpey.com/federation"');
    expect(toml).toContain(`ACCOUNTS=["${ana}"]`);
    expect(toml).toContain('ORG_NAME="AgentPey"');
  });

  it("answers nothing for a domain it has no names for", () => {
    expect(stellarToml(FILE, "localhost")).toBeUndefined();
  });

  it("matches the host without regard to case", () => {
    expect(stellarToml(FILE, "TUMARCA.cl")).toContain(`ACCOUNTS=["${ventas}"]`);
  });
});

describe("federation (SEP-2)", () => {
  it("resolves a name to its account, with no memo", () => {
    expect(ask({ q: "ana*agentpey.com", type: "name" })).toEqual({ status: 200, body: { stellar_address: "ana*agentpey.com", account_id: ana } });
    expect(ask({ q: "Ventas*TuMarca.cl", type: "name" })).toEqual({ status: 200, body: { stellar_address: "ventas*tumarca.cl", account_id: ventas } });
  });

  it("answers 404 not found for any other name", () => {
    expect(ask({ q: "pedro*agentpey.com", type: "name" })).toEqual({ status: 404, body: { detail: "not found" } });
    expect(ask({ q: "ana*otro.com", type: "name" })).toEqual({ status: 404, body: { detail: "not found" } });
  });

  it("resolves an account back to its first name", () => {
    expect(ask({ q: ana, type: "id" })).toEqual({ status: 200, body: { stellar_address: "ana*agentpey.com", account_id: ana } });
    expect(ask({ q: Keypair.random().publicKey(), type: "id" }).status).toBe(404);
  });

  it("refuses malformed queries and says which types it supports", () => {
    expect(ask({ type: "name" }).status).toBe(400);
    expect(ask({ q: "ana", type: "name" }).status).toBe(400);
    expect(ask({ q: "*agentpey.com", type: "name" }).status).toBe(400);
    expect(ask({ q: "ana*", type: "name" }).status).toBe(400);
    expect(ask({ q: "nope", type: "id" }).status).toBe(400);
    expect(ask({ q: "abc", type: "txid" }).status).toBe(501);
  });
});

describe("the names pages", async () => {
  const { namesIndexPage, namesMissingPage, namesProfileName, namesProfilePage, shortAccount } = await import("./names-pages.js");

  it("route /names/<name> to a lower-cased name and nothing else", () => {
    expect(namesProfileName("/names/Ana")).toBe("ana");
    expect(namesProfileName("/names/ana/")).toBe("ana");
    expect(namesProfileName("/names/ana/x")).toBeUndefined();
    expect(namesProfileName("/names/")).toBeUndefined();
  });

  it("show one person's name, account and a QR of the account", async () => {
    const html = await namesProfilePage(FILE, "ana");
    expect(html).toContain("ana*agentpey.com");
    expect(html).toContain(ana);
    expect(html).toContain("<svg");
    expect(html).toContain(`web+stellar:pay?destination=${ana}`);
    expect(html).toContain(shortAccount(ana));
    expect(html).toContain('aria-label="ana*agentpey.com"');
  });

  it("shorten an account the way wallets do", () => {
    expect(shortAccount("GBMKMUYAZEI7HWWU4MOOIUH2TUMW3NJZZBFNVKGWFPHBN3HGA2ILY7GN")).toBe("GBMKMUYA…A2ILY7GN");
  });

  it("answer nothing for a name that is not registered", async () => {
    expect(await namesProfilePage(FILE, "pedro")).toBeUndefined();
  });

  it("the index looks names up through the federation server and lists who is here", () => {
    const html = namesIndexPage(FILE);
    expect(html).toContain("/federation?type=name&q=");
    expect(html).toContain('href="/names/ana"');
    expect(html).not.toContain("ventas");
  });

  it("a missing name gets a page that escapes it", () => {
    expect(namesMissingPage("<x>")).toContain("&lt;x&gt;");
  });
});
