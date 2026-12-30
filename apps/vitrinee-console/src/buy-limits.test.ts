import { describe, expect, it } from "vitest";

import { capUsdc } from "./buy-limits.js";

describe("capUsdc (REVISION-29DIC WEB-13)", () => {
  it("clips a request above the operator ceiling", () => {
    expect(capUsdc("1000", "100")).toBe("100");
    expect(capUsdc("100.0000001", "100")).toBe("100");
  });

  it("keeps a request at or below the ceiling", () => {
    expect(capUsdc("5.5", "100")).toBe("5.5");
    expect(capUsdc("100", "100")).toBe("100");
  });
});
