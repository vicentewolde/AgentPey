/**
 * REVISION-29DIC, SDK side. No network: `Registry.connect` is replaced by a real `Registry` whose contract client
 * (`reader`) is a fake, so `createAgentPass().verify()` and `submitSigned()` run their real code.
 *
 *  - guard: a revoked / unknown / expired credential, or a deactivated issuer, is refused by `verify`.
 *  - COR-15: `submitSigned` forwards the wallet's signed XDR without comparing it to the prepared one.
 */
import { randomBytes } from "node:crypto";

import { hasErrorCode, signCredential, stellarAddressToDid, type AgentPassCredential } from "@agentpass/core";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAgentPass } from "./index.js";
import { Registry, type PendingWrite, type PendingWriteStore } from "./registry.js";

const CONTRACT_ID = StrKey.encodeContract(randomBytes(32));
const CONFIG = {
  contractId: CONTRACT_ID,
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  network: "testnet",
} as const;

const issuer = Keypair.random();
const agent = Keypair.random();
const INSIDE = new Date("2026-10-01T00:00:00Z");

async function aCredential(): Promise<string> {
  const issuerDid = stellarAddressToDid(issuer.publicKey(), "testnet");
  const credential: AgentPassCredential = {
    "@context": ["https://www.w3.org/ns/credentials/v2"],
    type: ["VerifiableCredential", "AgentPassCredential"],
    issuer: issuerDid,
    validFrom: "2026-09-01T00:00:00.000Z",
    validUntil: "2026-12-01T00:00:00.000Z",
    credentialSubject: {
      id: stellarAddressToDid(agent.publicKey(), "testnet"),
      agent: { name: "compras-demo", model: "claude-sonnet-4-6", operator: "pilot" },
      principal: issuerDid,
      scope: { actions: ["intent:create"], venues: [], assets: [], limits: { perTx: "50.00", perDay: "200.00", currency: "USDC" } },
    },
    credentialStatus: { type: "AgentPassRegistry2026", registry: CONTRACT_ID },
  };
  return (await signCredential(credential, issuer)).jws;
}

interface FakeCall {
  readonly result: unknown;
  signAndSend(options?: { signTransaction?: (xdr: string) => Promise<{ signedTxXdr: string }> }): Promise<{ sendTransactionResponse: { hash: string } }>;
  toXdr(): string;
}

interface FakeChain {
  status: "Unknown" | "Active" | "Revoked" | "Expired";
  issuer: { active: boolean; meta_hash: null } | null;
  /** What the "network" actually received from the wallet path. */
  sent: string[];
  readonly reader: Record<string, (...args: never[]) => Promise<FakeCall>>;
}

function fakeChain(): FakeChain {
  const chain: FakeChain = {
    status: "Active",
    issuer: { active: true, meta_hash: null },
    sent: [],
    reader: {},
  };
  const call = (result: unknown, xdr = "PREPARED_XDR"): FakeCall => ({
    result,
    toXdr: () => xdr,
    async signAndSend(options) {
      const signed = await options?.signTransaction?.(xdr);
      chain.sent.push(signed?.signedTxXdr ?? xdr);
      return { sendTransactionResponse: { hash: "tx-hash" } };
    },
  });
  Object.assign(chain.reader, {
    status: async () => call({ tag: chain.status }),
    get_issuer: async () => call(chain.issuer),
    revoke: async () => call(undefined, "PREPARED_REVOKE_XDR"),
    anchor: async () => call(undefined, "PREPARED_ANCHOR_XDR"),
  });
  return chain;
}

function memoryStore(): PendingWriteStore {
  const entries = new Map<string, PendingWrite>();
  return {
    async save(id, write) {
      entries.set(id, write);
    },
    async take(id) {
      const write = entries.get(id);
      entries.delete(id);
      return write;
    },
  };
}

