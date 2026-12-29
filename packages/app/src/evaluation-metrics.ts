import type { NormalizedLabels } from "./evaluation-manifest.js";
import type { NormalizedPrediction } from "./evaluation-predictions.js";
import { evaluatePreserve, evaluateRoots } from "./evaluation-roots.js";
import type {
  FprMetrics, OverallMetrics, ThresholdStatus, VariantMetrics,
} from "./evaluation-types.js";
import { percentile, ratio } from "./evaluation-util.js";
import { binomialFprUpperBound } from "./binomial-fpr.js";

export const OBLIGATION_LIMIT_BYTES = 10 * 1024;
export const FPR_ZERO_EVENT_MIN_N = 59;

export const THRESHOLDS = {
  finding_precision: 0.92,
  pr_precision: 0.90,
  fpr: 0.05,
  folding_pilot: 0.85,
  folding_full: 0.90,
  citation_validity: 1,
  preserve_loss: 0,
  p95_max_regression_ratio: 1.10,
};

export const EVALUATION_THRESHOLDS = {
  ...THRESHOLDS,
  fpr_zero_event_min_n: FPR_ZERO_EVENT_MIN_N,
  obligation_limit_bytes: OBLIGATION_LIMIT_BYTES,
};

export const METRIC_DEFINITIONS: Record<string, string> = {
  tp_fp_fn: "A TP matches one unique expected truth_id with the same rule; unmatched findings are FP and unmatched expected truths are FN.",
  pr_precision: "PR TP: case with >=1 TP; PR FP: case with >=1 FP; PR precision=pr_tp/(pr_tp+pr_fp). Mixed cases can contribute both.",
  fpr: "FPR denominator is explicit negative_pr cases (or negative_rules per rule); numerator is those cases with >=1 FP finding. No implicit negative denominator.",
  fpr_upper_bound: "One-sided 95% Clopper-Pearson upper bound from observed negative-PR events; null when n=0.",
  folding_accuracy: "Within expected root groups, expected symptom pairs correctly co-located in one predicted root group / all expected within-group pairs.",
  wrong_merges: "Predicted co-located symptom pairs whose expected group ids differ.",
  preserve: "Every expected preserve anchor without a result is missed; status erased counts separately; preserved results must reference known anchors.",
  citation: "physical_validity=physically valid cited anchors / expected citation ids; missing or false results are invalid.",
  net_gain: "target_tp_gain-(m2_total_fp-m1_total_fp); new/reduced FP are sums of positive/negative per-case fp deltas.",
  latency: "Nearest-rank P50/P95 over reported case total_ms values; missing timings are counted and never converted to zero.",
  tokens: "Sum of reported token_usage.total values; per_pr divides by manifest case count. Missing token usage is reported, not zero-filled.",
};

function emptyOverall(): OverallMetrics {
  return {
    tp: 0, fp: 0, fn: 0, precision: null, recall: null,
    target_tp: 0, target_fp: 0, target_fn: 0, target_recall: null,
    predicted_findings: 0,
  };
}

function finalOverall(value: OverallMetrics): OverallMetrics {
  return {
    ...value,
    precision: ratio(value.tp, value.tp + value.fp),
    recall: ratio(value.tp, value.tp + value.fn),
    target_recall: ratio(value.target_tp, value.target_tp + value.target_fn),
  };
}

function bump(target: OverallMetrics, field: "tp" | "fp" | "fn", isTarget: boolean): void {
  target[field] += 1;
  if (field === "tp" && isTarget) target.target_tp += 1;
  if (field === "fn" && isTarget) target.target_fn += 1;
  if (field === "fp") target.predicted_findings += 1;
  if (field === "fp" && isTarget) target.target_fp += 1;
}

export function zeroEventFprUpperBound(negativeCount: number): number | null {
  if (!Number.isInteger(negativeCount) || negativeCount <= 0) return null;
  return 1 - Math.pow(0.05, 1 / negativeCount);
}

function fpr(numerator: number, denominator: number): FprMetrics {
  return {
    numerator,
    denominator,
    value: ratio(numerator, denominator),
    zero_false_positive_prs: denominator - numerator,
    one_sided_95_upper_bound: binomialFprUpperBound(numerator, denominator),
    method: "one-sided 95% Clopper-Pearson; exact beta-binomial inversion",
  };
}

function threshold(
  observed: number | null,
  limit: number,
  comparison: ">=" | "<" | "<=",
  notMeasured = false,
): ThresholdStatus {
  if (observed === null) return {
    status: notMeasured ? "not_measured" : "insufficient_data", observed: null, threshold: limit,
  };
  const pass = comparison === ">=" ? observed >= limit : comparison === "<=" ? observed <= limit : observed < limit;
  return { status: pass ? "pass" : "fail", observed, threshold: limit };
}

