/**
 * REVISION-29DIC guard: the file-backed MandateVault's hash chain detects an edited, reordered, removed or
 * forged record; and COR-11 (tail truncation / consistent rewrite is invisible to `verify()` alone).
 * Temp files only, no network.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { computeHash } from "./internal/amount.js";
import { createFileMandateVault, type VaultRecord } from "./vault.js";

const DAY = new Date("2026-09-04T10:00:00Z");

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mandate-vault-r29-"));
  path = join(dir, "vault.jsonl");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Five records: granted, refused, granted, released, granted. */
async function seed(): Promise<{ head: string }> {
  const vault = createFileMandateVault({ path });
  await vault.record({ subject: "a", intentId: "i1", currency: "USDC", amount: "1.00", at: DAY });
  await vault.recordRefusal({ subject: "a", intentId: "i2", code: "X", reason: "r", details: { n: 1 } });
  await vault.record({ subject: "a", intentId: "i3", currency: "USDC", amount: "2.00", at: DAY });
  await vault.release({ intentId: "i3", reason: "MerchantRejectedRequest" });
  await vault.record({ subject: "a", intentId: "i4", currency: "USDC", amount: "3.00", at: DAY });
  return { head: vault.head() ?? "" };
}

function readLines(): string[] {
  return readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0);
}

function writeLines(lines: readonly string[]): void {
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
}

function edit(line: string, mutate: (record: Record<string, unknown> & { entry: Record<string, unknown> }) => void): string {
  const record = JSON.parse(line) as Record<string, unknown> & { entry: Record<string, unknown> };
  mutate(record);
  return JSON.stringify(record);
}

describe("REVISION-29DIC guard: vault hash-chain tamper detection", () => {
  it("an untouched chain verifies, and a reopened vault verifies too", async () => {
    await seed();

    expect(createFileMandateVault({ path }).verify()).toEqual({ ok: true });
  });

  it.each([1, 2, 3])("detects an edited MIDDLE entry (line %i), at that record", async (index) => {
    await seed();
    const lines = readLines();
    lines[index] = edit(lines[index] as string, (record) => {
      record.entry["intentId"] = "forged";
    });
    writeLines(lines);

    expect(createFileMandateVault({ path }).verify()).toEqual({ ok: false, brokenAtSeq: index });
  });

  it("detects an edited amount in a granted entry (the field that moves money)", async () => {
    await seed();
    const lines = readLines();
    lines[2] = edit(lines[2] as string, (record) => {
      record.entry["amount"] = "0.0000001";
    });
    writeLines(lines);

    expect(createFileMandateVault({ path }).verify()).toEqual({ ok: false, brokenAtSeq: 2 });
  });

  it("detects a record whose own hash was overwritten but whose content was not", async () => {
    await seed();
    const lines = readLines();
    lines[1] = edit(lines[1] as string, (record) => {
      record["hash"] = "0".repeat(64);
    });
    writeLines(lines);

    expect(createFileMandateVault({ path }).verify()).toEqual({ ok: false, brokenAtSeq: 1 });
  });

  it("detects two swapped records (reordering)", async () => {
    await seed();
    const lines = readLines();
    [lines[1], lines[2]] = [lines[2] as string, lines[1] as string];
    writeLines(lines);

    const result = createFileMandateVault({ path }).verify();
    expect(result.ok).toBe(false);
    expect(result.brokenAtSeq).toBe(2);
  });

  it("detects a fully reversed chain", async () => {
    await seed();
    writeLines(readLines().reverse());

    expect(createFileMandateVault({ path }).verify().ok).toBe(false);
  });

  it("detects a record removed from the middle (a gap breaks prevHash)", async () => {
    await seed();
    const lines = readLines();
    lines.splice(2, 1);
    writeLines(lines);

    const result = createFileMandateVault({ path }).verify();
    expect(result.ok).toBe(false);
    expect(result.brokenAtSeq).toBe(3);
  });

  it("detects a removed FIRST record (the chain no longer starts at the empty hash)", async () => {
    await seed();
    const lines = readLines();
    lines.shift();
    writeLines(lines);

    expect(createFileMandateVault({ path }).verify().ok).toBe(false);
  });

  it("detects a duplicated record", async () => {
    await seed();
    const lines = readLines();
    lines.splice(2, 0, lines[1] as string);
    writeLines(lines);

    expect(createFileMandateVault({ path }).verify().ok).toBe(false);
  });

  it("detects a record injected into the middle", async () => {
    await seed();
    const lines = readLines();
    lines.splice(2, 0, edit(lines[1] as string, (record) => {
      record["seq"] = 2;
    }));
    writeLines(lines);

    expect(createFileMandateVault({ path }).verify().ok).toBe(false);
  });

  it("a tampered file cannot launder a spend: totals are rebuilt from the file, verify() is what flags it", async () => {
    await seed();
    const before = createFileMandateVault({ path });
    const lines = readLines();
    lines[0] = edit(lines[0] as string, (record) => {
      record.entry["amount"] = "9999.00";
    });
    writeLines(lines);
    const after = createFileMandateVault({ path });

    expect(before.verify().ok).toBe(true);
    expect(after.verify().ok).toBe(false);
    expect(await after.spentOn("a", "USDC", DAY)).not.toBe(await before.spentOn("a", "USDC", DAY));
  });

  it("a chain written after a reopen keeps verifying (the tail hash carries across restarts)", async () => {
    await seed();
    const reopened = createFileMandateVault({ path });
    await reopened.record({ subject: "a", intentId: "i5", currency: "USDC", amount: "1.00", at: DAY });

    expect(createFileMandateVault({ path }).verify()).toEqual({ ok: true });
  });
});

