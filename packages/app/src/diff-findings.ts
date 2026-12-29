import { createHash } from "node:crypto";
import { RULES, type Finding } from "@seg/core";
import type { GitTreeEntry } from "@seg/infra";

export interface FindingEvidenceInput {
  path: string;
  revision: string;
  line?: number;
  entry?: GitTreeEntry;
}

export function createDeterministicFinding(
  ruleId: "gov.policy-or-baseline-mutation" | "pollute.runtime-or-secret-tracked",
  title: string,
  evidence: FindingEvidenceInput,
): Finding {
  const rule = RULES.find((candidate) => candidate.id === ruleId);
  if (!rule) throw new Error(`registered rule not found: ${ruleId}`);
  const identity = createHash("sha256")
    .update(JSON.stringify({ ruleId, title, ...evidence }))
    .digest("hex");
  const policy = ruleId === "gov.policy-or-baseline-mutation";
  const locator = `${evidence.path}${evidence.line ? `:${evidence.line}` : ""}`;
  return {
    finding_id: `seg-finding-${identity.slice(0, 20)}`,
    fingerprint: `seg-fp1-${identity.slice(0, 16)}`,
    rule_id: ruleId,
    rule_version: rule.version,
    rule_lifecycle: rule.lifecycle,
    tree_level: policy ? "L0" : "L2",
    category: policy ? "E9" : "E12",
    secondary_categories: [],
    severity: policy ? "S1" : "S0",
    basis: "deterministic_fact",
    analysis_method: "monotonic_diff",
    title,
    evidence: [
      {
        evidence_id: `seg-evidence-${identity.slice(0, 16)}`,
        role: "supporting" as const,
        kind: "file_range" as const,
        uri: `git:${evidence.revision}:${evidence.path}`,
        revision: evidence.revision,
        locator,
        ...(evidence.entry?.oid ? { blob_oid: evidence.entry.oid } : {}),
      },
    ],
    preserve: [],
  };
}
