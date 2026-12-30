/**
 * An outbound `fetch` whose DNS answer is checked at the moment of connecting — REVISION-29DIC WEB-08.
 *
 * `assertWebhookUrlResolvesPublicly` looks the host up once before delivery, and Node's `fetch` then resolves it
 * again by itself, so a partner-controlled DNS could answer a public address first and `169.254.169.254` second
 * (rebinding). Here the check and the connection share one lookup: the `lookup` hook that `https.request` calls to
 * open the socket refuses any answer that holds a private address, so the address that is checked is the address
 * that is used. Only what webhook delivery needs is implemented: https, no redirects, a body and an abort signal.
 */
import { AgentPassError } from "@agentpass/core";
import { isPrivateAddress } from "@agentpey/partner-api";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpsRequest } from "node:https";

export type RawLookup = (
  hostname: string,
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

const defaultLookup: RawLookup = (hostname, callback) => {
  dnsLookup(hostname, { all: true }, callback);
};

/** The `lookup` option for a socket: every address of the name must be public, or the connection is refused. */
export function createGuardedLookup(resolve: RawLookup = defaultLookup) {
  return (
    hostname: string,
    options: { all?: boolean },
    callback: (error: Error | null, address?: string | LookupAddress[], family?: number) => void,
  ): void => {
    resolve(hostname, (error, addresses) => {
      if (error !== null) return callback(error);
      if (addresses.length === 0) {
        return callback(new AgentPassError("WebhookUrlNotAllowed", "that webhook endpoint's host resolves to nothing", { details: { host: hostname } }));
      }
      const blocked = addresses.filter((entry) => isPrivateAddress(entry.address));
      if (blocked.length > 0) {
        return callback(
          new AgentPassError("WebhookUrlNotAllowed", "that webhook endpoint's host resolves to a private address", {
            details: { host: hostname, addresses: blocked.map((entry) => entry.address) },
          }),
        );
      }
      if (options.all === true) return callback(null, addresses);
      const first = addresses[0]!;
      return callback(null, first.address, first.family);
    });
  };
}

/** A `fetch`-shaped function for webhook POSTs that connects only to public addresses. */
export function createPinnedFetch(resolve?: RawLookup): typeof fetch {
  const lookup = createGuardedLookup(resolve);
  const pinned = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    new Promise<Response>((resolveResponse, reject) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const body = typeof init?.body === "string" ? init.body : undefined;
      if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));

      const req = httpsRequest(url, { method: init?.method ?? "GET", headers, lookup: lookup as never }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          // A redirect is an error, as with `redirect: "error"` on the normal path.
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) return reject(new TypeError(`redirect refused (HTTP ${status})`));
          resolveResponse(new Response(status === 204 || status === 205 ? null : Buffer.concat(chunks), { status }));
        });
      });
      req.on("error", reject);
      const signal = init?.signal;
      if (signal) {
        if (signal.aborted) req.destroy(new Error("aborted"));
        else signal.addEventListener("abort", () => req.destroy(new Error("aborted")), { once: true });
      }
      req.end(body);
    });
  return pinned as typeof fetch;
}
