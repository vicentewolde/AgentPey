import { describe, expect, it } from "vitest";

import { filterEnv } from "./env-filter.js";
import {
  APP_TARGETS,
  COMERCIOS_TARGET,
  MCP_TARGET,
  REALOPS_TARGET,
  SIGNALDESK_TARGET,
  VITRINEE_TARGET,
  WEB_TARGET,
  buildHostMap,
  isGuidePath,
  missingEnv,
  normaliseHost,
  resolveTarget,
} from "./hosts.js";

const CONFIG = {
  agentpeyHost: "agentpey.com",
  realopsHost: "realops.agentpey.com",
  signaldeskHost: "signaldesk.agentpey.com",
  vitrineeHost: "vitrinee.agentpey.com",
  mcpHost: "mcp.agentpey.com",
  comerciosHost: "panel.agentpey.com",
};

describe("normaliseHost", () => {
  it("lowercases and drops a :port suffix, the shape a browser's Host header actually has", () => {
    expect(normaliseHost("RealOps.AgentPey.com:443")).toBe("realops.agentpey.com");
    expect(normaliseHost("agentpey.com")).toBe("agentpey.com");
  });

  it("is undefined for a missing or empty header", () => {
    expect(normaliseHost(undefined)).toBeUndefined();
    expect(normaliseHost("")).toBeUndefined();
  });
});

