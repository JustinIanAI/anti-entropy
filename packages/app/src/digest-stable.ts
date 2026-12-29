import { createHash } from "node:crypto";
import { posix } from "node:path";
import { stableStringify } from "@seg/core";

export function digestHash(value: unknown, length?: number): string {
  const hash = createHash("sha256").update(stableStringify(value)).digest("hex");
  return length ? hash.slice(0, length) : hash;
}

export function sortedStrings(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareText);
}

export function normalizeCanonicalTarget(value: string): string {
  const slashed = value.normalize("NFKC").trim().replaceAll("\\", "/").replace(/^\.\//, "");
  const normalized = posix.normalize(slashed);
  return normalized === "." ? "" : normalized.replace(/^\.\//, "");
}

export function normalizeIdentityText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareExclusions(
  left: { repository?: string; pr_number?: number; target_content_oid?: string; captured_at?: string; reason: string; detail?: string },
  right: { repository?: string; pr_number?: number; target_content_oid?: string; captured_at?: string; reason: string; detail?: string },
): number {
  return compareText(
    [left.repository ?? "", left.pr_number ?? "", left.target_content_oid ?? "", left.captured_at ?? "", left.reason, left.detail ?? ""].join("|"),
    [right.repository ?? "", right.pr_number ?? "", right.target_content_oid ?? "", right.captured_at ?? "", right.reason, right.detail ?? ""].join("|"),
  );
}
