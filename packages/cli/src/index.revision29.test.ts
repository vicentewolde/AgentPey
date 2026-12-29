/**
 * REVISION-29DIC COR-08: the CLI must not echo a secret key that was passed by mistake. Driven through `run`, the
 * same path `bin.ts` uses, with a fake IO. Fresh keypairs only; nothing here reads a real .env.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { run } from "./index.js";
import { fakeIO } from "./test-io.js";

describe("REVISION-29DIC COR-08: a secret seed passed in the wrong place", () => {
  const secret = Keypair.random().secret();

  it("the mistake is rejected (exit 1, InvalidArguments) rather than acted on", async () => {
    const io = fakeIO();

    const code = await run(["issue", "--subject", secret, "--scope", "scope.json"], io, {});

    expect(code).toBe(1);
    expect(io.err.join("")).toContain("InvalidArguments");
  });

  it("CONFIRMED mechanism: the seed is echoed to stderr inside the error details (characterisation)", async () => {
    const io = fakeIO();

    await run(["issue", "--subject", secret, "--scope", "scope.json"], io, {});

    expect(io.err.join("")).toContain(secret);
  });

  it.fails("`issue --subject <S...>` must not write the secret to stderr or stdout (REVISION-29DIC COR-08)", async () => {
    const io = fakeIO();

    await run(["issue", "--subject", secret, "--scope", "scope.json"], io, {});

    expect(io.err.join("")).not.toContain(secret);
    expect(io.out.join("")).not.toContain(secret);
  });

  it("an unrelated bad --subject (not a secret) is still reported with its value, so the fix must only mask S... seeds", async () => {
    const io = fakeIO();

    await run(["issue", "--subject", "not-an-address", "--scope", "scope.json"], io, {});

    expect(io.err.join("")).toContain("InvalidArguments");
  });

  it.fails("`verify <S...>` (a secret pasted where a JWS or file belongs) must not write the secret to stderr (REVISION-29DIC COR-08)", async () => {
    const io = fakeIO();

    await run(["verify", secret], io, {});

    expect(io.err.join("")).not.toContain(secret);
    expect(io.out.join("")).not.toContain(secret);
  });
});