/** A real `Registry` instance (private constructor bypassed) over the fake chain. */
function realRegistryOver(chain: FakeChain): Registry {
  const registry = Object.create(Registry.prototype) as Record<string, unknown>;
  registry["config"] = CONFIG;
  registry["reader"] = chain.reader;
  registry["pendingWrites"] = memoryStore();
  return registry as unknown as Registry;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("REVISION-29DIC guard: AgentPass.verify refuses a credential the registry no longer stands behind", () => {
  async function verifyWith(chain: FakeChain, jws: string) {
    vi.spyOn(Registry, "connect").mockResolvedValue(realRegistryOver(chain));
    const agentpass = await createAgentPass(CONFIG);
    return agentpass.verify(jws, { now: INSIDE });
  }

  it("accepts an Active credential from an active issuer (baseline)", async () => {
    await expect(verifyWith(fakeChain(), await aCredential())).resolves.toMatchObject({ status: "Active" });
  });

  it.each([
    ["Revoked", "CredentialRevoked"],
    ["Unknown", "CredentialUnknown"],
    ["Expired", "CredentialExpired"],
  ] as const)("a credential the registry reports as %s is refused with %s", async (status, code) => {
    const chain = fakeChain();
    chain.status = status;

    await expect(verifyWith(chain, await aCredential())).rejects.toSatisfy((error: unknown) => hasErrorCode(error, code));
  });

  it("revocation takes effect on the very next verification of the same JWS", async () => {
    const chain = fakeChain();
    const jws = await aCredential();

    await expect(verifyWith(chain, jws)).resolves.toBeDefined();
    chain.status = "Revoked";
    await expect(verifyWith(chain, jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "CredentialRevoked"));
  });

  it("an issuer that was never registered, or was deactivated, cuts the credential", async () => {
    const jws = await aCredential();
    const unregistered = fakeChain();
    unregistered.issuer = null;
    const inactive = fakeChain();
    inactive.issuer = { active: false, meta_hash: null };

    await expect(verifyWith(unregistered, jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "IssuerNotRegistered"));
    await expect(verifyWith(inactive, jws)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "IssuerInactive"));
  });

  it("a registry that answers nonsense is a NetworkError, never an implicit Active (fails closed)", async () => {
    const chain = fakeChain();
    (chain as { status: unknown }).status = "Banana";

    await expect(verifyWith(chain, await aCredential())).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "NetworkError"));
  });

  it("a registry that cannot be reached is a NetworkError, never an implicit Active (fails closed)", async () => {
    const chain = fakeChain();
    chain.reader["status"] = async () => {
      throw new Error("rpc down");
    };

    await expect(verifyWith(chain, await aCredential())).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "NetworkError"));
  });

  it("a credential that names a registry other than the one this client trusts is refused before the chain is asked", async () => {
    const chain = fakeChain();
    const statusSpy = vi.fn(chain.reader["status"]);
    chain.reader["status"] = statusSpy as never;
    const foreign = { ...CONFIG, contractId: StrKey.encodeContract(randomBytes(32)) };
    vi.spyOn(Registry, "connect").mockResolvedValue(realRegistryOver(chain));
    const agentpass = await createAgentPass(foreign);

    await expect(agentpass.verify(await aCredential(), { now: INSIDE })).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "RegistryMismatch"));
    expect(statusSpy).not.toHaveBeenCalled();
  });
});

describe("REVISION-29DIC COR-15: submitSigned forwards the signed XDR without comparing it to the prepared one", () => {
  async function prepared() {
    const chain = fakeChain();
    const registry = realRegistryOver(chain);
    const write = await registry.prepareRevoke({ issuerAddress: issuer.publicKey(), credentialHash: "ab".repeat(32) });
    return { chain, registry, write };
  }

  it("the honest path: the XDR the wallet signed for this request is sent", async () => {
    const { chain, registry, write } = await prepared();

    await expect(registry.submitSigned(write.requestId, write.xdr)).resolves.toBe("tx-hash");
    expect(chain.sent).toEqual([write.xdr]);
  });

  it("a requestId is single use (replaying it is refused)", async () => {
    const { registry, write } = await prepared();

    await registry.submitSigned(write.requestId, write.xdr);
    await expect(registry.submitSigned(write.requestId, write.xdr)).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "ConfigError"));
  });

  it("an unknown requestId is refused", async () => {
    const { registry } = await prepared();

    await expect(registry.submitSigned("00000000-0000-0000-0000-000000000000", "XDR")).rejects.toSatisfy((error: unknown) => hasErrorCode(error, "ConfigError"));
  });

  it("CONFIRMED mechanism (characterisation): an unrelated signed XDR is handed to the network for a prepared requestId", async () => {
    const { chain, registry, write } = await prepared();

    await registry.submitSigned(write.requestId, "SOME_OTHER_TRANSACTION_SIGNED_BY_THE_WALLET");

    expect(chain.sent).toEqual(["SOME_OTHER_TRANSACTION_SIGNED_BY_THE_WALLET"]);
  });

  it.fails("a signed XDR that is not the prepared transaction must be rejected before it is sent (REVISION-29DIC COR-15)", async () => {
    const { chain, registry, write } = await prepared();

    await expect(registry.submitSigned(write.requestId, "SOME_OTHER_TRANSACTION_SIGNED_BY_THE_WALLET")).rejects.toBeInstanceOf(Error);
    expect(chain.sent).toEqual([]);
  });
});