describe("resolveTarget", () => {
  const hostMap = buildHostMap(CONFIG);

  it("resolves each configured host to its own app", () => {
    expect(resolveTarget(hostMap, "agentpey.com")).toBe(WEB_TARGET);
    expect(resolveTarget(hostMap, "realops.agentpey.com")).toBe(REALOPS_TARGET);
    expect(resolveTarget(hostMap, "signaldesk.agentpey.com")).toBe(SIGNALDESK_TARGET);
    expect(resolveTarget(hostMap, "vitrinee.agentpey.com")).toBe(VITRINEE_TARGET);
    expect(resolveTarget(hostMap, "mcp.agentpey.com")).toBe(MCP_TARGET);
    expect(resolveTarget(hostMap, "panel.agentpey.com")).toBe(COMERCIOS_TARGET);
  });

  it("matches case-insensitively and ignores a :port suffix", () => {
    expect(resolveTarget(hostMap, "REALOPS.AGENTPEY.COM:443")).toBe(REALOPS_TARGET);
  });

  it("refuses an unknown host with undefined, not a default app", () => {
    expect(resolveTarget(hostMap, "attacker.example")).toBeUndefined();
    expect(resolveTarget(hostMap, undefined)).toBeUndefined();
  });

  /**
   * The whole reason this is an exact map and not `host.startsWith("realops.")`
   * (see hosts.ts's docstring) — a domain an attacker chose specifically to
   * begin with the right word must not match.
   */
  it("refuses a host that only starts with a configured one", () => {
    expect(resolveTarget(hostMap, "realops.agentpey.com.attacker.example")).toBeUndefined();
    expect(resolveTarget(hostMap, "notrealops.agentpey.com")).toBeUndefined();
  });

  describe("the public guides on the main domain (agentpey.com/chile)", () => {
    it("sends exactly the guide paths of the main domain to comercios", () => {
      for (const url of ["/chile", "/chile/", "/chile/hogar-y-decoracion", "/chile/ropa-y-calzado/", "/chile/sitemap.xml", "/chile/salud-y-belleza?utm=x", "/chile#a", "/chile/marcas", "/chile/marcas/", "/chile/marcas/dolce-y-gabbana", "/chile/8a17a2a4c5ea7883fd8b38300e5db3e0.txt", "/chile/buscar", "/chile/buscar?q=khamrah%20100ml&formato=json"]) {
        expect(resolveTarget(hostMap, "agentpey.com", undefined, url), url).toBe(COMERCIOS_TARGET);
      }
    });

    it("leaves every other path of the main domain with the web app", () => {
      for (const url of ["/", "/api/x", "/chilena", "/chile.html", "/chile/a/b", "/chile/../api/x", "/chile/%2e%2e/api", "/chile/Hogar", "/chile/-x", "/x/chile", "//chile", "/chile/marcas/a/b", "/chile/marcas/../api", "/chile/abc.txt", "/chile/marcas.xml", undefined]) {
        expect(resolveTarget(hostMap, "agentpey.com", undefined, url), String(url)).toBe(WEB_TARGET);
      }
    });

    it("routes by path only on the main domain", () => {
      expect(resolveTarget(hostMap, "realops.agentpey.com", undefined, "/chile")).toBe(REALOPS_TARGET);
      expect(resolveTarget(hostMap, "attacker.example", undefined, "/chile")).toBeUndefined();
      expect(isGuidePath("/chile/sitemap.xml")).toBe(true);
      expect(isGuidePath("/chile/sitemap.xml.bak")).toBe(false);
      expect(isGuidePath("/robots.txt")).toBe(true);
      expect(isGuidePath("/llms.txt")).toBe(true);
      expect(isGuidePath("/chile/mcp")).toBe(true);
      expect(isGuidePath("/chile/productos")).toBe(true);
      expect(isGuidePath("/chile/productos/lattafa-khamrah-edp-100ml")).toBe(true);
      expect(isGuidePath("/chile/productos/a/b")).toBe(false);
      expect(isGuidePath("/robots.txt/x")).toBe(false);
      expect(isGuidePath("/llms-full.txt")).toBe(false);
    });
  });

  describe("a store of the Vitrinee platform (T103, C-142)", () => {
    const V = "vitrinee.agentpey.com";

    it("sends one slug-shaped label in front of the Vitrinee host to Vitrinee", () => {
      expect(resolveTarget(hostMap, "bazar-cordillera.vitrinee.agentpey.com", V)).toBe(VITRINEE_TARGET);
      expect(resolveTarget(hostMap, "Tienda2.Vitrinee.AgentPey.com:443", V)).toBe(VITRINEE_TARGET);
    });

    it("refuses anything that only looks like a store", () => {
      for (const host of [
        "bazar.vitrinee.agentpey.com.attacker.example",
        "a.b.vitrinee.agentpey.com",
        "bazarvitrinee.agentpey.com",
        "-bazar.vitrinee.agentpey.com",
        "baz_ar.vitrinee.agentpey.com",
        `${"a".repeat(41)}.vitrinee.agentpey.com`,
        ".vitrinee.agentpey.com",
        "x.realops.agentpey.com",
        "x.agentpey.com",
      ]) {
        expect(resolveTarget(hostMap, host, V), host).toBeUndefined();
      }
    });

    it("is off unless the caller names the Vitrinee host", () => {
      expect(resolveTarget(hostMap, "bazar.vitrinee.agentpey.com")).toBeUndefined();
    });
  });

  describe("stores named in the first level (VITRINEE_STORE_HOST_SUFFIX)", () => {
    const V = "vitrinee.agentpey.com";
    const SUFFIX = "-tienda.agentpey.com";

    it("sends `<slug>-tienda.agentpey.com` to Vitrinee, and the original form too", () => {
      expect(resolveTarget(hostMap, "agentcommerce-tienda.agentpey.com", V, undefined, SUFFIX)).toBe(VITRINEE_TARGET);
      expect(resolveTarget(hostMap, "Bazar-Cordillera-Tienda.AgentPey.com:443", V, undefined, SUFFIX)).toBe(VITRINEE_TARGET);
      expect(resolveTarget(hostMap, "agentcommerce.vitrinee.agentpey.com", V, undefined, SUFFIX)).toBe(VITRINEE_TARGET);
    });

    it("is off unless the suffix is configured", () => {
      expect(resolveTarget(hostMap, "agentcommerce-tienda.agentpey.com", V)).toBeUndefined();
    });

    it("refuses anything that only looks like a store, and never moves the other apps", () => {
      for (const host of [
        "agentcommerce-tienda.agentpey.com.attacker.example",
        "-tienda.agentpey.com",
        "a.b-tienda.agentpey.com",
        "agentcommercetienda.agentpey.com",
        `${"a".repeat(41)}-tienda.agentpey.com`,
        "x.agentpey.com",
      ]) {
        expect(resolveTarget(hostMap, host, V, undefined, SUFFIX), host).toBeUndefined();
      }
      expect(resolveTarget(hostMap, "agentpey.com", V, undefined, SUFFIX)).toBe(WEB_TARGET);
      expect(resolveTarget(hostMap, "mcp.agentpey.com", V, undefined, SUFFIX)).toBe(MCP_TARGET);
      expect(resolveTarget(hostMap, "vitrinee.agentpey.com", V, undefined, SUFFIX)).toBe(VITRINEE_TARGET);
    });
  });
});

