import { signWebhookPayload, verifyWebhookSignature, webhookEventSchema, WEBHOOK_REPLAY_WINDOW_MS } from "@agentpey/partner-api";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

import { deliverWebhook } from "./index.js";

const SECRET = "partner-endpoint-secret";
const event = webhookEventSchema.parse({
  id: "evt_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  type: "mandate.activated",
  created_at: "2026-09-10T00:00:00.000Z",
  data: { mandate_id: "mdt_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
});

async function deliverAgainst(status: number): Promise<Awaited<ReturnType<typeof deliverWebhook>>> {
  const server = createServer((_req, res: ServerResponse) => {
    res.writeHead(status);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks`;
  try {
    return await deliverWebhook({ url, secret: SECRET, event, maxAttempts: 1 });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("deliverWebhook retry classification (REVISION-29DIC)", () => {
  it.fails("429 Too Many Requests is retryable (REVISION-29DIC WEB-17)", async () => {
    expect(await deliverAgainst(429)).toMatchObject({ delivered: false, retryable: true });
  });

  it.fails("408 Request Timeout is retryable (REVISION-29DIC WEB-17)", async () => {
    expect(await deliverAgainst(408)).toMatchObject({ delivered: false, retryable: true });
  });

  it("404 and 400 are not retryable", async () => {
    expect(await deliverAgainst(404)).toMatchObject({ delivered: false, retryable: false });
    expect(await deliverAgainst(400)).toMatchObject({ delivered: false, retryable: false });
  });

  it("503 is retryable once attempts run out", async () => {
    expect(await deliverAgainst(503)).toMatchObject({ delivered: false, retryable: true });
  });
});

describe("webhook signature replay window (REVISION-29DIC)", () => {
  const body = JSON.stringify(event);
  const now = 1_800_000_000_000;

  it("accepts a signature inside the window and rejects one older or further ahead than it", () => {
    const fresh = signWebhookPayload(SECRET, now, body);
    expect(verifyWebhookSignature(SECRET, fresh, body, now + WEBHOOK_REPLAY_WINDOW_MS - 1_000).ok).toBe(true);
    expect(verifyWebhookSignature(SECRET, fresh, body, now + WEBHOOK_REPLAY_WINDOW_MS + 1_000)).toEqual({ ok: false, reason: "stale-timestamp" });
    expect(verifyWebhookSignature(SECRET, fresh, body, now - WEBHOOK_REPLAY_WINDOW_MS - 1_000)).toEqual({ ok: false, reason: "stale-timestamp" });
  });

  it("rejects a signature made with another secret", () => {
    const other = signWebhookPayload("another-secret", now, body);
    expect(verifyWebhookSignature(SECRET, other, body, now)).toEqual({ ok: false, reason: "bad-signature" });
  });
});
