import { describe, expect, it } from "vitest";

import { hasErrorCode } from "./errors.js";
import { CROCKFORD_ALPHABET, ULID_LENGTH, ulid } from "./ulid.js";

describe("ulid", () => {
  it("is 26 Crockford characters", () => {
    expect(ulid()).toMatch(new RegExp(`^[${CROCKFORD_ALPHABET}]{${ULID_LENGTH}}$`));
  });

  it("sorts by time: a later timestamp gives a lexicographically larger id", () => {
    expect(ulid(1_000) < ulid(2_000)).toBe(true);
    expect(ulid(0).slice(0, 10)).toBe("0000000000");
  });

  it("does not repeat within the same millisecond", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => ulid(5_000)));
    expect(ids.size).toBe(1000);
  });

  it("refuses a timestamp that is negative, fractional or too large, with a typed error", () => {
    for (const bad of [-1, 1.5, 2 ** 48]) {
      expect(() => ulid(bad)).toThrow(expect.objectContaining({ code: "InvalidArguments" }));
    }
    expect(hasErrorCode(new Error("x"), "InvalidArguments")).toBe(false);
  });
});