describe("buildHostMap", () => {
  it("refuses a config where two apps would share the same host", () => {
    expect(() => buildHostMap({ ...CONFIG, realopsHost: "agentpey.com" })).toThrow(/same host/);
  });

  it("compares hosts case-insensitively when checking for a collision", () => {
    expect(() => buildHostMap({ ...CONFIG, realopsHost: "AgentPey.com" })).toThrow(/same host/);
  });
});

/**
 * T102 (`C-134`, `C-136`): the property `C-88` bought for SignalDesk, now for
 * Vitrinee too, checked against the real target table rather than restated.
 * One container holds every secret; each child sees only its own.
 */
describe("which secrets each child actually receives", () => {
  const CONTAINER = {
    PATH: "/usr/bin",
    DATABASE_URL: "postgres://shared",
    ISSUER_SECRET_KEY: "S-ISSUER",
    AGENT_SECRET_KEY: "S-AGENT",
    ADMIN_SECRET_KEY: "S-ADMIN",
    MASTER_MNEMONIC: "twelve words",
    REALOPS_AGENTPEY_API_KEY: "apk-realops",
    RESEND_API_KEY: "re-key",
    SIGNALDESK_SECRET_KEY: "S-SIGNALDESK",
    SIGNALDESK_FACILITATOR_SECRET: "S-SD-FACILITATOR",
    PUBLIC_BASE_URL: "https://agentpey.com",
    VITRINEE_ADAPTER: "jumpseller",
    VITRINEE_PUBLIC_BASE_URL: "https://vitrinee.agentpey.com",
    VITRINEE_MERCHANT_STELLAR_ACCOUNT: "G-MERCHANT",
    VITRINEE_MERCHANT_SIGNING_SECRET: "S-RECEIPTS",
    VITRINEE_FACILITATOR_API_KEY: "oz-key",
    VITRINEE_JUMPSELLER_LOGIN: "store-login",
    VITRINEE_JUMPSELLER_AUTHTOKEN: "store-token",
    VITRINEE_DATABASE_URL: "postgres://vitrinee-role",
    VITRINEE_MASTER_KEY: "master-key",
    VITRINEE_COMERCIO_ESCROWS: "agentcommerce=CBQFELK556ECU5KD2WVFYEXWNCDD7KEDYIFNFVUNR77LNOFQ7CVDO27A",
    VITRINEE_COMERCIO_BLOCKED_PAYERS: "agentcommerce=GD7O7GEOP4Y3YG4JHSGOH5FOBZGLZUZWRMADELTRNPC3IYYQ4H7CINQ7",
    VITRINEE_COMERCIO_PAYER_LIMITS: "*=10/3600,agentcommerce=3/3600",
    VITRINEE_COMERCIO_ALLOWED_PLATFORMS: "agentcommerce=https://agentpey.com",
    VITRINEE_COMERCIO_REQUIRE_AP2: "agentcommerce",
  };
  const VITRINEE_SECRETS = ["S-RECEIPTS", "oz-key", "store-login", "store-token", "postgres://vitrinee-role", "master-key"];
  const AGENTPEY_SECRETS = ["S-ISSUER", "S-AGENT", "S-ADMIN", "twelve words", "apk-realops", "re-key", "S-SIGNALDESK", "S-SD-FACILITATOR", "postgres://shared"];

  const childEnv = (target: typeof WEB_TARGET) => filterEnv(CONTAINER, target.envKeys, { PORT: String(target.port) }, target.envAliases);

  it("hands Vitrinee its own values under the names it reads, and nothing of AgentPey's", () => {
    const env = childEnv(VITRINEE_TARGET);

    expect(env).toMatchObject({
      ADAPTER: "jumpseller",
      PUBLIC_BASE_URL: "https://vitrinee.agentpey.com",
      MERCHANT_STELLAR_ACCOUNT: "G-MERCHANT",
      MERCHANT_SIGNING_SECRET: "S-RECEIPTS",
      FACILITATOR_API_KEY: "oz-key",
      JUMPSELLER_LOGIN: "store-login",
      JUMPSELLER_AUTHTOKEN: "store-token",
      DATABASE_URL: "postgres://vitrinee-role",
      MASTER_KEY: "master-key",
      // T160: the escrow switch reaches the platform under the name it reads.
      COMERCIO_ESCROWS: "agentcommerce=CBQFELK556ECU5KD2WVFYEXWNCDD7KEDYIFNFVUNR77LNOFQ7CVDO27A",
      // T172: the brake on who may pay reaches the platform under the names it reads.
      COMERCIO_BLOCKED_PAYERS: "agentcommerce=GD7O7GEOP4Y3YG4JHSGOH5FOBZGLZUZWRMADELTRNPC3IYYQ4H7CINQ7",
      COMERCIO_PAYER_LIMITS: "*=10/3600,agentcommerce=3/3600",
      COMERCIO_ALLOWED_PLATFORMS: "agentcommerce=https://agentpey.com",
      COMERCIO_REQUIRE_AP2: "agentcommerce",
      PORT: "4104",
    });
    for (const secret of AGENTPEY_SECRETS) expect(Object.values(env)).not.toContain(secret);
    // The prefixed names themselves stay behind: the child reads only the generic ones.
    expect(Object.keys(env).some((key) => key.startsWith("VITRINEE_"))).toBe(false);
  });

  it("never hands Vitrinee's receipt-signing key, or any of its secrets, to another app", () => {
    for (const target of APP_TARGETS.filter((candidate) => candidate !== VITRINEE_TARGET)) {
      const values = Object.values(childEnv(target));
      for (const secret of VITRINEE_SECRETS) expect(values, `${target.name} got ${secret}`).not.toContain(secret);
    }
  });

  it("does not hand web's PUBLIC_BASE_URL to Vitrinee, nor Vitrinee's to web", () => {
    expect(childEnv(VITRINEE_TARGET).PUBLIC_BASE_URL).toBe("https://vitrinee.agentpey.com");
    expect(childEnv(WEB_TARGET).PUBLIC_BASE_URL).toBe("https://agentpey.com");
  });

  /** A `VITRINEE_` name in another app's list would be the leak this whole scheme exists to prevent. */
  it("lists no VITRINEE_ secret in any other app's keys", () => {
    const secretNames = Object.values(VITRINEE_TARGET.envAliases ?? {}).filter((name) => /SECRET|KEY|LOGIN|AUTHTOKEN/.test(name));
    expect(secretNames).toHaveLength(5);
    for (const target of APP_TARGETS.filter((candidate) => candidate !== VITRINEE_TARGET)) {
      for (const name of [...secretNames, "VITRINEE_DATABASE_URL"]) expect(target.envKeys).not.toContain(name);
    }
  });

  /** T103, C-143: the container's DATABASE_URL is AgentPey's; Vitrinee only ever gets its own role's. */
  it("never hands Vitrinee AgentPey's DATABASE_URL, even when its own is not set", () => {
    const { VITRINEE_DATABASE_URL: _own, ...withoutOwn } = CONTAINER;
    const env = filterEnv(withoutOwn, VITRINEE_TARGET.envKeys, {}, VITRINEE_TARGET.envAliases);
    expect(env.DATABASE_URL).toBeUndefined();
    expect(Object.values(env)).not.toContain("postgres://shared");
  });
});

