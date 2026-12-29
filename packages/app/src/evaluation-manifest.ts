import { InputError } from "./errors.js";
import { EVALUATION_THRESHOLDS } from "./evaluation-metrics.js";
import {
  array, normalizedHash, record, requiredString, sha256, uniqueStrings,
  type UnknownRecord,
} from "./evaluation-util.js";

export interface ExpectedFinding {
  truthId: string;
  ruleId: string;
  symptomId: string | null;
  target: boolean;
}

export interface NormalizedLabels {
  expected: ExpectedFinding[];
  negativePr: boolean;
  negativeRules: string[];
  rootGroups: string[][];
  preserve: string[];
  citations: string[];
  hardNegative: boolean;
}

export interface NormalizedManifest {
  benchmarkId: string;
  evidenceClass: "external_blind" | "synthetic_self_test";
  order: string[];
  revisions: { m1: string; m2: string };
  labels: Map<string, NormalizedLabels>;
  hashes: {
    raw_sha256: string | null;
    canonical_sha256: string;
    evaluation_order_hash: string;
    label_panel_hash: string;
    threshold_set_hash: string;
    threshold_set_pre_registered: boolean;
    raw_bytes_observed: boolean;
  };
  externalEvidenceStatus: "blocked" | "attested" | "non_final_calibration_only";
}

function revision(value: unknown, variant: string): string {
  if (typeof value === "string") return requiredString(value, "engine_revision_missing");
  const object = record(value, "engine_revision_missing");
  return requiredString(object.revision ?? object.engine_revision, `engine_revision_missing:${variant}`);
}

function labelMap(labels: unknown, order: string[]): Map<string, unknown> {
  const root = record(labels, "invalid_labels");
  const result = new Map<string, unknown>();
  if (Array.isArray(root.cases)) {
    for (const item of root.cases) {
      const entry = record(item, "invalid_labels");
      const id = requiredString(entry.case_id, "invalid_labels");
      const value = entry.labels ?? Object.fromEntries(
        Object.entries(entry).filter(([key]) => key !== "case_id"),
      );
      result.set(id, value);
    }
  } else {
    const source = root.labels && typeof root.labels === "object" && !Array.isArray(root.labels)
      ? root.labels as UnknownRecord
      : root.cases && typeof root.cases === "object" && !Array.isArray(root.cases)
        ? root.cases as UnknownRecord
        : root;
    for (const [id, value] of Object.entries(source)) result.set(id, value);
  }
  for (const id of order) {
    if (!result.has(id)) throw new InputError("labels_missing_for_case", `labels_missing_for_case: ${id}`);
  }
  const allowed = new Set(order);
  for (const id of result.keys()) {
    if (!allowed.has(id)) throw new InputError("unknown_label_case", `unknown_label_case: ${id}`);
  }
  return result;
}

export function normalizeLabels(value: unknown, caseId: string): NormalizedLabels {
  const labels = record(value, `invalid_labels:${caseId}`);
  const negativePr = labels.negative_pr ?? labels.negative ?? labels.is_negative ?? false;
  if (typeof negativePr !== "boolean") throw new InputError("invalid_labels", `invalid_labels:${caseId}`);
  const rawExpected = labels.expected_findings ?? labels.expected ?? labels.positives
    ?? (negativePr ? [] : undefined);
  const expectedIds = new Set<string>();
  const expected = array(rawExpected, `invalid_labels:${caseId}`).map((item): ExpectedFinding => {
    if (typeof item === "string") {
      if (expectedIds.has(item)) throw new InputError("duplicate_truth_id", `duplicate_truth_id:${caseId}`);
      expectedIds.add(item);
      return { truthId: item, ruleId: "*", symptomId: item, target: true };
    }
    const entry = record(item, `invalid_labels:${caseId}`);
    const truthId = requiredString(entry.truth_id ?? entry.expected_id ?? entry.id, "invalid_labels");
    if (expectedIds.has(truthId)) throw new InputError("duplicate_truth_id", `duplicate_truth_id:${caseId}`);
    expectedIds.add(truthId);
    const symptom = entry.symptom_id ?? entry.symptom_finding_id;
    return {
      truthId,
      ruleId: typeof entry.rule_id === "string" ? entry.rule_id : "*",
      symptomId: typeof symptom === "string" ? symptom : null,
      target: entry.target !== false && entry.is_target !== false,
    };
  });
  const rootGroups = array(labels.expected_root_groups ?? labels.root_groups ?? [], "invalid_labels")
    .map((group) => uniqueStrings(group, "invalid_root_group"));
  return {
    expected,
    negativePr,
    negativeRules: Array.isArray(labels.negative_rules ?? labels.negative_rule_ids)
      ? uniqueStrings(labels.negative_rules ?? labels.negative_rule_ids, "invalid_labels")
      : [],
    rootGroups,
    preserve: uniqueStrings(labels.preserve_anchors ?? labels.expected_preserve_anchors ?? [], "invalid_labels"),
    citations: uniqueStrings(labels.citation_ids ?? labels.expected_citation_ids ?? [], "invalid_labels"),
    hardNegative: labels.hard_negative === true,
  };
}

function attested(value: unknown): boolean {
  return value === true || (typeof value === "object" && value !== null
    && ((value as UnknownRecord).attested === true
      || ["attested", "confirmed", "passed"].includes(String((value as UnknownRecord).status))));
}

