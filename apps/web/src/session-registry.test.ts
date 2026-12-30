import { describe, expect, it } from "vitest";

import { createSessionRegistry } from "./session-registry.js";

describe("createSessionRegistry (REVISION-29DIC WEB-03)", () => {
  it("never holds more than maxEntries, dropping the oldest", () => {
    const registry = createSessionRegistry<number>({ maxEntries: 3, ttlMs: 1000 });
    for (let i = 0; i < 10; i += 1) registry.set(`s${i}`, i);
    expect(registry.size).toBe(3);
    expect(registry.get("s0")).toBeUndefined();
    expect(registry.get("s9")).toBe(9);
  });

  it("expires an entry after the ttl", () => {
    let clock = 0;
    const registry = createSessionRegistry<string>({ maxEntries: 10, ttlMs: 1000, now: () => clock });
    registry.set("a", "x");
    clock = 999;
    expect(registry.get("a")).toBe("x");
    clock = 1000;
    expect(registry.get("a")).toBeUndefined();
    expect(registry.size).toBe(0);
  });

  it("drops expired entries before evicting live ones", () => {
    let clock = 0;
    const registry = createSessionRegistry<string>({ maxEntries: 2, ttlMs: 1000, now: () => clock });
    registry.set("old", "1");
    clock = 500;
    registry.set("live", "2");
    clock = 1200;
    registry.set("new", "3");
    expect(registry.get("live")).toBe("2");
    expect(registry.get("new")).toBe("3");
  });
});