describe("missingEnv", () => {
  const COMPLETE = {
    VITRINEE_ADAPTER: "jumpseller",
    VITRINEE_MERCHANT_STELLAR_ACCOUNT: "G",
    VITRINEE_MERCHANT_SIGNING_SECRET: "S",
    VITRINEE_FACILITATOR_API_KEY: "k",
    VITRINEE_JUMPSELLER_LOGIN: "l",
    VITRINEE_JUMPSELLER_AUTHTOKEN: "t",
  };

  it("lets Vitrinee start once every secret it needs is set", () => {
    expect(missingEnv(VITRINEE_TARGET, COMPLETE)).toEqual([]);
  });

  /** The rollout window: the blueprint is deployed before the secrets are loaded. */
  it("names what is missing, and treats an empty value as missing", () => {
    expect(missingEnv(VITRINEE_TARGET, { ...COMPLETE, VITRINEE_MERCHANT_SIGNING_SECRET: "" })).toEqual(["VITRINEE_MERCHANT_SIGNING_SECRET"]);
    expect(missingEnv(VITRINEE_TARGET, {})).toHaveLength(6);
  });

  /** What the first real deploy looked like: the four secrets set, none of the public values. */
  it("does not start Vitrinee on its mock store just because the adapter was never set", () => {
    const { VITRINEE_ADAPTER: _adapter, VITRINEE_MERCHANT_STELLAR_ACCOUNT: _account, ...secretsOnly } = COMPLETE;
    expect(missingEnv(VITRINEE_TARGET, secretsOnly)).toEqual(["VITRINEE_ADAPTER", "VITRINEE_MERCHANT_STELLAR_ACCOUNT"]);
  });

  it("never holds back the three apps the pilot cannot run without", () => {
    for (const target of [WEB_TARGET, REALOPS_TARGET, SIGNALDESK_TARGET]) {
      expect(missingEnv(target, {})).toEqual([]);
      expect(target.critical).toBe(true);
    }
    expect(VITRINEE_TARGET.critical).toBe(false);
  });
});

