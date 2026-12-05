/**
 * T212 — the wallet in Cuenta global: what the signed-in wallet holds and its latest payments, read from Stellar
 * testnet, and a payment the server *prepares* and the person's own wallet *signs* (T213). AgentPey never holds a key:
 * the server builds an unsigned transaction whose source is the session's wallet, and only relays the envelope the
 * wallet signed, after checking it is that same transaction kind, from that same account, on testnet.
 *
 * Every route needs the Cuenta global session (`cuenta-sync.ts`): the wallet is the one that proved itself there.
 */
import { AgentPassError } from "@agentpass/core";
import { Asset, BASE_FEE, Federation, Horizon, Memo, Networks, Operation, StrKey, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { z } from "zod";

export const CUENTA_WALLET_PATHS = ["/api/cuenta/wallet", "/api/cuenta/pago/preparar", "/api/cuenta/pago/enviar"] as const;
export const USDC_TESTNET = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const PASSPHRASE = Networks.TESTNET;

export interface Balance {
  readonly activo: string;
  readonly emisor: string | null;
  readonly monto: string;
}
export interface Movement {
  readonly fecha: string;
  readonly tipo: "recibido" | "enviado";
  readonly monto: string;
  readonly activo: string;
  readonly contraparte: string;
  readonly tx: string;
}
export interface AccountView {
  readonly sequence: string;
  readonly balances: readonly Balance[];
}

/** What the routes need of Stellar; Horizon in production, a fake in tests. */
export interface Ledger {
  account(address: string): Promise<AccountView | null>;
  payments(address: string): Promise<readonly Movement[]>;
  /** `name*domain` → G address, or `null` when the name does not resolve. */
  resolveName(name: string): Promise<string | null>;
  submit(signedXdr: string): Promise<string>;
}

export interface CuentaWalletDeps {
  readonly addressFor: (authorization: string | undefined) => Promise<string | undefined>;
  readonly ledger: Ledger;
}

export interface CuentaWalletRequest {
  readonly method: string;
  readonly pathname: string;
  readonly authorization: string | undefined;
  readonly body: () => Promise<unknown>;
}
export type CuentaWalletResponse = { readonly status: number; readonly body: Record<string, unknown> };

const prepareSchema = z.object({
  destino: z.string().trim().min(3).max(120),
  monto: z.string().trim().regex(/^\d{1,12}(\.\d{1,7})?$/),
  activo: z.enum(["XLM", "USDC"]),
  memo: z.string().max(28).optional(),
});
const submitSchema = z.object({ xdr: z.string().min(20).max(10_000) });

const refuse = (status: number, code: string, message: string): CuentaWalletResponse => ({ status, body: { ok: false, code, message } });

function holds(view: AccountView, activo: "XLM" | "USDC"): Balance | undefined {
  return view.balances.find((b) => (activo === "XLM" ? b.activo === "XLM" : b.activo === "USDC" && b.emisor === USDC_TESTNET.getIssuer()));
}

/** Answers the wallet routes, or `undefined` for any other path. */
export async function routeCuentaWallet(request: CuentaWalletRequest, deps: CuentaWalletDeps): Promise<CuentaWalletResponse | undefined> {
  if (!(CUENTA_WALLET_PATHS as readonly string[]).includes(request.pathname)) return undefined;
  const address = await deps.addressFor(request.authorization);
  if (address === undefined) return refuse(401, "Unauthorized", "la sesión venció o se cerró; conecta la wallet otra vez");

  if (request.pathname === "/api/cuenta/wallet" && request.method === "GET") {
    const view = await deps.ledger.account(address);
    if (view === null) return { status: 200, body: { ok: true, address, existe: false, saldos: [], movimientos: [] } };
    const movimientos = await deps.ledger.payments(address);
    return { status: 200, body: { ok: true, address, existe: true, red: "testnet", saldos: view.balances, movimientos } };
  }

  if (request.pathname === "/api/cuenta/pago/preparar" && request.method === "POST") {
    const parsed = prepareSchema.safeParse(await request.body());
    if (!parsed.success) return refuse(400, "InvalidArguments", "revisa el destino, el monto (hasta 7 decimales) y el activo");
    const { destino, monto, activo, memo } = parsed.data;
    if (Number(monto) <= 0) return refuse(400, "InvalidArguments", "el monto tiene que ser mayor que cero");

    let to = destino;
    if (destino.includes("*")) {
      const found = await deps.ledger.resolveName(destino);
      if (found === null) return refuse(400, "NotFound", `el nombre ${destino} no existe`);
      to = found;
    }
    if (!StrKey.isValidEd25519PublicKey(to)) return refuse(400, "InvalidArguments", "el destino no es una dirección de Stellar (G…) ni un nombre como vicente*agentpey.com");
    if (to === address) return refuse(400, "InvalidArguments", "el destino es tu misma wallet");

    const from = await deps.ledger.account(address);
    if (from === null) return refuse(400, "NotFound", "tu wallet todavía no existe en testnet: necesita recibir XLM primero");
    const own = holds(from, activo);
    if (own === undefined) return refuse(400, "InvalidArguments", `tu wallet no tiene ${activo}`);
    if (Number(own.monto) < Number(monto)) return refuse(400, "InsufficientFunds", `tienes ${own.monto} ${activo}, menos de lo que quieres enviar`);

    const dest = await deps.ledger.account(to);
    let operation;
    if (dest === null) {
      if (activo !== "XLM" || Number(monto) < 1) return refuse(400, "NotFound", "esa cuenta no existe todavía en testnet; para crearla hay que enviarle al menos 1 XLM");
      operation = Operation.createAccount({ destination: to, startingBalance: monto });
    } else {
      if (activo === "USDC" && holds(dest, "USDC") === undefined) return refuse(400, "InvalidArguments", "esa cuenta no acepta USDC (no tiene la línea de confianza)");
      operation = Operation.payment({ destination: to, asset: activo === "XLM" ? Asset.native() : USDC_TESTNET, amount: monto });
    }
    const builder = new TransactionBuilder(
      { accountId: () => address, sequenceNumber: () => from.sequence, incrementSequenceNumber: () => undefined },
      { fee: BASE_FEE, networkPassphrase: PASSPHRASE },
    )
      .addOperation(operation)
      .setTimeout(300);
    if (memo !== undefined && memo.trim() !== "") builder.addMemo(Memo.text(memo.trim()));
    const tx = builder.build();
    return {
      status: 200,
      body: {
        ok: true,
        xdr: tx.toXDR(),
        resumen: { desde: address, destino: to, nombre: destino.includes("*") ? destino : null, monto, activo, comision: "0.00001 XLM", red: "testnet", creaCuenta: dest === null, memo: memo?.trim() || null },
      },
    };
  }

  if (request.pathname === "/api/cuenta/pago/enviar" && request.method === "POST") {
    const parsed = submitSchema.safeParse(await request.body());
    if (!parsed.success) return refuse(400, "InvalidArguments", "falta la transacción firmada");
    let tx: Transaction;
    try {
      const read = TransactionBuilder.fromXDR(parsed.data.xdr, PASSPHRASE);
      if (!(read instanceof Transaction)) return refuse(400, "InvalidArguments", "esa no es una transacción simple");
      tx = read;
    } catch {
      return refuse(400, "InvalidArguments", "esa no es una transacción de Stellar testnet");
    }
    // Only what /preparar builds, from this session's own wallet: one payment or account creation.
    if (tx.source !== address) return refuse(403, "Forbidden", "esa transacción no sale de tu wallet");
    if (tx.operations.length !== 1 || !["payment", "createAccount"].includes(tx.operations[0]!.type) || (tx.operations[0]!.source !== undefined && tx.operations[0]!.source !== address)) {
      return refuse(400, "InvalidArguments", "solo se envían pagos preparados aquí");
    }
    if (tx.signatures.length === 0) return refuse(400, "InvalidArguments", "la transacción no está firmada");
    try {
      const hash = await deps.ledger.submit(parsed.data.xdr);
      return { status: 200, body: { ok: true, hash, ver: `https://stellar.expert/explorer/testnet/tx/${hash}` } };
    } catch (error) {
      return refuse(400, "Rejected", error instanceof AgentPassError ? error.message : "la red rechazó el pago");
    }
  }
  return refuse(405, "MethodNotAllowed", `${request.method} no se usa en ${request.pathname}`);
}

/** Horizon on testnet. */
export function createHorizonLedger(horizonUrl = "https://horizon-testnet.stellar.org"): Ledger {
  const server = new Horizon.Server(horizonUrl);
  const notFound = (error: unknown) => (error as { response?: { status?: number } })?.response?.status === 404;
  return {
    async account(address) {
      try {
        const a = await server.loadAccount(address);
        return {
          sequence: a.sequence,
          balances: a.balances.map((b) =>
            b.asset_type === "native"
              ? { activo: "XLM", emisor: null, monto: b.balance }
              : "asset_code" in b
                ? { activo: b.asset_code, emisor: b.asset_issuer, monto: b.balance }
                : { activo: "pool", emisor: null, monto: b.balance },
          ),
        };
      } catch (error) {
        if (notFound(error)) return null;
        throw new AgentPassError("ConfigError", "could not read the account from Horizon", { cause: error });
      }
    },
    async payments(address) {
      const page = await server.payments().forAccount(address).order("desc").limit(15).call();
      const out: Movement[] = [];
      for (const r of page.records) {
        if (r.type === "create_account") {
          out.push({ fecha: r.created_at, tipo: r.account === address ? "recibido" : "enviado", monto: r.starting_balance, activo: "XLM", contraparte: r.account === address ? r.funder : r.account, tx: r.transaction_hash });
        } else if (r.type === "payment" || r.type === "path_payment_strict_receive" || r.type === "path_payment_strict_send") {
          const asset = r.asset_type === "native" ? "XLM" : (r.asset_code ?? "?");
          out.push({ fecha: r.created_at, tipo: r.to === address ? "recibido" : "enviado", monto: r.amount, activo: asset, contraparte: r.to === address ? r.from : r.to, tx: r.transaction_hash });
        }
      }
      return out;
    },
    async resolveName(name) {
      try {
        const record = await Federation.Server.resolve(name);
        return record.account_id;
      } catch {
        return null;
      }
    },
    async submit(signedXdr) {
      try {
        const result = await server.submitTransaction(TransactionBuilder.fromXDR(signedXdr, PASSPHRASE));
        return result.hash;
      } catch (error) {
        const codes = (error as { response?: { data?: { extras?: { result_codes?: unknown } } } })?.response?.data?.extras?.result_codes;
        throw new AgentPassError("InvalidArguments", `la red rechazó el pago${codes ? ": " + JSON.stringify(codes) : ""}`, { cause: error });
      }
    },
  };
}
