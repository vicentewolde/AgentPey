import { describe, expect, it } from "vitest";

import { createGuardedLookup, createPinnedFetch, type RawLookup } from "./pinned-fetch.js";

function answer(...addresses: string[]): RawLookup {
  return (_host, callback) => callback(null, addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
}

function run(lookup: ReturnType<typeof createGuardedLookup>, all = false): Promise<{ error: Error | null; address: unknown }> {
  return new Promise((resolve) => lookup("partner.example", { all }, (error, address) => resolve({ error, address })));
}

describe("createGuardedLookup (REVISION-29DIC WEB-08)", () => {
  it("lets a public answer through", async () => {
    const result = await run(createGuardedLookup(answer("93.184.216.34")));
    expect(result.error).toBeNull();
    expect(result.address).toBe("93.184.216.34");
  });

  it("refuses an answer that is private at connect time, even when the pre-check was public", async () => {
    let calls = 0;
    const rebinding: RawLookup = (host, callback) => {
      calls += 1;
      answer(calls === 1 ? "93.184.216.34" : "169.254.169.254")(host, callback);
    };
    const guarded = createGuardedLookup(rebinding);
    expect((await run(guarded)).error).toBeNull();
    const second = await run(guarded);
    expect(second.error).toMatchObject({ code: "WebhookUrlNotAllowed" });
  });

  it("refuses a mixed public and private answer", async () => {
    const result = await run(createGuardedLookup(answer("93.184.216.34", "10.0.0.5")), true);
    expect(result.error).toMatchObject({ code: "WebhookUrlNotAllowed" });
  });

  it("the pinned fetch rejects when the name resolves inward", async () => {
    const pinned = createPinnedFetch(answer("127.0.0.1"));
    await expect(pinned("https://partner.example/hook", { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "WebhookUrlNotAllowed" });
  });
});
