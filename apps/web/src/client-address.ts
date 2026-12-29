import type { IncomingMessage } from "node:http";

/**
 * The visitor's address, only used to count requests. The gateway (`apps/gateway/src/proxy.ts`) rewrites
 * `X-Forwarded-For` to the one address it trusts, so the value that counts is the LAST entry: anything a visitor
 * wrote sits on the left and is never read (REVISION-29DIC WEB-04). Without a header the socket's peer is used.
 */
export function clientAddress(req: Pick<IncomingMessage, "headers" | "socket">): string {
  const forwarded = req.headers["x-forwarded-for"];
  const header = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
  const last = header
    ?.split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .pop();
  return last ?? req.socket.remoteAddress ?? "unknown";
}
