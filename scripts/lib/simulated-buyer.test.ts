import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { loginPage } from "../../apps/mcp/src/oauth/login-page.js";
import {
  DEFAULT_FUND_USDC,
  DEFAULT_MCP_URL,
  SIMULATED_DESTINATION,
  buyerSecretKeyName,
  parseBuyerNewArgs,
  parseBuyerShopArgs,
  parseMcpReply,
  pkcePair,
  readLoginRequest,
} from "./simulated-buyer.js";

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

describe("buyerSecretKeyName", () => {
  it("turns a label into one .env key", () => {
    expect(buyerSecretKeyName("maria")).toBe("BUYER_MARIA_SECRET_KEY");
    expect(buyerSecretKeyName("ana-2")).toBe("BUYER_ANA_2_SECRET_KEY");
  });

  it("refuses anything that could break the .env line or collide with another key", () => {
    for (const bad of ["", "M", "Maria", "1ana", "ana b", "ana=1", "a".repeat(25)]) expect(code(() => buyerSecretKeyName(bad))).toBe("InvalidArguments");
  });
});

describe("parseBuyerNewArgs", () => {
  it("defaults to a dry run with the T192 limits and a 15 USDC top-up", () => {
    expect(parseBuyerNewArgs(["--", "--name", "maria"])).toEqual({ name: "maria", secretKeyName: "BUYER_MARIA_SECRET_KEY", perTx: "20", perDay: "50", fund: DEFAULT_FUND_USDC, index: undefined, confirmed: false });
  });

  it("takes limits, funding and --yes", () => {
    expect(parseBuyerNewArgs(["--name", "ana", "--per-tx", "5", "--per-day", "10", "--fund", "0", "--yes"])).toMatchObject({ perTx: "5", perDay: "10", fund: "0", confirmed: true });
  });

  it("passes an agent index on, for a run after one that used its index", () => {
    expect(parseBuyerNewArgs(["--name", "maria", "--index", "6", "--yes"])).toMatchObject({ index: "6", confirmed: true });
    expect(code(() => parseBuyerNewArgs(["--name", "maria", "--index", "0"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerNewArgs(["--name", "maria", "--index", "x"]))).toBe("InvalidArguments");
  });

  it("refuses a missing name, limits out of order, and too much from the reserve", () => {
    expect(code(() => parseBuyerNewArgs([]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerNewArgs(["--name", "ana", "--per-tx", "20", "--per-day", "10"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerNewArgs(["--name", "ana", "--per-day", "500"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerNewArgs(["--name", "ana", "--fund", "51"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerNewArgs(["--name", "ana", "--fund", "-1"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerNewArgs(["--name=ana"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerNewArgs(["--name", "ana", "--principal", "G"]))).toBe("InvalidArguments");
  });
});

describe("parseBuyerShopArgs", () => {
  it("reads each command", () => {
    expect(parseBuyerShopArgs(["--name", "maria", "search", "botella", "de", "agua", "--store", "tapline"])).toEqual({
      name: "maria",
      secretKeyName: "BUYER_MARIA_SECRET_KEY",
      mcpUrl: DEFAULT_MCP_URL,
      command: { kind: "search", query: "botella de agua", store: "tapline" },
    });
    expect(parseBuyerShopArgs(["--name", "maria", "quote", "--store", "tapline", "--product", "123", "--quantity", "2"]).command).toEqual({ kind: "quote", store: "tapline", productId: "123", quantity: 2 });
    expect(parseBuyerShopArgs(["--name", "maria", "pay", "q_1"]).command).toEqual({ kind: "pay", quoteId: "q_1" });
    expect(parseBuyerShopArgs(["--name", "maria", "--mcp", "https://mcp.agentpey.com/", "order", "--store", "tapline", "ord_1"])).toMatchObject({ mcpUrl: "https://mcp.agentpey.com", command: { kind: "order", store: "tapline", orderId: "ord_1" } });
  });

  it("refuses an unknown command, missing pieces and a plain-http remote server", () => {
    expect(code(() => parseBuyerShopArgs(["--name", "maria"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerShopArgs(["--name", "maria", "buy"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerShopArgs(["--name", "maria", "quote", "--store", "tapline"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerShopArgs(["--name", "maria", "quote", "--store", "t", "--product", "1", "--quantity", "11"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerShopArgs(["--name", "maria", "pay"]))).toBe("InvalidArguments");
    expect(code(() => parseBuyerShopArgs(["--name", "maria", "--mcp", "http://mcp.agentpey.com", "pay", "q"]))).toBe("InvalidArguments");
  });
});

describe("the sign-in pieces", () => {
  it("makes an S256 PKCE pair", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(pkcePair().verifier).not.toBe(verifier);
  });

  it("reads the authorization request out of the real sign-in page", () => {
    const html = loginPage({ request: "eyJ.request</script>.sig", clientName: "Claude", redirectHost: "127.0.0.1:8765", loopback: true, walletKitIntegrity: "sha384-x", walletKitSrc: "/wallet-kit.js?v=1" }, "nonce");
    expect(readLoginRequest(html)).toBe("eyJ.request</script>.sig");
    expect(code(() => readLoginRequest("<html></html>"))).toBe("NetworkError");
  });

  it("parses a Streamable HTTP reply sent as JSON or as an event", () => {
    expect(parseMcpReply("application/json", '{"id":1}')).toEqual({ id: 1 });
    expect(parseMcpReply("text/event-stream", 'event: message\ndata: {"id":2}\n\n')).toEqual({ id: 2 });
    expect(parseMcpReply("text/event-stream", "")).toBeNull();
  });

  it("ships to a test address that says what it is", () => {
    expect(SIMULATED_DESTINATION.last_name).toContain("Simulada");
  });
});
