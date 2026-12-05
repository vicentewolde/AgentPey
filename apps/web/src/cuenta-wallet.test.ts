import { Keypair, Networks, Operation, Asset, TransactionBuilder, Account, Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { USDC_TESTNET, routeCuentaWallet, type AccountView, type Ledger } from "./cuenta-wallet.js";

const me = Keypair.random();
const friend = Keypair.random();
const usdc = { activo: "USDC", emisor: USDC_TESTNET.getIssuer() ?? null, monto: "5.0000000" };

function setup(accounts: Record<string, AccountView>) {
  const submitted: string[] = [];
  const ledger: Ledger = {
    account: async (a) => accounts[a] ?? null,
    payments: async () => [{ fecha: "2026-12-05T00:00:00Z", tipo: "recibido", monto: "5", activo: "XLM", contraparte: friend.publicKey(), tx: "ab" }],
    resolveName: async (n) => (n === "amigo*agentpey.com" ? friend.publicKey() : null),
    submit: async (xdr) => { submitted.push(xdr); return "f".repeat(64); },
  };
  const call = (method: string, pathname: string, body: unknown = {}, auth = "Bearer ok") =>
    routeCuentaWallet({ method, pathname, authorization: auth, body: async () => body }, { addressFor: async (h) => (h === "Bearer ok" ? me.publicKey() : undefined), ledger });
  return { call, submitted };
}
const funded = (extra: AccountView["balances"] = []): AccountView => ({ sequence: "100", balances: [{ activo: "XLM", emisor: null, monto: "50.0000000" }, ...extra] });

describe("Cuenta global wallet (T212, T213)", () => {
  it("needs the session", async () => {
    const { call } = setup({});
    expect(await call("GET", "/api/cuenta/wallet", {}, "Bearer nope")).toMatchObject({ status: 401 });
    expect(await call("GET", "/api/otra")).toBeUndefined();
  });

  it("shows balances and payments, or that the account does not exist yet", async () => {
    expect(await setup({}).call("GET", "/api/cuenta/wallet")).toMatchObject({ status: 200, body: { existe: false } });
    const r = await setup({ [me.publicKey()]: funded([usdc]) }).call("GET", "/api/cuenta/wallet");
    expect(r).toMatchObject({ status: 200, body: { existe: true, saldos: [{ activo: "XLM" }, { activo: "USDC" }], movimientos: [{ tipo: "recibido" }] } });
  });

  it("prepares an unsigned payment from the session's wallet, to a name", async () => {
    const { call } = setup({ [me.publicKey()]: funded(), [friend.publicKey()]: funded() });
    const r = await call("POST", "/api/cuenta/pago/preparar", { destino: "amigo*agentpey.com", monto: "2.5", activo: "XLM", memo: "almuerzo" });
    expect(r).toMatchObject({ status: 200, body: { resumen: { destino: friend.publicKey(), nombre: "amigo*agentpey.com", monto: "2.5", creaCuenta: false } } });
    const tx = TransactionBuilder.fromXDR(r!.body.xdr as string, Networks.TESTNET) as Transaction;
    expect(tx.source).toBe(me.publicKey());
    expect(tx.signatures).toHaveLength(0);
    expect(tx.sequence).toBe("101");
    expect(tx.operations[0]).toMatchObject({ type: "payment", destination: friend.publicKey(), amount: "2.5000000" });
  });

  it("creates the destination with XLM when it does not exist, and refuses USDC to it or without a trustline", async () => {
    const { call } = setup({ [me.publicKey()]: funded([usdc]) });
    const r = await call("POST", "/api/cuenta/pago/preparar", { destino: friend.publicKey(), monto: "2", activo: "XLM" });
    expect(r).toMatchObject({ status: 200, body: { resumen: { creaCuenta: true } } });
    expect(await call("POST", "/api/cuenta/pago/preparar", { destino: friend.publicKey(), monto: "1", activo: "USDC" })).toMatchObject({ status: 400 });
    const s2 = setup({ [me.publicKey()]: funded([usdc]), [friend.publicKey()]: funded() });
    expect(await s2.call("POST", "/api/cuenta/pago/preparar", { destino: friend.publicKey(), monto: "1", activo: "USDC" })).toMatchObject({ status: 400, body: { message: expect.stringContaining("línea de confianza") } });
  });

  it("refuses more than the balance, unknown names, bad amounts and paying oneself", async () => {
    const { call } = setup({ [me.publicKey()]: funded(), [friend.publicKey()]: funded() });
    expect(await call("POST", "/api/cuenta/pago/preparar", { destino: friend.publicKey(), monto: "51", activo: "XLM" })).toMatchObject({ status: 400, body: { code: "InsufficientFunds" } });
    expect(await call("POST", "/api/cuenta/pago/preparar", { destino: "nadie*agentpey.com", monto: "1", activo: "XLM" })).toMatchObject({ status: 400, body: { code: "NotFound" } });
    expect(await call("POST", "/api/cuenta/pago/preparar", { destino: friend.publicKey(), monto: "1.12345678", activo: "XLM" })).toMatchObject({ status: 400 });
    expect(await call("POST", "/api/cuenta/pago/preparar", { destino: me.publicKey(), monto: "1", activo: "XLM" })).toMatchObject({ status: 400 });
  });

  it("relays only a signed payment from the session's own wallet", async () => {
    const { call, submitted } = setup({ [me.publicKey()]: funded(), [friend.publicKey()]: funded() });
    const prepared = await call("POST", "/api/cuenta/pago/preparar", { destino: friend.publicKey(), monto: "1", activo: "XLM" });
    const unsigned = prepared!.body.xdr as string;
    expect(await call("POST", "/api/cuenta/pago/enviar", { xdr: unsigned })).toMatchObject({ status: 400 });
    const tx = TransactionBuilder.fromXDR(unsigned, Networks.TESTNET) as Transaction;
    tx.sign(me);
    expect(await call("POST", "/api/cuenta/pago/enviar", { xdr: tx.toXDR() })).toMatchObject({ status: 200, body: { hash: "f".repeat(64) } });
    expect(submitted).toHaveLength(1);

    const theirs = new TransactionBuilder(new Account(friend.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: me.publicKey(), asset: Asset.native(), amount: "1" })).setTimeout(300).build();
    theirs.sign(friend);
    expect(await call("POST", "/api/cuenta/pago/enviar", { xdr: theirs.toXDR() })).toMatchObject({ status: 403 });

    const other = new TransactionBuilder(new Account(me.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.setOptions({ homeDomain: "x.com" })).setTimeout(300).build();
    other.sign(me);
    expect(await call("POST", "/api/cuenta/pago/enviar", { xdr: other.toXDR() })).toMatchObject({ status: 400 });
    expect(submitted).toHaveLength(1);
  });
});