export interface CaseMetric {
  caseId: string;
  tp: number;
  fp: number;
  fn: number;
  targetTp: number;
  expectedTarget: number;
  expectedPairs: number;
  correctPairs: number;
  wrongMerges: number;
  preserveMissed: number;
  preserveErased: number;
  citationExpected: number;
  citationValid: number;
  totalMs: number | null;
  tokens: number | null;
}

export function calculateMetrics(
  predictions: NormalizedPrediction[],
  labelsById: Map<string, NormalizedLabels>,
): { metrics: VariantMetrics; cases: CaseMetric[] } {
  const overall = emptyOverall();
  const rules = new Map<string, OverallMetrics>();
  let prTp = 0;
  let prFp = 0;
  let prFn = 0;
  let negativeCount = 0;
  let negativeFp = 0;
  const ruleNegative = new Map<string, { denominator: number; numerator: number }>();
  const rulePr = new Map<string, { tp: number; fp: number }>();
  let expectedPairs = 0;
  let correctPairs = 0;
  let wrongMerges = 0;
  let preserveExpected = 0;
  let preserved = 0;
  let preserveMissed = 0;
  let preserveErased = 0;
  let citationExpected = 0;
  let citationValid = 0;
  let obligationOverflows = 0;
  let hardNegativeFailures = 0;
  let errorCount = 0;
  const timings: number[] = [];
  const tokens: number[] = [];
  const cases: CaseMetric[] = [];

  for (const prediction of predictions) {
    const labels = labelsById.get(prediction.caseId)!;
    const truth = new Map(labels.expected.map((item) => [item.truthId, item]));
    const matched = new Set<string>();
    const caseOverall = emptyOverall();
    const caseRuleTp = new Map<string, number>();
    const caseRuleFp = new Map<string, number>();
    const ensureRule = (rule: string) => {
      if (!rules.has(rule)) rules.set(rule, emptyOverall());
      return rules.get(rule)!;
    };
    for (const item of labels.expected) ensureRule(item.ruleId);
    for (const finding of prediction.findings) ensureRule(finding.ruleId);
    for (const finding of prediction.findings) {
      const expected = finding.truthId ? truth.get(finding.truthId) : undefined;
      const isTp = Boolean(expected && !matched.has(finding.truthId!) && expected.ruleId === finding.ruleId);
      const field = isTp ? "tp" : "fp";
      if (isTp) matched.add(finding.truthId!);
      const target = expected?.target ?? true;
      bump(overall, field, target);
      bump(caseOverall, field, target);
      bump(ensureRule(finding.ruleId), field, target);
      if (field === "tp") caseRuleTp.set(finding.ruleId, (caseRuleTp.get(finding.ruleId) ?? 0) + 1);
      else caseRuleFp.set(finding.ruleId, (caseRuleFp.get(finding.ruleId) ?? 0) + 1);
    }
    for (const expected of labels.expected) {
      if (matched.has(expected.truthId)) continue;
      bump(overall, "fn", expected.target);
      bump(caseOverall, "fn", expected.target);
      bump(ensureRule(expected.ruleId), "fn", expected.target);
    }
    if (caseOverall.tp > 0) prTp += 1;
    if (caseOverall.fp > 0) prFp += 1;
    if (labels.expected.length > 0 && caseOverall.tp === 0) prFn += 1;
    const expectedRules = new Set(labels.expected.map((item) => item.ruleId));
    const negativeRules = new Set(labels.negativeRules);
    for (const rule of rules.keys()) {
      const pr = rulePr.get(rule) ?? { tp: 0, fp: 0 };
      if ((caseRuleTp.get(rule) ?? 0) > 0) pr.tp += 1;
      if ((caseRuleFp.get(rule) ?? 0) > 0) pr.fp += 1;
      rulePr.set(rule, pr);
    }
    for (const rule of rules.keys()) {
      const isNegative = negativeRules.has(rule)
        || (labels.negativePr && !expectedRules.has(rule));
      if (!isNegative) continue;
      const counts = ruleNegative.get(rule) ?? { denominator: 0, numerator: 0 };
      counts.denominator += 1;
      if ((caseRuleFp.get(rule) ?? 0) > 0) counts.numerator += 1;
      ruleNegative.set(rule, counts);
    }
    if (labels.negativePr) {
      negativeCount += 1;
      if (caseOverall.fp > 0) negativeFp += 1;
    }
    const root = evaluateRoots(prediction, labels);
    expectedPairs += root.expectedPairs;
    correctPairs += root.correctPairs;
    wrongMerges += root.wrongMerges;
    const preserve = evaluatePreserve(prediction, labels);
    preserveExpected += labels.preserve.length;
    preserved += preserve.preserved;
    preserveMissed += preserve.missed;
    preserveErased += preserve.erased;
    citationExpected += labels.citations.length;
    const validCitations = labels.citations.filter((id) => prediction.citations.get(id) === true).length;
    citationValid += validCitations;
    if (prediction.ambiguousBytes > OBLIGATION_LIMIT_BYTES) obligationOverflows += 1;
    if (labels.hardNegative && (caseOverall.fp > 0 || preserve.missed + preserve.erased > 0 || root.wrongMerges > 0)) {
      hardNegativeFailures += 1;
    }
    errorCount += prediction.errorCount;
    if (prediction.totalMs !== null) timings.push(prediction.totalMs);
    if (prediction.tokens !== null) tokens.push(prediction.tokens);
    cases.push({
      caseId: prediction.caseId, tp: caseOverall.tp, fp: caseOverall.fp, fn: caseOverall.fn,
      targetTp: caseOverall.target_tp, expectedTarget: labels.expected.filter((item) => item.target).length,
      ...root, preserveMissed: preserve.missed, preserveErased: preserve.erased,
      citationExpected: labels.citations.length, citationValid: validCitations,
      totalMs: prediction.totalMs, tokens: prediction.tokens,
    });
  }

  const byRule = Object.fromEntries([...rules.entries()].map(([rule, value]) => [rule, finalOverall(value)]));
  const prPrecision = ratio(prTp, prTp + prFp);
  const fprMetrics = fpr(negativeFp, negativeCount);
  const folding = ratio(correctPairs, expectedPairs);
  const citationValidity = ratio(citationValid, citationExpected);
  const channel2Rules = Object.fromEntries(Object.entries(byRule).map(([rule, value]) => {
    const negative = ruleNegative.get(rule) ?? { denominator: 0, numerator: 0 };
    const pr = rulePr.get(rule) ?? { tp: 0, fp: 0 };
    return [rule, {
      finding_precision: threshold(value.precision, THRESHOLDS.finding_precision, ">="),
      pr_precision: threshold(ratio(pr.tp, pr.tp + pr.fp), THRESHOLDS.pr_precision, ">="),
      fpr: threshold(ratio(negative.numerator, negative.denominator), THRESHOLDS.fpr, "<"),
    }];
  }));
  const upper = fprMetrics.one_sided_95_upper_bound;
  const upperStatus: ThresholdStatus = upper === null
    ? { status: "insufficient_data", observed: null, threshold: 0.05 }
    : upper < 0.05 ? { status: "pass", observed: upper, threshold: 0.05 }
      : { status: fprMetrics.numerator === 0 && negativeCount < FPR_ZERO_EVENT_MIN_N ? "insufficient_data" : "fail", observed: upper, threshold: 0.05 };
  const metrics: VariantMetrics = {
    overall: finalOverall(overall), by_rule: byRule,
    pr: { tp: prTp, fp: prFp, fn: prFn, precision: prPrecision, negative_pr_count: negativeCount, false_positive_negative_prs: negativeFp },
    fpr: fprMetrics,
    root_causes: { expected_pairs: expectedPairs, correctly_folded_pairs: correctPairs, folding_accuracy: folding, wrong_merges: wrongMerges },
    preserve: { expected: preserveExpected, preserved, missed: preserveMissed, erased: preserveErased },
    citations: { expected: citationExpected, physically_valid: citationValid, invalid: citationExpected - citationValid, physical_validity: citationValidity },
    latency_ms: { samples: timings.length, missing_cases: predictions.length - timings.length, p50: percentile(timings, 0.5), p95: percentile(timings, 0.95) },
    tokens: { reported_cases: tokens.length, missing_cases: predictions.length - tokens.length, total: tokens.length ? tokens.reduce((a, b) => a + b, 0) : null, per_pr: tokens.length ? tokens.reduce((a, b) => a + b, 0) / predictions.length : null },
    obligation_overflows: obligationOverflows, hard_negative_failures: hardNegativeFailures, error_count: errorCount,
    thresholds: {
      channel_2: {
        finding_precision: threshold(metricsPrecision(overall), 0.92, ">="),
        pr_precision: threshold(prPrecision, 0.90, ">="),
        fpr: threshold(fprMetrics.value, 0.05, "<"), fpr_upper_bound: upperStatus, rules: channel2Rules,
      },
      channel_3: {
        folding_pilot: threshold(folding, 0.85, ">="), folding_full: threshold(folding, 0.90, ">="),
        preserve_zero_loss: preserveExpected === 0
          ? { status: "not_measured", observed: null, threshold: 0 }
          : threshold(preserveMissed + preserveErased, 0, "<="),
        citation_physical_validity: threshold(citationValidity, 1, ">=", citationExpected === 0),
      },
      obligations: { status: obligationOverflows === 0 ? "pass" : "fail", observed: obligationOverflows, threshold: 0 },
    },
  };
  return { metrics, cases };
}

function metricsPrecision(value: OverallMetrics): number | null {
  return ratio(value.tp, value.tp + value.fp);
}
