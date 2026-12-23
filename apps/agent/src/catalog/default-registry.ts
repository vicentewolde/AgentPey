/**
 * Loads {@link ./venues.json} — the registry every venue in this repo ships
 * with — through {@link loadVenueRegistry}. Kept separate from `registry.ts`
 * itself so that module stays pure and testable against arbitrary rows,
 * with no dependency on this specific file's contents.
 */
import venueRows from "./venues.json" with { type: "json" };
import { loadVenueRegistry, type VenueRegistry } from "./registry.js";

/**
 * `VITRINEE_STORE_HOST_SUFFIX` (`-tienda.agentpey.com`) moves the Vitrinee platform's stores to the first
 * level, `<slug>-tienda.agentpey.com`. Read here, once, from the process that loads the registry: the one
 * place the shipped rows meet a deployment's choice. Unset, the rows are used as they are.
 */
function withStoreHostSuffix(rows: readonly unknown[], suffix: string | undefined): unknown[] {
  if (suffix === undefined || suffix === "") return [...rows];
  return rows.map((row) => (typeof row === "object" && row !== null && (row as { kind?: unknown }).kind === "platform" && (row as { slug?: unknown }).slug === "vitrinee" ? { ...row, storeHostSuffix: suffix } : row));
}

export const DEFAULT_VENUE_REGISTRY: VenueRegistry = loadVenueRegistry(withStoreHostSuffix(venueRows, process.env["VITRINEE_STORE_HOST_SUFFIX"]));
