import { describe, expect, it } from "vitest";

import { isValidSessionId, parseCookies } from "./wallet-session.js";

describe("parseCookies (REVISION-29DIC)", () => {
  it.fails("a malformed percent escape does not throw (REVISION-29DIC WEB-14)", () => {
    expect(() => parseCookies("agentpay_sid=%")).not.toThrow();
  });

  it.fails("a malformed escape in one cookie does not hide the well-formed ones (REVISION-29DIC WEB-14)", () => {
    const cookies = (() => {
      try {
        return parseCookies("bad=%E0; ok=1");
      } catch {
        return new Map<string, string>();
      }
    })();
    expect(cookies.get("ok")).toBe("1");
  });

  it("parses several cookies, trims, and decodes values", () => {
    const cookies = parseCookies("a=1;  b = hello%20world ; c=x=y");
    expect(cookies.get("a")).toBe("1");
    expect(cookies.get("b")).toBe("hello world");
    expect(cookies.get("c")).toBe("x=y");
  });

  it("ignores parts without an equals sign or without a name, and an absent header", () => {
    expect(parseCookies(undefined).size).toBe(0);
    const cookies = parseCookies("junk; =novalue; k=v");
    expect([...cookies.keys()]).toEqual(["k"]);
  });

  it("isValidSessionId rejects empty, undefined and path-like values", () => {
    expect(isValidSessionId(undefined)).toBe(false);
    expect(isValidSessionId("")).toBe(false);
    expect(isValidSessionId("../../etc/passwd")).toBe(false);
    expect(isValidSessionId("a b")).toBe(false);
  });
});
