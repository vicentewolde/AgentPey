/**
 * Which merchant (comercio) a request is for, read from its `Host` (C-142).
 *
 * `vitrinee.agentpey.com` is the portal; `<slug>.vitrinee.agentpey.com` is one
 * merchant's store for agents. The rule is narrow on purpose, the same one the
 * gateway in front of this process applies: exactly one label, shaped like a
 * slug, in front of the platform host, compared whole. Never a prefix or
 * substring test: `bazar.vitrinee.agentpey.com.attacker.example` must not
 * match (the mistake C-109 and C-114 already closed once).
 *
 * The gateway copies this rule rather than importing it: Vitrinee imports
 * nothing from AgentPey's apps (C-88, C-136).
 *
 * A deployment behind a CDN whose free certificate covers only one label
 * (`*.agentpey.com`, not `*.vitrinee.agentpey.com`) names its stores in the
 * first level instead: `<slug>-tienda.agentpey.com`. That is a store host
 * suffix (`VITRINEE_STORE_HOST_SUFFIX`, `-tienda.agentpey.com`); the default,
 * `.<platformHost>`, keeps the original shape. The same whole-suffix,
 * one-slug-label rule applies to either.
 */

/** Same shape as a venue slug in AgentPey's registry: lowercase, digits, single hyphens. */
export const COMERCIO_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/**
 * 31, not 40: AgentPey names a comercio's venue `vitrinee-<slug>`, and a venue
 * slug is at most 40 characters (T104, C-145). The gateway in front still
 * accepts up to 40 labels; a longer one simply names no comercio.
 */
export const COMERCIO_SLUG_MAX = 31;

export type HostRoute = { kind: "portal" } | { kind: "store"; slug: string } | { kind: "unknown" };

export function isComercioSlug(value: string): boolean {
  return value.length <= COMERCIO_SLUG_MAX && COMERCIO_SLUG_PATTERN.test(value);
}

/** Strips `:port` and lowercases: what a browser's `Host` header actually carries. */
export function normaliseHost(hostHeader: string | undefined): string | undefined {
  if (hostHeader === undefined || hostHeader === "") return undefined;
  const host = hostHeader.split(":")[0]?.toLowerCase();
  return host === undefined || host === "" ? undefined : host;
}

/** A store host suffix starts with `.` (a subdomain of the platform) or `-` (a first-level name), then a hostname. */
export const STORE_HOST_SUFFIX_PATTERN = /^[.-][a-z0-9]+(?:[.-][a-z0-9]+)*$/;

/** The suffix a store host ends with: the configured one, or `.<platformHost>`. Lowercased. */
export function storeHostSuffix(platformHost: string, configured?: string): string {
  return (configured ?? `.${platformHost}`).toLowerCase();
}

/** `<slug><suffix>`: the host of one store. */
export function storeHost(slug: string, platformHost: string, configured?: string): string {
  return `${slug}${storeHostSuffix(platformHost, configured)}`;
}

/**
 * `configured` is the store host suffix. With it set, the original
 * `<slug>.<platformHost>` form still routes (old links, old receipts keep
 * resolving); without it, only that form does.
 */
export function routeHost(hostHeader: string | undefined, platformHost: string, configured?: string): HostRoute {
  const host = normaliseHost(hostHeader);
  const platform = platformHost.toLowerCase();
  if (host === undefined) return { kind: "unknown" };
  if (host === platform) return { kind: "portal" };
  // The longer suffix first: if one contains the other, the more specific reading wins.
  const suffixes = [...new Set([`.${platform}`, storeHostSuffix(platform, configured)])].sort((x, y) => y.length - x.length);
  for (const suffix of suffixes) {
    if (!host.endsWith(suffix)) continue;
    const label = host.slice(0, host.length - suffix.length);
    if (isComercioSlug(label)) return { kind: "store", slug: label };
  }
  return { kind: "unknown" };
}
