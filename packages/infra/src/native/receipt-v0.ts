import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

const SCHEMA = "loopx_anti_entropy_receipt_v0";
const DEFAULT_PATH = ".loopx/anti_entropy_receipt.json";
const MAX_BYTES = 256 * 1024;

export interface ReceiptBinding {
  diffHash?: string;
  baseOid?: string;
  headOid?: string;
  targetContentOid?: string;
}

export interface NativeReceiptOptions {
  cwd: string;
  receiptPath?: string;
  enabled?: boolean;
  expectedDiffHash?: string;
  expected?: ReceiptBinding;
  maxBytes?: number;
}

export interface NativeReceiptResult {
  status: "consumed" | "partial" | "unavailable" | "off";
  reason: string;
  receipt_id?: string;
  findings_count?: number;
  findings?: unknown[];
}

function unavailable(reason: string): NativeReceiptResult {
  return { status: "unavailable", reason };
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function equivalentOidBinding(receipt: Record<string, unknown>, expected?: ReceiptBinding): boolean {
  if (!expected?.headOid || !expected.targetContentOid) return false;
  const baseMatches = !expected.baseOid
    || receipt.base_oid === expected.baseOid
    || receipt.diff_base_oid === expected.baseOid;
  return baseMatches
    && receipt.head_oid === expected.headOid
    && receipt.target_content_oid === expected.targetContentOid;
}

export function probeNativeReceipt(options: NativeReceiptOptions): NativeReceiptResult {
  if (options.enabled === false) return { status: "off", reason: "disabled" };
  const expected = { ...options.expected, ...(options.expectedDiffHash ? { diffHash: options.expectedDiffHash } : {}) };
  if (!expected.diffHash && !expected.headOid) return unavailable("expected_binding_missing");

  const root = realpathSync(options.cwd);
  const requested = resolve(root, options.receiptPath ?? DEFAULT_PATH);
  let path: string;
  try {
    path = realpathSync(requested);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? unavailable("receipt_missing") : unavailable("receipt_unreadable");
  }
  if (!inside(root, path)) return unavailable("symlink_escape");

  try {
    if (!statSync(path).isFile()) return unavailable("receipt_not_file");
    if (statSync(path).size > (options.maxBytes ?? MAX_BYTES)) return unavailable("receipt_too_large");
    const text = readFileSync(path, "utf8");
    if (Buffer.byteLength(text, "utf8") > (options.maxBytes ?? MAX_BYTES)) return unavailable("receipt_too_large");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return unavailable("truncated_or_invalid_json");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return unavailable("truncated_or_invalid_json");
    }
    const receipt = parsed as Record<string, unknown>;
    if (receipt.schema_version !== SCHEMA) return unavailable("schema_incompatible");
    if (typeof receipt.receipt_id !== "string" || typeof receipt.diff_hash !== "string"
      || !Array.isArray(receipt.findings) || !Array.isArray(receipt.retired_symbols)
      || typeof receipt.source_evidence !== "string") {
      return unavailable("schema_incompatible");
    }
    const hashMatches = Boolean(expected.diffHash && receipt.diff_hash === expected.diffHash);
    if (!hashMatches && !equivalentOidBinding(receipt, expected)) return unavailable("diff_mismatch");
    const partial = receipt.findings_complete === false || receipt.coverage === "partial"
      || receipt.source_evidence === "diff_only";
    return {
      status: partial ? "partial" : "consumed",
      reason: partial ? "findings_partial" : "valid",
      receipt_id: receipt.receipt_id,
      findings_count: receipt.findings.length,
      findings: receipt.findings,
    };
  } catch {
    return unavailable("receipt_unreadable");
  }
}
