import { describe, expect, it } from "vitest";

import { routeHost, storeHost, storeHostSuffix } from "./hosts.js";

const P = "vitrinee.agentpey.com";

describe("routeHost (C-142)", () => {
  it("sends the platform host to the portal", () => {
    expect(routeHost("vitrinee.agentpey.com", P)).toEqual({ kind: "portal" });
    expect(routeHost("Vitrinee.AgentPey.com:443", P)).toEqual({ kind: "portal" });
  });

  it("reads one slug-shaped label in front of the platform host as a store", () => {
    expect(routeHost("bazar-cordillera.vitrinee.agentpey.com", P)).toEqual({ kind: "store", slug: "bazar-cordillera" });
    expect(routeHost("BAZAR.vitrinee.agentpey.com:8080", P)).toEqual({ kind: "store", slug: "bazar" });
  });

  it("refuses anything that only looks like it", () => {
    for (const host of [
      "bazar.vitrinee.agentpey.com.attacker.example",
      "a.b.vitrinee.agentpey.com",
      "bazarvitrinee.agentpey.com",
      "-bazar.vitrinee.agentpey.com",
      "bazar--x.vitrinee.agentpey.com",
      "baz_ar.vitrinee.agentpey.com",
      `${"a".repeat(32)}.vitrinee.agentpey.com`,
      ".vitrinee.agentpey.com",
      "agentpey.com",
      "realops.agentpey.com",
    ]) {
      expect(routeHost(host, P), host).toEqual({ kind: "unknown" });
    }
    expect(routeHost(undefined, P)).toEqual({ kind: "unknown" });
    expect(routeHost("", P)).toEqual({ kind: "unknown" });
  });
});

describe("stores named in the first level (VITRINEE_STORE_HOST_SUFFIX)", () => {
  const P = "vitrinee.agentpey.com";
  const SUFFIX = "-tienda.agentpey.com";

  it("builds a store host from the slug and the suffix, `.<platform>` by default", () => {
    expect(storeHostSuffix(P)).toBe(".vitrinee.agentpey.com");
    expect(storeHost("agentcommerce", P)).toBe("agentcommerce.vitrinee.agentpey.com");
    expect(storeHost("agentcommerce", P, SUFFIX)).toBe("agentcommerce-tienda.agentpey.com");
  });

  it("routes `<slug>-tienda.agentpey.com` to that store and still the original form", () => {
    expect(routeHost("agentcommerce-tienda.agentpey.com", P, SUFFIX)).toEqual({ kind: "store", slug: "agentcommerce" });
    expect(routeHost("bazar-cordillera-tienda.agentpey.com:443", P, SUFFIX)).toEqual({ kind: "store", slug: "bazar-cordillera" });
    expect(routeHost("agentcommerce.vitrinee.agentpey.com", P, SUFFIX)).toEqual({ kind: "store", slug: "agentcommerce" });
    expect(routeHost("vitrinee.agentpey.com", P, SUFFIX)).toEqual({ kind: "portal" });
  });

  it("does not route the first-level form unless the suffix is configured", () => {
    expect(routeHost("agentcommerce-tienda.agentpey.com", P)).toEqual({ kind: "unknown" });
  });

  it("refuses anything that only looks like a store", () => {
    for (const host of [
      "agentcommerce-tienda.agentpey.com.attacker.example",
      "-tienda.agentpey.com",
      "a.b-tienda.agentpey.com",
      "agentcommerce-tienda.agentpey.com.vitrinee.example",
      "agentcommercetienda.agentpey.com",
      "x_y-tienda.agentpey.com",
      `${"a".repeat(32)}-tienda.agentpey.com`,
      "realops.agentpey.com",
      "mcp.agentpey.com",
    ]) {
      expect(routeHost(host, P, SUFFIX), host).toEqual({ kind: "unknown" });
    }
  });
});
