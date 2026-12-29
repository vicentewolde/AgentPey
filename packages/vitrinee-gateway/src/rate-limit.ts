import { VitrineeError } from "@vitrinee/core";
import type { NextFunction, Request, RequestHandler, Response } from "express";

/** The most callers one limiter remembers: a flood of distinct addresses cannot grow it without bound. */
const MAX_KEYS = 10_000;

/**
 * A fixed-window counter per key, in memory (REVISION-29DIC VIT-03, VIT-09, VIT-10). It protects one process; a
 * gateway in front (Cloudflare, the PaaS) is still the right place for a real flood. Expired windows are swept
 * as callers arrive, and the oldest are dropped past `MAX_KEYS`.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { startedAt: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one hit for `key`; `false` once the key is over the limit in this window. */
  hit(key: string): boolean {
    const at = this.now();
    const current = this.windows.get(key);
    if (current === undefined || at - current.startedAt >= this.windowMs) {
      this.sweep(at);
      this.windows.set(key, { startedAt: at, count: 1 });
      return true;
    }
    current.count += 1;
    return current.count <= this.limit;
  }

  get size(): number {
    return this.windows.size;
  }

  private sweep(at: number): void {
    if (this.windows.size < MAX_KEYS) return;
    for (const [key, window] of this.windows) if (at - window.startedAt >= this.windowMs) this.windows.delete(key);
    while (this.windows.size >= MAX_KEYS) this.windows.delete(this.windows.keys().next().value as string);
  }
}

/** Express middleware: `RateLimited` (429) for a caller, by address, over the limiter's window. */
export function rateLimit(limiter: RateLimiter, what: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!limiter.hit(req.ip ?? "unknown")) throw new VitrineeError("RateLimited", `too many ${what}: try again in a minute`, { details: {} });
    next();
  };
}
