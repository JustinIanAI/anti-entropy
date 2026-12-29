import {
  SEG_VERSION,
  type AnalysisStatus,
  type DetectorError,
  type EvaluationReport,
  type ExecutionRecord,
  type Finding,
  type RuleOverride,
  type SnapshotBinding,
} from "@seg/core";
import type { ArchitectureAnalysis } from "./architecture-types.js";
import type { AstQualityAnalysis } from "./ast-types.js";
import type { DiffAnalysis } from "./analyze-diff.js";
import {
  assessScope,
  createScopeDriftFinding,
  type AssessScopeInput,
} from "./scope-convergence.js";
import { foldRootCauses, type FoldRootCausesInput } from "./root-cause-folder.js";
import {
  packAmbiguousObligations,
  type ObligationCandidate,
} from "./obligation-packer.js";
import type { BudgetsConfig } from "./trusted-config.js";

export type DiffBuckets = DiffAnalysis["diff_buckets"];
export type ReportCompleteness = Partial<EvaluationReport["data_completeness"]>;
export type ReportReasoningInput = Omit<AssessScopeInput, "buckets">
  & Pick<FoldRootCausesInput, "graph" | "queueEdges" | "hunks" | "foundations" | "preserve">
  & {
    goal?: string;
    candidates?: readonly ObligationCandidate[];
  };

export interface AssembleEvaluationReportRequest {
  snapshot: SnapshotBinding;
  records: readonly ExecutionRecord<unknown>[];
  diff?: Pick<DiffAnalysis, "diff_buckets" | "findings">;
  architecture?: Pick<ArchitectureAnalysis, "findings" | "not_measured" | "entrypoint_coverage">;
  ast?: Pick<AstQualityAnalysis, "not_measured">;
  findings?: readonly Finding[];
  detectorErrors?: readonly DetectorError[];
  notMeasured?: readonly string[];
  missing?: readonly string[];
  capturedAt?: string;
  telemetry?: EvaluationReport["telemetry"];
  completeness?: ReportCompleteness;
  mode?: EvaluationReport["mode"];
  requiredNodeIds?: readonly string[];
  reasoning?: ReportReasoningInput;
  budgets?: BudgetsConfig;
  ruleOverrides?: Readonly<Record<string, RuleOverride>>;
}

const BUCKET_KEYS = [
  "production_code",
  "behavioral_prose",
  "test_code",
  "spec_docs",
  "mechanical_caller_migration",
] as const;

