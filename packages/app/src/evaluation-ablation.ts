import type { CaseMetric } from "./evaluation-metrics.js";
import { THRESHOLDS } from "./evaluation-metrics.js";
import type { AblationCase, AblationReport, VariantMetrics } from "./evaluation-types.js";

function delta(left: number | null, right: number | null): number | null {
  return left === null || right === null ? null : right - left;
}

function caseFolding(item: CaseMetric): number | null {
  return item.expectedPairs === 0 ? null : item.correctPairs / item.expectedPairs;
}

function caseCitation(item: CaseMetric): number | null {
  return item.citationExpected === 0 ? null : item.citationValid / item.citationExpected;
}

export function compareVariants(
  m1: { metrics: VariantMetrics; cases: CaseMetric[] },
  m2: { metrics: VariantMetrics; cases: CaseMetric[] },
): AblationReport {
  const cases: AblationCase[] = m1.cases.map((before, index) => {
    const after = m2.cases[index]!;
    const foldingBefore = caseFolding(before);
    const foldingAfter = caseFolding(after);
    const citationBefore = caseCitation(before);
    const citationAfter = caseCitation(after);
    return {
      case_id: before.caseId,
      target_tp_delta: after.targetTp - before.targetTp,
      fp_delta: after.fp - before.fp,
      fn_delta: after.fn - before.fn,
      folding_accuracy_delta: delta(foldingBefore, foldingAfter),
      wrong_merges_delta: after.wrongMerges - before.wrongMerges,
      preserve_missed_delta: after.preserveMissed - before.preserveMissed,
      preserve_erased_delta: after.preserveErased - before.preserveErased,
      citation_valid_delta: after.citationValid - before.citationValid,
      latency_p95_input_ms: { m1: before.totalMs, m2: after.totalMs },
      token_total_delta: delta(before.tokens, after.tokens),
    };
  });
  const newFps = cases.reduce((sum, item) => sum + Math.max(item.fp_delta, 0), 0);
  const reducedFps = cases.reduce((sum, item) => sum + Math.max(-item.fp_delta, 0), 0);
  const targetGain = delta(m1.metrics.overall.target_recall, m2.metrics.overall.target_recall);
  const targetTpGain = m2.metrics.overall.target_tp - m1.metrics.overall.target_tp;
  const fpDelta = m2.metrics.overall.fp - m1.metrics.overall.fp;
  const netGain = targetTpGain - fpDelta;
  const p95Delta = delta(m1.metrics.latency_ms.p95, m2.metrics.latency_ms.p95);
  const performanceAcceptable = m1.metrics.latency_ms.p95 !== null
    && m2.metrics.latency_ms.p95 !== null
    && m2.metrics.latency_ms.p95 <= m1.metrics.latency_ms.p95 * THRESHOLDS.p95_max_regression_ratio;
  const channel2 = m2.metrics.thresholds.channel_2;
  const rulesPass = Object.values(channel2.rules).every((rule) =>
    rule.finding_precision.status === "pass"
    && rule.pr_precision.status === "pass"
    && rule.fpr.status === "pass");
  const fpAcceptable = channel2.finding_precision.status === "pass"
    && channel2.pr_precision.status === "pass"
    && channel2.fpr.status === "pass"
    && channel2.fpr_upper_bound.status === "pass"
    && rulesPass
    && m2.metrics.hard_negative_failures === 0
    && m2.metrics.obligation_overflows === 0;
  const preserve = m2.metrics.preserve;
  const preserveAcceptable = preserve.missed + preserve.erased === 0
    && preserve.missed <= m1.metrics.preserve.missed
    && preserve.erased <= m1.metrics.preserve.erased;
  const citationAcceptable = m2.metrics.citations.expected === 0
    || (m2.metrics.citations.physical_validity === 1
      && m2.metrics.citations.physically_valid >= m1.metrics.citations.physically_valid);
  const foldingAcceptable = m2.metrics.root_causes.expected_pairs === 0
    || (channel2RulesFoldingPass(m2.metrics)
      && m2.metrics.root_causes.wrong_merges <= m1.metrics.root_causes.wrong_merges);
  const gates = {
    positive_target_recall: {
      acceptable: targetGain !== null && targetGain > 0,
      detail: "target_recall_gain must be > 0 and both denominators must exist",
    },
    positive_net_gain: {
      acceptable: netGain > 0,
      detail: "net_gain=target_tp_gain-(m2_fp-m1_fp) must be > 0",
    },
    fp_and_hard_negative_regression: {
      acceptable: fpAcceptable,
      detail: "M2 channel-2 point and zero-event upper bounds, per-rule PR/FPR, hard negatives and obligations must pass",
    },
    preserve: {
      acceptable: preserveAcceptable,
      detail: "M2 missed/erased must be zero and must not increase over M1",
    },
    citations: {
      acceptable: citationAcceptable,
      detail: "M2 citation physical validity must be 1.0 when citations are measured",
    },
    folding: {
      acceptable: foldingAcceptable,
      detail: "folding >=0.85 for comment pilot and wrong merges must not increase when relationships are measured",
    },
    performance: {
      acceptable: performanceAcceptable,
      detail: "M2 P95 total_ms must be <=1.10*M1 and both P95 values must be reported",
    },
  };
  const promote = Object.values(gates).every((gate) => gate.acceptable);
  const decision = promote ? "promote_candidate" : "no_net_gain";
  const recommendation = promote
    ? "candidate_only_keep_level_b_off_until_external_evidence_and_human_review"
    : "disable_or_keep_off";
  return {
    cases,
    target_recall_gain: targetGain,
    target_tp_gain: targetTpGain,
    new_false_positives: newFps,
    reduced_false_positives: reducedFps,
    folding_accuracy_delta: delta(m1.metrics.root_causes.folding_accuracy, m2.metrics.root_causes.folding_accuracy),
    wrong_merges_delta: m2.metrics.root_causes.wrong_merges - m1.metrics.root_causes.wrong_merges,
    preserve_missed_delta: preserve.missed - m1.metrics.preserve.missed,
    preserve_erased_delta: preserve.erased - m1.metrics.preserve.erased,
    citation_physical_validity_delta: delta(
      m1.metrics.citations.physical_validity,
      m2.metrics.citations.physical_validity,
    ),
    p50_latency_delta_ms: delta(m1.metrics.latency_ms.p50, m2.metrics.latency_ms.p50),
    p95_latency_delta_ms: p95Delta,
    token_total_delta: delta(m1.metrics.tokens.total, m2.metrics.tokens.total),
    token_per_pr_delta: delta(m1.metrics.tokens.per_pr, m2.metrics.tokens.per_pr),
    net_gain: netGain,
    performance_acceptable: performanceAcceptable,
    gates,
    decision,
    recommendation,
  };
}

function channel2RulesFoldingPass(metrics: VariantMetrics): boolean {
  return metrics.thresholds.channel_3.folding_pilot.status === "pass";
}
