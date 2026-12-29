import { compareVariants } from "./evaluation-ablation.js";
import { validateManifest } from "./evaluation-manifest.js";
import { calculateMetrics, EVALUATION_THRESHOLDS, METRIC_DEFINITIONS } from "./evaluation-metrics.js";
import { validatePredictions } from "./evaluation-predictions.js";
import type { BenchmarkReport, EvaluationRequest } from "./evaluation-types.js";

export function evaluateBenchmark(request: EvaluationRequest): BenchmarkReport {
  const manifest = validateManifest(
    request.manifest,
    request.manifestRaw,
    request.labels,
    request.labelsRaw,
  );
  const m1Predictions = validatePredictions(
    request.m1,
    "m1",
    manifest.revisions.m1,
    manifest.order,
    manifest.labels,
  );
  const m2Predictions = validatePredictions(
    request.m2,
    "m2",
    manifest.revisions.m2,
    manifest.order,
    manifest.labels,
  );
  const m1 = calculateMetrics(m1Predictions, manifest.labels);
  const m2 = calculateMetrics(m2Predictions, manifest.labels);
  const ablation = compareVariants(m1, m2);
  const externalAttested = manifest.externalEvidenceStatus === "attested";
  const promotionEligible = ablation.decision === "promote_candidate" && externalAttested;
  return {
    status: "ok",
    schema_version: "seg_evaluation_report_v1",
    benchmark_id: manifest.benchmarkId,
    evidence_class: manifest.evidenceClass,
    manifest: manifest.hashes,
    engine_revisions: manifest.revisions,
    evaluation_order: manifest.order,
    metrics: { m1: m1.metrics, m2: m2.metrics },
    ablation,
    thresholds: { ...EVALUATION_THRESHOLDS },
    metric_definitions: METRIC_DEFINITIONS,
    external_evidence_status: manifest.externalEvidenceStatus,
    rework_accounting: {
      evidence_mode: "historical_replay",
      actual_rework_avoided: 0,
      live_pilot_net_benefit: "unmeasured",
    },
    promotion_eligible: promotionEligible,
    recommendation: ablation.decision === "promote_candidate" && !externalAttested
      ? "keep_level_b_off_external_independent_blind_evidence_blocked"
      : ablation.recommendation,
    level_b_auto_enable: false,
    level_b_default: "off",
    host_resident_zero_regression: {
      status: "blocked",
      reason: "requires an external host blind paired comparison; the 293-byte skill size is not quality evidence",
      skill_bytes_used_as_quality_evidence: false,
    },
  };
}