function emptyBuckets(): DiffBuckets {
  return Object.fromEntries(BUCKET_KEYS.map((key) => [key, {
    files: 0,
    additions: 0,
    deletions: 0,
    net_additions: 0,
  }])) as DiffBuckets;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function summary(records: readonly ExecutionRecord<unknown>[]): EvaluationReport["verify_tree_summary"] {
  return {
    total_nodes: records.length,
    pruned_clean_nodes: records.filter((record) => record.state === "CLEAN").length,
    verified_fact_nodes: records.filter((record) => record.state === "VERIFIED_FACT").length,
    ambiguous_slice_nodes: records.filter((record) => record.state === "AMBIGUOUS_SLICE").length,
  };
}

function guidance(status: AnalysisStatus): EvaluationReport["guidance"] {
  if (status === "input_error") {
    return {
      recommended_route: "fix_input_source",
      summary: "Required input or detector evidence is incomplete; this is not a clean verification.",
      cli_followup: "seg preflight --format json",
    };
  }
  if (status === "entropy_detected") {
    return {
      recommended_route: "emit_review_comment",
      summary: "Deterministic findings are present; review evidence before treating the change as converged.",
    };
  }
  if (status === "ambiguous_needs_host_llm") {
    return {
      recommended_route: "host_llm_adjudicate",
      summary: "Some slices were not measured or need semantic review; full verification is not claimed.",
    };
  }
  return {
    recommended_route: "no_action",
    summary: "All required verification surfaces were measured and no deterministic finding was reported.",
  };
}

export function assembleEvaluationReport(
  request: AssembleEvaluationReportRequest,
): EvaluationReport {
  const records = request.records.some((record) => record.node_id === "input_guard")
    ? [...request.records]
    : [{
        node_id: "input_guard",
        level: "L0" as const,
        state: "AMBIGUOUS_SLICE" as const,
        outcome: "insufficient" as const,
        findings: [],
        not_measured: ["input_guard_node_missing"],
      }, ...request.records];

  const snapshotMissing = [
    request.snapshot.config_base_oid === null ? "config_base_oid" : null,
    request.snapshot.diff_base_oid === null ? "diff_base_oid" : null,
    request.snapshot.target_content_oid === null ? "target_content_oid" : null,
  ].filter((value): value is string => value !== null);

  const detectorErrors = [...(request.detectorErrors ?? [])];
  for (const record of records) {
    if (record.outcome === "error" && record.error) {
      detectorErrors.push({ detector_id: record.node_id, message: record.error });
    }
  }
  const dedupedErrors = [...new Map(detectorErrors.map((error) =>
    [`${error.detector_id}\0${error.message}`, error])).values()];

  const requiredNodeIds = request.requiredNodeIds
    ?? ["input_guard", "diff_governance", "architecture_global"];
  const verifiedNodes = new Set(records
    .filter((record) => record.state === "VERIFIED_FACT")
    .map((record) => record.node_id));
  const requiredGaps = requiredNodeIds.flatMap((id) => {
    const gaps: string[] = [];
    if (!verifiedNodes.has(id)) gaps.push(`required_node_not_verified:${id}`);
    if (id === "diff_governance" && !request.diff) gaps.push("required_evidence_missing:diff_governance");
    if (id === "architecture_global" && !request.architecture) {
      gaps.push("required_evidence_missing:architecture_coverage");
    }
    return gaps;
  });

  const buckets = request.diff?.diff_buckets ?? emptyBuckets();
  const reasoning = request.reasoning;
  const overrides = request.ruleOverrides ?? {};
  const ruleEnabled = (ruleId: string) => overrides[ruleId]?.enabled !== false;
  const rawFindings = [
    ...(request.diff?.findings ?? []),
    ...(request.architecture?.findings ?? []),
    ...(request.findings ?? []),
  ].filter((finding) => ruleEnabled(finding.rule_id));
  const neverCutViolation = ruleEnabled("gov.never-cut-assertion-removed") && (
    reasoning?.neverCutViolation
    || rawFindings.some((finding) => finding.rule_id === "gov.never-cut-assertion-removed")
  );
  const assessment = assessScope({
    buckets,
    ...(reasoning ?? {}),
    neverCutViolation,
    budgets: request.budgets ?? reasoning?.budgets,
  });
  const scopeFinding = assessment.drift && ruleEnabled("budget.pr-scope-circuit-breaker")
    ? createScopeDriftFinding({
        revision: request.snapshot.target_content_oid
          ?? request.snapshot.diff_base_oid
          ?? "unresolved",
        assessment,
      })
    : undefined;
  const scopeCandidate: ObligationCandidate | undefined = assessment.drift ? {
    obligation_id: "OBL-PR-SCOPE",
    kind: "goal_drift",
    locators: ["diff:production_code"],
    slice: JSON.stringify({ diff_buckets: buckets, reasons: assessment.reasons }),
  } : undefined;
  const packedObligations = packAmbiguousObligations({
    goal: reasoning?.goal ?? request.snapshot.pr_goal_anchor ?? undefined,
    candidates: [
      ...(scopeCandidate ? [scopeCandidate] : []),
      ...(reasoning?.candidates ?? []),
    ],
  });

  const notMeasured = unique([
    ...requiredGaps,
    ...(request.notMeasured ?? []),
    ...(request.architecture?.not_measured ?? []),
    ...records.flatMap((record) => record.not_measured),
    ...packedObligations.not_measured,
  ]);
  const missing = unique([
    ...snapshotMissing,
    ...(request.missing ?? []),
    ...dedupedErrors.map((error) => `detector:${error.detector_id}`),
  ]);

  const findingsById = new Map<string, Finding>();
  for (const finding of [
    ...rawFindings,
    ...(scopeFinding ? [scopeFinding] : []),
  ]) {
    const override = overrides[finding.rule_id];
    findingsById.set(finding.finding_id, override?.enabled
      ? { ...finding, rule_lifecycle: override.lifecycle }
      : finding);
  }
  const orderedFindings = [...findingsById.values()].sort((left, right) =>
    left.finding_id.localeCompare(right.finding_id));
  const folded = foldRootCauses({
    findings: orderedFindings,
    records,
    ...(reasoning?.graph ? { graph: reasoning.graph } : {}),
    ...(reasoning?.queueEdges ? { queueEdges: reasoning.queueEdges } : {}),
    ...(reasoning?.hunks ? { hunks: reasoning.hunks } : {}),
    ...(reasoning?.foundations ? { foundations: reasoning.foundations } : {}),
    ...(reasoning?.preserve ? { preserve: reasoning.preserve } : {}),
  });

  const ratio = request.architecture?.entrypoint_coverage.ratio
    ?? request.completeness?.entrypoint_coverage_ratio
    ?? (requiredNodeIds.includes("architecture_global") ? 0 : 1);
  const completeness: EvaluationReport["data_completeness"] = {
    git_trees: snapshotMissing.length > 0 ? "partial" : "full",
    formal_graph: notMeasured.length > 0 || dedupedErrors.length > 0 ? "partial" : "full",
    lang_level_a: request.ast
      ? (request.ast.not_measured.length > 0 ? "partial" : "full")
      : "partial",
    lang_level_b: "off",
    open_pr_queue: "unavailable",
    native_receipts: "off",
    ...request.completeness,
    entrypoint_coverage_ratio: ratio,
    not_measured: notMeasured,
  };
  if (dedupedErrors.length > 0) completeness.formal_graph = "partial";
  if (snapshotMissing.length > 0) completeness.git_trees = "partial";

  const totals = summary(records);
  const incomplete = totals.ambiguous_slice_nodes > 0
    || notMeasured.length > 0
    || missing.length > 0
    || completeness.formal_graph !== "full"
    || completeness.git_trees !== "full"
    || completeness.lang_level_a !== "full"
    || completeness.lang_level_b === "partial"
    || completeness.open_pr_queue !== "full"
    || completeness.native_receipts === "partial"
    || completeness.native_receipts === "unavailable"
    || ratio < 1
    || packedObligations.obligations.length > 0
    || (request.architecture?.entrypoint_coverage.missing.length ?? 0) > 0;

  let analysisStatus: AnalysisStatus;
  if (snapshotMissing.length > 0 || dedupedErrors.length > 0 || request.missing?.length) {
    analysisStatus = "input_error";
  } else if (folded.findings.length > 0) {
    analysisStatus = "entropy_detected";
  } else if (incomplete) {
    analysisStatus = "ambiguous_needs_host_llm";
  } else {
    analysisStatus = "clean";
  }

  return {
    schema_version: "seg_evaluation_report_v1",
    engine_version: SEG_VERSION,
    bypass_contract: "non_blocking_exit_0",
    mode: request.mode ?? "shadow",
    analysis_status: analysisStatus,
    snapshot: {
      ...request.snapshot,
      ...(request.capturedAt ? { captured_at: request.capturedAt } : {}),
    },
    verify_tree_summary: totals,
    foundation_exemption_applied: assessment.exemption_applied,
    diff_buckets: buckets,
    data_completeness: completeness,
    missing,
    root_causes: folded.root_causes,
    findings: folded.findings,
    ambiguous_obligations: packedObligations.obligations,
    detector_errors: dedupedErrors,
    guidance: guidance(analysisStatus),
    ...(request.telemetry ? { telemetry: request.telemetry } : {}),
  };
}
