import type { CitationResult, EvaluationReport } from "./types.js";

export const AMBIGUOUS_OBLIGATIONS_MAX_BYTES = 10_240;

function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function duplicateIds(ids: string[], label: string): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return [...duplicates].map((id) => `${label} contains duplicate id: ${id}`);
}

function excessObligationIds(report: EvaluationReport): string[] {
  const excess: string[] = [];
  const accepted: typeof report.ambiguous_obligations = [];
  for (const obligation of report.ambiguous_obligations) {
    if (obligation.slice_bytes > AMBIGUOUS_OBLIGATIONS_MAX_BYTES) {
      excess.push(obligation.obligation_id);
      continue;
    }
    const candidate = [...accepted, obligation];
    if (utf8Bytes(candidate) > AMBIGUOUS_OBLIGATIONS_MAX_BYTES) {
      excess.push(obligation.obligation_id);
    } else {
      accepted.push(obligation);
    }
  }
  return excess;
}

export function validateReportSemantics(report: EvaluationReport): string[] {
  const errors: string[] = [];
  const summary = report.verify_tree_summary;
  const stateTotal = summary.pruned_clean_nodes + summary.verified_fact_nodes + summary.ambiguous_slice_nodes;
  if (summary.total_nodes !== stateTotal) {
    errors.push(`verify_tree_summary.total_nodes must equal the three state counts (${stateTotal})`);
  }

  const findingIds = new Set(report.findings.map((finding) => finding.finding_id));
  const rootCauseIds = new Set(report.root_causes.map((cause) => cause.root_cause_id));
  errors.push(...duplicateIds(report.findings.map((finding) => finding.finding_id), "findings"));
  errors.push(...duplicateIds(report.root_causes.map((cause) => cause.root_cause_id), "root_causes"));
  errors.push(...duplicateIds(report.ambiguous_obligations.map((item) => item.obligation_id), "ambiguous_obligations"));

  for (const cause of report.root_causes) {
    for (const symptomId of cause.symptom_finding_ids) {
      if (!findingIds.has(symptomId)) {
        errors.push(`root cause ${cause.root_cause_id} has unknown symptom_finding_ids entry: ${symptomId}`);
      }
    }
  }
  for (const finding of report.findings) {
    const rootId = finding.folded_into_root_cause_id;
    if (rootId !== undefined && !rootCauseIds.has(rootId)) {
      errors.push(`finding ${finding.finding_id} has unknown folded_into_root_cause_id: ${rootId}`);
    }
  }

  const unresolved: Array<keyof EvaluationReport["snapshot"]> = [
    "config_base_oid",
    "diff_base_oid",
    "target_content_oid",
  ];
  for (const field of unresolved) {
    if (report.snapshot[field] === null) {
      if (report.analysis_status !== "input_error") {
        errors.push(`${field} can only be null for input_error`);
      }
      if (!report.missing.includes(field)) errors.push(`missing must include ${field}`);
      if (report.guidance.recommended_route !== "fix_input_source") {
        errors.push("unresolved snapshot requires guidance.recommended_route=fix_input_source");
      }
    }
  }

  const excess = excessObligationIds(report);
  if (excess.length > 0) {
    errors.push(
      `ambiguous_obligations exceed 10240 UTF-8 bytes; move to not_measured: ${excess.join(",")}`,
    );
  } else if (utf8Bytes(report.ambiguous_obligations) > AMBIGUOUS_OBLIGATIONS_MAX_BYTES) {
    errors.push("ambiguous_obligations total exceeds 10240 UTF-8 bytes");
  }

  return errors;
}

export function validateCitationResult(result: CitationResult): string[] {
  const errors = duplicateIds(result.citations.map((citation) => citation.citation_id), "citations");
  const expected = result.citations.every((citation) => citation.valid);
  if (result.all_valid !== expected) {
    errors.push("all_valid must equal the conjunction of citation validity");
  }
  return errors;
}
