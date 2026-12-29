import { InputError } from "./errors.js";
import type { NormalizedLabels } from "./evaluation-manifest.js";
import { array, record, requiredString } from "./evaluation-util.js";

export interface NormalizedFinding {
  id: string;
  ruleId: string;
  truthId: string | null;
  rootCauseId: string | null;
  symptomIds: string[];
}

export interface NormalizedRootGroup {
  id: string;
  symptomIds: string[];
}

export interface NormalizedPrediction {
  caseId: string;
  findings: NormalizedFinding[];
  rootGroups: NormalizedRootGroup[];
  preserve: Map<string, string>;
  citations: Map<string, boolean>;
  ambiguousBytes: number;
  errorCount: number;
  totalMs: number | null;
  tokens: number | null;
}

function nonnegative(value: unknown, code: string, caseId: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new InputError(code, `${code}:${caseId}`);
  }
  return value;
}

function timingMs(value: unknown, caseId: string): number | null {
  if (value === undefined) return null;
  if (typeof value === "number") return nonnegative(value, "negative_timing", caseId);
  const timings = record(value, `invalid_timing:${caseId}`);
  for (const [key, item] of Object.entries(timings)) {
    if (typeof item !== "number" || !Number.isFinite(item) || item < 0) {
      throw new InputError("negative_timing", `negative_timing:${caseId}:${key}`);
    }
  }
  const total = timings.total_ms ?? timings.total_duration_ms ?? timings.duration_ms
    ?? timings.latency_ms;
  return total === undefined ? null : nonnegative(total, "negative_timing", caseId);
}

function tokenTotal(value: unknown, caseId: string): number | null {
  if (value === undefined) return null;
  const usage = record(value, `invalid_token_usage:${caseId}`);
  for (const [key, item] of Object.entries(usage)) {
    if (typeof item !== "number" || !Number.isFinite(item) || item < 0) {
      throw new InputError("negative_tokens", `negative_tokens:${caseId}:${key}`);
    }
  }
  const explicit = usage.total ?? usage.total_tokens;
  if (explicit !== undefined) return nonnegative(explicit, "negative_tokens", caseId);
  const input = usage.input ?? usage.input_tokens ?? 0;
  const output = usage.output ?? usage.output_tokens ?? 0;
  return nonnegative(input, "negative_tokens", caseId) + nonnegative(output, "negative_tokens", caseId);
}

function stringList(value: unknown, code: string): string[] {
  return value === undefined ? [] : array(value, code).map((item) => requiredString(item, code));
}

export function validatePredictions(
  input: unknown,
  variant: "m1" | "m2",
  expectedRevision: string,
  order: string[],
  labels: Map<string, NormalizedLabels>,
): NormalizedPrediction[] {
  const bundle = record(input, "invalid_prediction_bundle");
  if (bundle.engine_revision !== expectedRevision) {
    throw new InputError("engine_revision_mismatch", `engine_revision_mismatch:${variant}`);
  }
  if (bundle.variant !== undefined && bundle.variant !== variant) {
    throw new InputError("variant_mismatch", `variant_mismatch:${variant}`);
  }
  const items = array(bundle.predictions ?? bundle.cases, "missing_prediction");
  const byId = new Map<string, unknown>();
  const seen = new Set<string>();
  for (const value of items) {
    const item = record(value, "invalid_prediction");
    const id = requiredString(item.case_id, "invalid_prediction");
    if (seen.has(id)) throw new InputError("duplicate_case", `duplicate_case:${id}`);
    seen.add(id);
    if (!order.includes(id)) throw new InputError("unknown_case", `unknown_case:${id}`);
    byId.set(id, item);
  }
  if (items.length !== order.length) throw new InputError("missing_prediction", "missing_prediction");
  for (let index = 0; index < order.length; index += 1) {
    if (record(items[index], "invalid_prediction").case_id !== order[index]) {
      throw new InputError("prediction_order_mismatch", "prediction_order_mismatch");
    }
  }
  return order.map((caseId) => normalizeCase(
    caseId, byId.get(caseId), labels.get(caseId)!, expectedRevision,
  ));
}

