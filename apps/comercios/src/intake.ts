/**
 * What the public HTTP routes accept (REVISION-29DIC COM-04, COM-06, COM-12, COM-13, COM-14): body reading with
 * typed errors, a bounded per-key rate limiter, batch and amount caps, and the origin used in absolute links.
 * Pure helpers, no I/O of their own, so each is tested without a server.
 */

/** A request the client got wrong: answered with `status`, never a 500. */
export class BodyError extends Error {
  constructor(readonly status: 400 | 413, message: string) {
    super(message);
    this.name = "BodyError";
  }
}

/**
 * The whole body as JSON. Counted in bytes (not characters) and decoded once at the end, so a multibyte character
 * split between two chunks is not corrupted. An empty body is `{}`.
 *
 * @throws BodyError 413 past `limit` bytes, 400 when the text is not JSON.
 */
export async function readJsonBody(stream: AsyncIterable<Buffer | string>, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    size += buffer.length;
    if (size > limit) throw new BodyError(413, "El cuerpo es demasiado grande");
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BodyError(400, "El cuerpo no es JSON válido");
  }
}

/** At most `max` takes per key in a sliding window; keys that went quiet are purged so the map cannot grow without bound. */
export class WindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  /** True when the key may proceed (and is counted); false when it has used up its window. */
  take(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) this.purge(now);
    this.hits.set(key, [...recent, now]);
    return true;
  }

  /** Forgets keys with nothing inside the window; if every key is still active, the oldest half goes. */
  private purge(now: number): void {
    for (const [key, times] of this.hits) if (times.every((t) => now - t >= this.windowMs)) this.hits.delete(key);
    if (this.hits.size >= this.maxKeys) {
      let drop = Math.ceil(this.hits.size / 2);
      for (const key of this.hits.keys()) {
        if (drop-- <= 0) break;
        this.hits.delete(key);
      }
    }
  }

  get size(): number {
    return this.hits.size;
  }
}

/** Most JSON-RPC messages one `POST /mcp` may carry. */
export const MAX_MCP_BATCH = 20;

/** The messages of an MCP request body: one, or a batch of at most {@link MAX_MCP_BATCH}. */
export function mcpMessages(body: unknown): unknown[] {
  if (Array.isArray(body)) {
    if (body.length === 0 || body.length > MAX_MCP_BATCH) throw new BodyError(400, `Un lote lleva entre 1 y ${MAX_MCP_BATCH} mensajes`);
    return body;
  }
  return [body];
}

/** The largest purchase total (CLP) the measurement beacon accepts; beyond it the event is refused, not clamped. */
export const MAX_ORDER_TOTAL_CLP = 100_000_000;

/** A purchase total from the beacon, in whole CLP; undefined when it is not a number in 0..{@link MAX_ORDER_TOTAL_CLP}. */
export function measuredTotal(raw: unknown): number | undefined {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_ORDER_TOTAL_CLP) return undefined;
  return Math.round(n);
}

const HOST_PATTERN = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/**
 * The origin for absolute links. A configured public origin wins; otherwise the request's `Host`, but only when it
 * looks like a host (never a value with a path, scheme or spaces).
 */
export function requestOrigin(headers: Record<string, string | string[] | undefined>, fallbackHost: string, configured?: string): string {
  if (configured !== undefined && configured !== "") return configured.replace(/\/+$/, "");
  const proto = headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const host = headers.host;
  return `${proto}://${typeof host === "string" && HOST_PATTERN.test(host) ? host : fallbackHost}`;
}