export function validateManifest(
  input: unknown,
  raw: string | Uint8Array | undefined,
  suppliedLabels: unknown,
  rawLabels?: string | Uint8Array,
): NormalizedManifest {
  const manifest = record(input, "invalid_manifest");
  if (manifest.schema_version !== "seg_evaluation_manifest_v1") {
    throw new InputError("unsupported_manifest_schema", "unsupported_manifest_schema");
  }
  const evidenceClass = manifest.evidence_class;
  if (evidenceClass !== "external_blind" && evidenceClass !== "synthetic_self_test") {
    throw new InputError("invalid_evidence_class", "invalid_evidence_class");
  }
  const benchmarkId = requiredString(manifest.benchmark_id, "invalid_manifest");
  const cases = array(manifest.cases, "invalid_manifest_cases");
  const byId = new Map<string, UnknownRecord>();
  for (const value of cases) {
    const item = record(value, "invalid_manifest_case");
    const id = requiredString(item.case_id, "invalid_manifest_case");
    if (byId.has(id)) throw new InputError("duplicate_case", `duplicate_manifest_case:${id}`);
    byId.set(id, item);
  }
  const order = uniqueStrings(manifest.evaluation_order, "invalid_evaluation_order");
  if (order.length !== byId.size || new Set(order).size !== order.length
    || order.some((id) => !byId.has(id))) {
    throw new InputError("evaluation_order_mismatch", "evaluation_order_mismatch");
  }
  const revisions = record(manifest.engine_revisions, "engine_revision_missing");
  const engineRevisions = {
    m1: revision(revisions.m1, "m1"),
    m2: revision(revisions.m2, "m2"),
  };
  if (raw !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
    } catch {
      throw new InputError("invalid_manifest_json", "invalid_manifest_json");
    }
    if (sha256(parsed) !== sha256(manifest)) {
      throw new InputError("manifest_raw_mismatch", "manifest_raw_mismatch");
    }
  }
  if (evidenceClass === "external_blind" && suppliedLabels === undefined) {
    throw new InputError("external_labels_required", "external_labels_required");
  }
  const actualThresholdHash = sha256(EVALUATION_THRESHOLDS);
  const thresholdSetPreRegistered = manifest.threshold_set_hash !== undefined;
  if (evidenceClass === "external_blind" && !thresholdSetPreRegistered) {
    throw new InputError("threshold_set_hash_required", "threshold_set_hash_required");
  }
  if (manifest.threshold_set_hash !== undefined) {
    const suppliedThresholdHash = normalizedHash(manifest.threshold_set_hash, "threshold_set_hash_invalid");
    if (!/^[a-f0-9]{64}$/.test(suppliedThresholdHash) || suppliedThresholdHash !== actualThresholdHash) {
      throw new InputError("threshold_set_mismatch", "threshold_set_mismatch");
    }
  }
  if (manifest.thresholds !== undefined && sha256(manifest.thresholds) !== actualThresholdHash) {
    throw new InputError("threshold_set_mismatch", "threshold_set_mismatch");
  }
  const labelSource = suppliedLabels ?? Object.fromEntries(order.map((id) => [
    id, byId.get(id)!.labels,
  ]));
  const labelsById = labelMap(labelSource, order);
  const canonicalPanel = [...labelsById.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([case_id, labels]) => ({ case_id, labels }));
  const actualLabelHash = sha256(canonicalPanel);
  const expectedLabelHash = normalizedHash(manifest.label_panel_hash);
  let rawLabelHash: string | null = null;
  if (rawLabels !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof rawLabels === "string" ? rawLabels : Buffer.from(rawLabels).toString("utf8"));
    } catch {
      throw new InputError("invalid_labels_json", "invalid_labels_json");
    }
    if (sha256(parsed) !== sha256(suppliedLabels)) {
      throw new InputError("labels_raw_mismatch", "labels_raw_mismatch");
    }
    rawLabelHash = sha256(rawLabels);
  }
  if (expectedLabelHash !== actualLabelHash && expectedLabelHash !== rawLabelHash) {
    throw new InputError("label_panel_hash_mismatch", "label_panel_hash_mismatch");
  }
  const labels = new Map(order.map((id) => [id, normalizeLabels(labelsById.get(id), id)]));
  if (manifest.annotator_count !== undefined
    && (!Number.isInteger(manifest.annotator_count) || (manifest.annotator_count as number) < 1)) {
    throw new InputError("invalid_annotator_count", "invalid_annotator_count");
  }
  const annotatorCount = typeof manifest.annotator_count === "number" ? manifest.annotator_count : null;
  const singleAnnotatorCalibration = evidenceClass === "external_blind" && annotatorCount === 1;
  const externallyAttested = evidenceClass === "external_blind"
    && annotatorCount !== null && annotatorCount >= 2
    && attested(manifest.independent_holdout)
    && attested(manifest.annotation_development_separated)
    && attested(manifest.blind_judge);
  return {
    benchmarkId,
    evidenceClass,
    order,
    revisions: engineRevisions,
    labels,
    hashes: {
      raw_sha256: raw === undefined ? null : sha256(raw),
      canonical_sha256: sha256(manifest),
      evaluation_order_hash: sha256(order),
      label_panel_hash: expectedLabelHash,
      threshold_set_hash: actualThresholdHash,
      threshold_set_pre_registered: thresholdSetPreRegistered,
      raw_bytes_observed: raw !== undefined,
    },
    externalEvidenceStatus: singleAnnotatorCalibration
      ? "non_final_calibration_only"
      : externallyAttested ? "attested" : "blocked",
  };
}