describe("AgentPey's MCP server (T128)", () => {
  const MCP_SECRETS = { MCP_AGENT_SECRET_KEY: "S-mcp-agent", MCP_OAUTH_SECRET: "mcp-oauth-secret", MCP_CREDENTIAL_JWS: "cred.jws.x", MCP_MANDATE_JWS: "mand.jws.x" };
  const AGENTPEY_SECRETS = { AGENT_SECRET_KEY: "S-agent", ISSUER_SECRET_KEY: "S-issuer", ADMIN_SECRET_KEY: "S-admin", MASTER_MNEMONIC: "words", DATABASE_URL: "postgres://shared", VITRINEE_MERCHANT_SIGNING_SECRET: "S-vitrinee", SIGNALDESK_SECRET_KEY: "S-signaldesk" };
  const container = { ...MCP_SECRETS, ...AGENTPEY_SECRETS, MCP_PUBLIC_URL: "https://mcp.agentpey.com", MCP_POLICY_RAIL_CONTRACT_ID: "C", MCP_ALLOWED_WALLET: "G", AGENT_REGISTRY_CONTRACT_ID: "C-registry" };

  it("gets its own values and none of the other apps' secrets", () => {
    const env = filterEnv(container, MCP_TARGET.envKeys, { PORT: String(MCP_TARGET.port) }, MCP_TARGET.envAliases);
    expect(env).toMatchObject({ ...MCP_SECRETS, AGENT_REGISTRY_CONTRACT_ID: "C-registry", PORT: "4105" });
    for (const secret of Object.values(AGENTPEY_SECRETS)) expect(Object.values(env)).not.toContain(secret);
  });

  it("hands its key and its OAuth secret to no other app", () => {
    for (const target of APP_TARGETS.filter((candidate) => candidate !== MCP_TARGET)) {
      const values = Object.values(filterEnv(container, target.envKeys, {}, target.envAliases));
      for (const secret of Object.values(MCP_SECRETS)) expect(values, `${target.name} got ${secret}`).not.toContain(secret);
      for (const name of Object.keys(MCP_SECRETS)) expect(target.envKeys).not.toContain(name);
    }
  });

  it("is not started without its secrets, and does not take the pilot down", () => {
    expect(missingEnv(MCP_TARGET, {})).toHaveLength(8);
    expect(missingEnv(MCP_TARGET, container)).toEqual([]);
    expect(MCP_TARGET.critical).toBe(false);
  });

  it("listens on a port no other app uses", () => {
    expect(new Set(APP_TARGETS.map((target) => target.port)).size).toBe(APP_TARGETS.length);
  });

  it("the panel receives only its own variables, renamed, and none of AgentPey's keys", () => {
    const env = filterEnv(
      { COMERCIOS_PUBLIC: "1", COMERCIOS_ANTHROPIC_API_KEY: "k", COMERCIOS_PUBLIC_STORES: "a", COMERCIOS_DATABASE_URL: "panel", ISSUER_SECRET_KEY: "s", DATABASE_URL: "agentpey", MASTER_MNEMONIC: "m" },
      COMERCIOS_TARGET.envKeys,
      { PORT: "4106" },
      COMERCIOS_TARGET.envAliases,
    );
    expect(env.PUBLIC).toBe("1");
    expect(env.ANTHROPIC_API_KEY).toBe("k");
    expect(env.PUBLIC_STORES).toBe("a");
    // The panel's own role, never AgentPey's admin connection.
    expect(env.DATABASE_URL).toBe("panel");
    expect(env.ISSUER_SECRET_KEY).toBeUndefined();
    // Without its own, it gets none: AgentPey's never falls through.
    expect(filterEnv({ DATABASE_URL: "agentpey" }, COMERCIOS_TARGET.envKeys, { PORT: "4106" }, COMERCIOS_TARGET.envAliases).DATABASE_URL).toBeUndefined();
    expect(missingEnv(COMERCIOS_TARGET, { COMERCIOS_PUBLIC: "1", COMERCIOS_PUBLIC_STORES: "a", COMERCIOS_ANTHROPIC_API_KEY: "k", DATABASE_URL: "agentpey" })).toEqual(["COMERCIOS_DATABASE_URL"]);
    expect(env.MASTER_MNEMONIC).toBeUndefined();
  });
});
