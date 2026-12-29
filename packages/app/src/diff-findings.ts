import { createHash } from "node:crypto";
import { RULES, type EvidenceAnchor, type Finding } from "@seg/core";
import type { GitTreeEntry } from "@seg/infra";

export interface FindingEvidenceInput {
  path: string;
  revision: string;
  line?: number;
  entry?: GitTreeEntry;
  role?: EvidenceAnchor["role"];
}

export function createDeterministicFinding(
  ruleId: string,
  title: string,
  evidence: FindingEvidenceInput,
): Finding {
  const rule = RULES.find((candidate) => candidate.id === ruleId);
  if (!rule) throw new Error(`registered rule not found: ${ruleId}`);
  const identity = createHash("sha256")
    .update(JSON.stringify({ ruleId, title, ...evidence }))
    .digest("hex");
  const legacy = ruleId === "gov.policy-or-baseline-mutation"
    || ruleId === "pollute.runtime-or-secret-tracked";
  const policy = ruleId === "gov.policy-or-baseline-mutation";
  const locator = `${evidence.path}${evidence.line ? `:${evidence.line}` : ""}`;
  return {
    finding_id: `seg-finding-${identity.slice(0, 20)}`,
    fingerprint: `seg-fp1-${identity.slice(0, 16)}`,
    rule_id: ruleId,
    rule_version: rule.version,
    rule_lifecycle: rule.lifecycle,
    tree_level: legacy ? policy ? "L0" : "L2" : rule.tree_level,
    category: legacy ? policy ? "E9" : "E12" : rule.category,
    secondary_categories: [],
    severity: legacy ? policy ? "S1" : "S0" : rule.default_severity,
    basis: !legacy && rule.detection_method === "formal" ? "formal_proof" : "deterministic_fact",
    analysis_method: legacy
      ? "monotonic_diff"
      : rule.detection_method === "formal" ? "formal_datalog" : "deterministic_l0",
    title,
    evidence: [
      {
        evidence_id: `seg-evidence-${identity.slice(0, 16)}`,
        role: evidence.role ?? "supporting",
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
