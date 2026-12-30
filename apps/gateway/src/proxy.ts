/**
 * Forwarding one HTTP request to whichever internal app answers for it.
 *
 * **Why the `Host` header is never rewritten.** `apps/web/src/server.ts`'s
 * `resolveBaseUrl` infers this deployment's own public origin from the
 * request's `Host` header when `PUBLIC_BASE_URL` is not set — the same trick
 * every one of the three apps could use once they no longer sit on their own
 * dedicated hostname. Proxying to `127.0.0.1:<port>` while forwarding the
 * *original* `Host` header (`realops.agentpey.com`, say) is what lets that
 * keep working unchanged: the app on the other end sees exactly what the
 * browser sent, not the internal address it happens to be reachable at.
 */
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";

export interface ProxyTarget {
  readonly host: string;
  readonly port: number;
}

export interface ProxyOptions {
  /**
   * How many proxies in front of this gateway append their own hop to `X-Forwarded-For` (Render's load balancer is
   * one; Cloudflare in front of it makes two). The client address is the entry that many hops from the right of
   * the chain. 0 (the default) trusts nothing: the client is the socket's peer.
   */
  readonly trustedProxyHops?: number;
}

/**
 * The visitor's address, from the right of the forwarded chain: whatever a client writes on the left of
 * `X-Forwarded-For` is never believed (REVISION-29DIC WEB-04).
 */
export function resolveClientAddress(forwardedFor: string | string[] | undefined, socketAddress: string | undefined, trustedProxyHops: number): string {
  const header = Array.isArray(forwardedFor) ? forwardedFor.join(",") : (forwardedFor ?? "");
  const chain = header
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (socketAddress !== undefined) chain.push(socketAddress);
  const picked = chain[chain.length - 1 - Math.max(0, trustedProxyHops)];
  return picked ?? socketAddress ?? "unknown";
}

/** Headers every response gets unless the app already set its own (REVISION-29DIC WEB-06). */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "SAMEORIGIN",
  "content-security-policy": "frame-ancestors 'self'",
  "referrer-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
};

function withSecurityHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const merged: IncomingHttpHeaders = { ...headers };
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (merged[name] === undefined) merged[name] = value;
  }
  return merged;
}

/**
 * Streams `req` straight through to `target` and streams the response
 * straight back — no buffering, so a large upload or a slow response does not
 * sit in memory here.
 *
 * A failure to reach `target` (the child not started yet, or crashed) answers
 * `502` rather than hanging the request, and never after `res` has already
 * started sending a body — a response cannot un-start once headers are on
 * the wire.
 */
export function proxyRequest(req: IncomingMessage, res: ServerResponse, target: ProxyTarget, options: ProxyOptions = {}): void {
  const { forwarded: _forwarded, "x-real-ip": _realIp, ...clientHeaders } = req.headers;
  const headers: IncomingHttpHeaders = {
    ...clientHeaders,
    "x-forwarded-for": resolveClientAddress(req.headers["x-forwarded-for"], req.socket.remoteAddress, options.trustedProxyHops ?? 0),
  };
  const upstream = httpRequest(
    { host: target.host, port: target.port, path: req.url, method: req.method, headers },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, withSecurityHeaders(upstreamRes.headers));
      upstreamRes.on("error", () => res.destroy());
      upstreamRes.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (res.destroyed) return;
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("bad gateway: the internal service did not answer\n");
  });
  // The client went away before the answer ended (a closed tab, a dropped
  // stream): `pipe` only unhooks, so without this the upstream request, its
  // socket and whatever it already buffered stayed alive in the gateway.
  res.on("close", () => {
    if (!res.writableFinished) upstream.destroy();
  });
  req.pipe(upstream);
}
