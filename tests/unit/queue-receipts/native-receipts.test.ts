import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { probeNativeReceipt } from "@seg/infra";

const diffHash = "d".repeat(64);
const receiptPath = ".loopx/anti_entropy_receipt.json";
let cwd: string;
let outsideCwd: string;

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "loopx_anti_entropy_receipt_v0",
    receipt_id: "aer_test_1",
    diff_hash: diffHash,
    verdict: "passed",
    findings: [],
    retired_symbols: ["old_api"],
    timestamp_utc: 1767000000,
    basis_hash: "b".repeat(64),
    source_root: cwd,
    source_evidence: "workspace_sources",
    ...overrides,
  };
}

function writeReceipt(value: unknown, raw?: string): string {
  const path = join(cwd, receiptPath);
  writeFileSync(path, raw ?? JSON.stringify(value));
  return path;
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "seg-native-receipt-"));
  outsideCwd = mkdtempSync(join(tmpdir(), "seg-native-outside-"));
  mkdirSync(join(cwd, ".loopx"), { recursive: true });
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(outsideCwd, { recursive: true, force: true });
});

describe("native receipt v0 read-only probe", () => {
  it("maps a missing receipt to unavailable", () => {
    const result = probeNativeReceipt({ cwd, expectedDiffHash: diffHash });
    expect(result).toMatchObject({ status: "unavailable", reason: "receipt_missing" });
  });

  it("does not read when the native capability is explicitly off", () => {
    const path = writeReceipt(receipt());
    const before = readFileSync(path);
    const result = probeNativeReceipt({ cwd, enabled: false, expectedDiffHash: diffHash });
    expect(result).toMatchObject({ status: "off", reason: "disabled" });
    expect(readFileSync(path)).toEqual(before);
  });

  it("rejects an incompatible schema version", () => {
    writeReceipt(receipt({ schema_version: "loopx_anti_entropy_receipt_v99" }));
    const result = probeNativeReceipt({ cwd, expectedDiffHash: diffHash });
    expect(result).toMatchObject({ status: "unavailable", reason: "schema_incompatible" });
  });

  it("rejects a receipt bound to a different diff", () => {
    writeReceipt(receipt({ diff_hash: "e".repeat(64) }));
    const result = probeNativeReceipt({ cwd, expectedDiffHash: diffHash });
    expect(result).toMatchObject({ status: "unavailable", reason: "diff_mismatch" });
  });

  it("does not treat a head-only expectation as a complete OID binding", () => {
    writeReceipt(receipt({ diff_hash: "e".repeat(64) }));
    const result = probeNativeReceipt({ cwd, expected: { headOid: "h".repeat(40) } });
    expect(result).toMatchObject({ status: "unavailable", reason: "diff_mismatch" });
  });

  it("accepts an equivalent complete base/head/content OID binding", () => {
    const baseOid = "b".repeat(40);
    const headOid = "h".repeat(40);
    const targetContentOid = "t".repeat(40);
    writeReceipt(receipt({ diff_hash: "e".repeat(64), base_oid: baseOid, head_oid: headOid, target_content_oid: targetContentOid }));
    const result = probeNativeReceipt({
      cwd,
      expected: { baseOid, headOid, targetContentOid },
    });
    expect(result).toMatchObject({ status: "consumed", reason: "valid" });
  });

  it("marks truncated or otherwise incomplete JSON unavailable", () => {
    writeReceipt(null, '{"schema_version":"loopx_anti_entropy_receipt_v0","findings":[');
    const result = probeNativeReceipt({ cwd, expectedDiffHash: diffHash });
    expect(result).toMatchObject({ status: "unavailable", reason: "truncated_or_invalid_json" });
  });

  it("consumes only explicitly partial findings as partial", () => {
    writeReceipt(receipt({ findings_complete: false, findings: [{ rule_id: "AE001" }] }));
    const result = probeNativeReceipt({ cwd, expectedDiffHash: diffHash });
    expect(result).toMatchObject({ status: "partial", reason: "findings_partial", findings_count: 1 });
  });

  it("consumes a valid matching receipt without modifying it", () => {
    const path = writeReceipt(receipt());
    const before = readFileSync(path);
    const result = probeNativeReceipt({ cwd, expectedDiffHash: diffHash });
    expect(result).toMatchObject({
      status: "consumed",
      reason: "valid",
      receipt_id: "aer_test_1",
      findings_count: 0,
    });
    expect(readFileSync(path)).toEqual(before);
  });

  it("does not follow a parent symlink escaping the allowed repository root", () => {
    const outside = join(outsideCwd, "anti_entropy_receipt.json");
    writeFileSync(outside, JSON.stringify(receipt()));
    rmSync(join(cwd, ".loopx"), { recursive: true, force: true });
    symlinkSync(outsideCwd, join(cwd, ".loopx"));
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(join(cwd, ".loopx", "anti_entropy_receipt.json"))).toBe(true);

    const result = probeNativeReceipt({ cwd, expectedDiffHash: diffHash });
    expect(result).toMatchObject({ status: "unavailable", reason: "symlink_escape" });
  });
});