function normalizeCase(
  caseId: string,
  value: unknown,
  labels: NormalizedLabels,
  expectedRevision: string,
): NormalizedPrediction {
  const prediction = record(value, `missing_prediction:${caseId}`);
  if (prediction.engine_revision !== undefined && prediction.engine_revision !== expectedRevision) {
    throw new InputError("engine_revision_mismatch", `engine_revision_mismatch:${caseId}`);
  }
  const findings = array(prediction.findings, `missing_findings:${caseId}`).map((raw) => {
    const finding = record(raw, `invalid_finding:${caseId}`);
    return {
      id: requiredString(finding.finding_id, `invalid_finding:${caseId}`),
      ruleId: requiredString(finding.rule_id, `invalid_finding:${caseId}`),
      truthId: finding.truth_id === undefined || finding.truth_id === null
        ? null
        : requiredString(finding.truth_id ?? finding.expected_truth_id, "dangling_truth_reference"),
      rootCauseId: finding.root_cause_id === undefined || finding.root_cause_id === null
        ? null : requiredString(finding.root_cause_id, "dangling_root_reference"),
      symptomIds: stringList(finding.symptom_ids, "invalid_finding_symptoms"),
    } satisfies NormalizedFinding;
  });
  const findingIds = new Set<string>();
  for (const finding of findings) {
    if (findingIds.has(finding.id)) throw new InputError("duplicate_finding", `duplicate_finding:${caseId}`);
    findingIds.add(finding.id);
  }
  const truthIds = new Set(labels.expected.map((item) => item.truthId));
  for (const finding of findings) {
    if (finding.truthId && !truthIds.has(finding.truthId)) {
      throw new InputError("dangling_truth_reference", `dangling_truth_reference:${caseId}`);
    }
  }
  const knownSymptoms = new Set([
    ...labels.expected.flatMap((item) => item.symptomId ? [item.symptomId] : []),
    ...findings.flatMap((finding) => finding.symptomIds),
  ]);
  const findingById = new Map(findings.map((finding) => [finding.id, finding]));
  const matchedFindings = new Set<string>();
  for (const raw of array(prediction.matches ?? prediction.truth_matches ?? [], "invalid_truth_matches")) {
    const match = record(raw, `invalid_truth_match:${caseId}`);
    const findingId = requiredString(match.finding_id, "dangling_truth_reference");
    const truthId = requiredString(match.truth_id, "dangling_truth_reference");
    const finding = findingById.get(findingId);
    if (!finding || !truthIds.has(truthId)) {
      throw new InputError("dangling_truth_reference", `dangling_truth_reference:${caseId}`);
    }
    if (matchedFindings.has(findingId)) {
      throw new InputError("duplicate_truth_match", `duplicate_truth_match:${caseId}`);
    }
    if (finding.truthId !== null && finding.truthId !== truthId) {
      throw new InputError("conflicting_truth_match", `conflicting_truth_match:${caseId}`);
    }
    matchedFindings.add(findingId);
    finding.truthId = truthId;
  }
  const rawGroups = array(prediction.root_cause_groups ?? prediction.root_causes ?? [], "invalid_root_groups");
  const rootIds = new Set<string>();
  const rootGroups = rawGroups.map((raw) => {
    const group = record(raw, `invalid_root_group:${caseId}`);
    const id = requiredString(group.root_cause_id, "dangling_root_reference");
    if (rootIds.has(id)) throw new InputError("duplicate_root_cause", `duplicate_root_cause:${caseId}`);
    rootIds.add(id);
    const referencedFindings = stringList(group.finding_ids, "dangling_root_reference");
    for (const findingId of referencedFindings) {
      if (!findingIds.has(findingId)) throw new InputError("dangling_root_reference", `dangling_root_reference:${caseId}`);
    }
    const symptomIds = new Set(stringList(group.symptom_ids, "dangling_root_reference"));
    for (const findingId of referencedFindings) {
      for (const symptom of findingById.get(findingId)!.symptomIds) symptomIds.add(symptom);
    }
    for (const symptom of symptomIds) {
      if (!knownSymptoms.has(symptom)) throw new InputError("dangling_root_reference", `dangling_root_reference:${caseId}`);
    }
    return { id, symptomIds: [...symptomIds] };
  });
  for (const finding of findings) {
    if (finding.rootCauseId && !rootIds.has(finding.rootCauseId)) {
      throw new InputError("dangling_root_reference", `dangling_root_reference:${caseId}`);
    }
  }
  const preserve = new Map<string, string>();
  for (const raw of array(prediction.preserve ?? prediction.preserve_anchors ?? [], "invalid_preserve")) {
    const item = typeof raw === "string" ? { anchor_id: raw, status: "preserved" } : record(raw, "invalid_preserve");
    const id = requiredString(item.anchor_id ?? item.preserve_id, "dangling_preserve_reference");
    if (!labels.preserve.includes(id)) throw new InputError("dangling_preserve_reference", `dangling_preserve_reference:${caseId}`);
    if (preserve.has(id)) throw new InputError("duplicate_preserve_result", `duplicate_preserve_result:${caseId}`);
    const status = item.status;
    if (status !== "preserved" && status !== "erased" && status !== "missed") {
      throw new InputError("invalid_preserve_status", `invalid_preserve_status:${caseId}:${id}`);
    }
    for (const flag of ["erased", "missed"] as const) {
      const value = item[flag];
      if (value !== undefined && (typeof value !== "boolean" || (value === true) !== (status === flag))) {
        throw new InputError("invalid_preserve_status", `invalid_preserve_status:${caseId}:${id}:${flag}`);
      }
    }
    preserve.set(id, status);
  }
  const citations = new Map<string, boolean>();
  for (const raw of array(prediction.citations ?? prediction.citation_results ?? [], "invalid_citations")) {
    const item = record(raw, "invalid_citation");
    const id = requiredString(item.citation_id, "dangling_citation_reference");
    if (!labels.citations.includes(id)) throw new InputError("dangling_citation_reference", `dangling_citation_reference:${caseId}`);
    if (citations.has(id)) throw new InputError("duplicate_citation_result", `duplicate_citation_result:${caseId}`);
    const valid = item.physical_valid ?? item.valid;
    if (typeof valid !== "boolean") throw new InputError("invalid_citation_result", `invalid_citation_result:${caseId}`);
    citations.set(id, valid);
  }
  const errors = prediction.errors ?? 0;
  const errorCount = Array.isArray(errors) ? errors.length
    : nonnegative(errors, "negative_errors", caseId);
  return {
    caseId,
    findings,
    rootGroups,
    preserve,
    citations,
    ambiguousBytes: prediction.ambiguous_bytes === undefined ? 0
      : nonnegative(prediction.ambiguous_bytes, "negative_ambiguous_bytes", caseId),
    errorCount,
    totalMs: timingMs(prediction.timings ?? prediction.timing_ms, caseId),
    tokens: tokenTotal(prediction.token_usage ?? prediction.tokens, caseId),
  };
}
