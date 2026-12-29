import type { Finding } from "@seg/core";
import { createDeterministicFinding, type FindingEvidenceInput } from "./diff-findings.js";

export function l1Finding(
  ruleId: string,
  title: string,
  evidence: FindingEvidenceInput,
  method: Finding["analysis_method"] = "deterministic_l0",
): Finding {
  return {
    ...createDeterministicFinding(ruleId, title, evidence),
    analysis_method: method,
  };
}

export function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}
