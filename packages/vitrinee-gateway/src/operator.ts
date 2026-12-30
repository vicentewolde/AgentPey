import { timingSafeEqual } from "node:crypto";

import { VitrineeError } from "@vitrinee/core";
import type { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * Guards the routes only the store's operator may call (REVISION-29DIC VIT-02): the list of every order and the
 * retry of a platform order. They take `Authorization: Bearer <ORDERS_ADMIN_TOKEN>`; with no token configured they
 * answer 401 to everyone, so a store that never set one exposes nothing.
 */
export function requireOperator(token: string | undefined): RequestHandler {
  const expected = token === undefined ? undefined : Buffer.from(token);
  return (req: Request, _res: Response, next: NextFunction) => {
    const presented = /^Bearer (.+)$/.exec(req.header("authorization") ?? "")?.[1];
    const given = presented === undefined ? undefined : Buffer.from(presented);
    const ok = expected !== undefined && given !== undefined && given.length === expected.length && timingSafeEqual(given, expected);
    if (!ok) throw new VitrineeError("OperatorRequired", "this route needs the store's operator token", { details: {} });
    next();
  };
}