describe("REVISION-29DIC COR-11: what the chain alone cannot see", () => {
  /** Rebuilds seq/prevHash/hash for a list of entries, the way an attacker with file access could. */
  function rechain(records: readonly VaultRecord[]): string[] {
    const lines: string[] = [];
    let prevHash = "";
    records.forEach((record, seq) => {
      const hash = computeHash(seq, prevHash, record.entry);
      lines.push(JSON.stringify({ seq, prevHash, hash, entry: record.entry }));
      prevHash = hash;
    });
    return lines;
  }

  it("CONFIRMED (characterisation): truncating the tail leaves a chain that verify() calls ok, and the day's spend drops", async () => {
    const { head } = await seed();
    const full = createFileMandateVault({ path });
    const spentBefore = await full.spentOn("a", "USDC", DAY);
    const lines = readLines();
    lines.pop();
    writeLines(lines);
    const truncated = createFileMandateVault({ path });

    expect(truncated.verify()).toEqual({ ok: true });
    expect(await truncated.spentOn("a", "USDC", DAY)).not.toBe(spentBefore);
    // Only a head remembered OUTSIDE the file reveals it.
    expect(truncated.head()).not.toBe(head);
  });

  it("CONFIRMED (characterisation): an unkeyed chain rewritten consistently after an edit verifies ok; only an externally held head differs", async () => {
    const { head } = await seed();
    const records = createFileMandateVault({ path }).list().map((record) => ({
      ...record,
      entry: record.entry.kind === "granted" && record.entry.intentId === "i4" ? { ...record.entry, amount: "0.0000001" } : record.entry,
    })) as VaultRecord[];
    writeLines(rechain(records));
    const forged = createFileMandateVault({ path });

    expect(forged.verify()).toEqual({ ok: true });
    expect(forged.head()).not.toBe(head);
    expect(await forged.spentOn("a", "USDC", DAY)).toBe("1.0000001");
  });

  it("verify(expectedHead) flags a truncated chain against a head the caller remembered (REVISION-29DIC COR-11)", async () => {
    const { head } = await seed();
    const lines = readLines();
    lines.pop();
    writeLines(lines);
    const truncated = createFileMandateVault({ path });

    expect(truncated.verify(head)).toEqual({ ok: false, headNotFound: true });
  });

  it("verify(expectedHead) flags a consistent rewrite, and still passes an intact or grown chain", async () => {
    const { head } = await seed();
    expect(createFileMandateVault({ path }).verify(head)).toEqual({ ok: true });

    const grown = createFileMandateVault({ path });
    await grown.record({ subject: "a", intentId: "i5", currency: "USDC", amount: "1.00", at: DAY });
    expect(grown.verify(head)).toEqual({ ok: true });
    expect(grown.verify()).toEqual({ ok: true });

    const rewritten = createFileMandateVault({ path }).list().map((record) => ({
      ...record,
      entry: record.entry.kind === "granted" && record.entry.intentId === "i4" ? { ...record.entry, amount: "0.0000001" } : record.entry,
    })) as VaultRecord[];
    writeLines(rechain(rewritten));
    expect(createFileMandateVault({ path }).verify(head)).toEqual({ ok: false, headNotFound: true });
  });

  it("a record whose entry was replaced by a schemaless object still loads (no zod on lines), but verify() flags it", async () => {
    await seed();
    const lines = readLines();
    const last = JSON.parse(lines.at(-1) as string) as Record<string, unknown>;
    last["entry"] = { subject: "a" };
    lines[lines.length - 1] = JSON.stringify(last);
    writeLines(lines);

    const reopened = createFileMandateVault({ path });
    expect(reopened.verify().ok).toBe(false);
  });
});
