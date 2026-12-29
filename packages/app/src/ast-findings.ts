import type { EvidenceAnchor, Finding } from "@seg/core";
import type { GitTreeEntry } from "@seg/infra";
import { l1Finding } from "./l1-findings.js";

export function astFinding(input: {
  ruleId: string;
  title: string;
  path: string;
  revision: string;
  entry?: GitTreeEntry;
  line?: number;
  endLine?: number;
  kind?: string;
}): Finding {
  const finding = l1Finding(input.ruleId, input.title, {
    path: input.path,
    revision: input.revision,
    ...(input.line ? { line: input.line } : {}),
    ...(input.entry ? { entry: input.entry } : {}),
  }, "deterministic_la");
  finding.basis = input.ruleId === "cluster.boilerplate-clone-wave"
    ? "structural_candidate"
    : "deterministic_fact";
  if (finding.evidence[0]) {
    finding.evidence[0].kind = input.kind ?? "code_symbol";
    if (input.line && input.endLine) {
      finding.evidence[0].locator = `${input.path}:${input.line}-${input.endLine}`;
    }
  }
  return finding;
}

export function appendEvidence(
  finding: Finding,
  evidence: Omit<EvidenceAnchor, "evidence_id">,
): void {
  finding.evidence.push({
    ...evidence,
    evidence_id: `${finding.evidence[0]?.evidence_id ?? finding.finding_id}-${finding.evidence.length}`,
  });
}
