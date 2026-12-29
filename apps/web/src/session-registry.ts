/**
 * The in-memory demo sessions, bounded (REVISION-29DIC WEB-03).
 *
 * `POST /api/session/start` needs no login, and a plain `Map` kept every session it ever created. Here an entry
 * expires after `ttlMs` and the registry never holds more than `maxEntries`: past that, the oldest session is
 * dropped to make room. A dropped session is not lost state worth keeping: the wallet path rehydrates from Postgres
 * (`session-rehydration.ts`) and the classic path starts again.
 */
export interface SessionRegistry<T> {
  get(id: string): T | undefined;
  set(id: string, value: T): void;
  readonly size: number;
}

export function createSessionRegistry<T>(options: {
  readonly maxEntries: number;
  readonly ttlMs: number;
  readonly now?: () => number;
}): SessionRegistry<T> {
  const now = options.now ?? Date.now;
  const entries = new Map<string, { readonly value: T; readonly expiresAt: number }>();

  function sweep(): void {
    const at = now();
    for (const [id, entry] of entries) if (entry.expiresAt <= at) entries.delete(id);
  }

  return {
    get(id) {
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      if (entry.expiresAt <= now()) {
        entries.delete(id);
        return undefined;
      }
      return entry.value;
    },
    set(id, value) {
      entries.delete(id);
      if (entries.size >= options.maxEntries) sweep();
      while (entries.size >= options.maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      entries.set(id, { value, expiresAt: now() + options.ttlMs });
    },
    get size() {
      return entries.size;
    },
  };
}
