import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { stableStringify } from "@seg/core";
import {
  evaluateBenchmark,
  zeroEventFprUpperBound,
  type EvaluationRequest,
} from "@seg/app";

const REVISIONS = { m1: "m1-revision", m2: "m2-revision" };
const AS_OF = "2026-12-29T00:00:00.000Z";

function sha256(value: unknown): string {
  const text = typeof value === "string" ? value : stableStringify(value);
  return createHash("sha256").update(text).digest("hex");
}

function positiveLabels() {
  return {
    negative_pr: false,
    expected_findings: [
      { truth_id: "t1", rule_id: "rule.a", symptom_id: "s1", target: true },
      { truth_id: "t2", rule_id: "rule.a", symptom_id: "s2", target: true },
    ],
    expected_root_groups: [["s1", "s2"]],
    preserve_anchors: ["keep-1"],
    citation_ids: ["cite-1"],
    hard_negative: false,
  };
}

function negativeLabels() {
  return {
    negative_pr: true,
    expected_findings: [],
    expected_root_groups: [],
    preserve_anchors: [],
    citation_ids: [],
    hard_negative: true,
  };
}

type CaseSpec = { case_id: string; labels?: unknown; labels_ref?: string };

function makeManifest(cases: CaseSpec[], overrides: Record<string, unknown> = {}) {
  const evaluationOrder = cases.map((item) => item.case_id);
  const panel = cases.map((item) => ({
    case_id: item.case_id,
    ...(item.labels === undefined ? {} : { labels: item.labels }),
    ...(item.labels_ref === undefined ? {} : { labels_ref: item.labels_ref }),
  }));
  return {
    schema_version: "seg_evaluation_manifest_v1",
    benchmark_id: "offline-unit-benchmark",
    evidence_class: "synthetic_self_test",
    cases: panel,
    label_panel_hash: sha256(panel.map((item) => ({
      case_id: item.case_id,
      labels: item.labels,
    }))),
    evaluation_order: evaluationOrder,
    engine_revisions: { ...REVISIONS },
    createdAt: AS_OF,
    ...overrides,
  };
}

function finding(
  findingId: string,
  truthId: string | null,
  rootCauseId?: string,
) {
  return {
    finding_id: findingId,
    rule_id: "rule.a",
    symptom_ids: [findingId === "f1" ? "s1" : "s2"],
    ...(truthId === null ? {} : { truth_id: truthId }),
    ...(rootCauseId === undefined ? {} : { root_cause_id: rootCauseId }),
  };
}

function prediction(caseId: string, overrides: Record<string, unknown> = {}) {
  return {
    case_id: caseId,
    findings: [],
    root_cause_groups: [],
    preserve: [],
    citations: [],
    ambiguous_bytes: 0,
    errors: [],
    timings: { total_ms: 10 },
    token_usage: { total: 10 },
    ...overrides,
  };
}

function positivePrediction(variant: "m1" | "m2", caseId = "c1") {
  return prediction(caseId, {
    findings: variant === "m1"
      ? [finding("f1", "t1", "rc1")]
      : [finding("f1", "t1", "rc1"), finding("f2", "t2", "rc1")],
    root_cause_groups: [{ root_cause_id: "rc1", symptom_ids: ["s1", "s2"] }],
    preserve: [{ anchor_id: "keep-1", status: "preserved" }],
    citations: [{ citation_id: "cite-1", physical_valid: true }],
    timings: { total_ms: variant === "m1" ? 10 : 12 },
    token_usage: { total: variant === "m1" ? 100 : 120 },
  });
}

function negativePrediction(caseId: string) {
  return prediction(caseId);
}

function bundle(variant: "m1" | "m2", predictions: unknown[], revision = REVISIONS[variant]) {
  return {
    schema_version: "seg_prediction_bundle_v1",
    variant,
    engine_revision: revision,
    predictions,
  };
}

function request(
  manifest: ReturnType<typeof makeManifest>,
  m1: unknown[],
  m2: unknown[],
): EvaluationRequest {
  const raw = JSON.stringify(manifest, null, 2);
  return {
    manifest,
    manifestRaw: raw,
    m1: bundle("m1", m1),
    m2: bundle("m2", m2),
  };
}

function largeNegativeManifest() {
  const cases: CaseSpec[] = [
    { case_id: "c1", labels: positiveLabels() },
    ...Array.from({ length: 59 }, (_, index) => ({
      case_id: `negative-${String(index + 1).padStart(2, "0")}`,
      labels: negativeLabels(),
    })),
  ];
  return makeManifest(cases);
}

function largePredictions(variant: "m1" | "m2") {
  return [
    positivePrediction(variant),
    ...Array.from({ length: 59 }, (_, index) => negativePrediction(
      `negative-${String(index + 1).padStart(2, "0")}`,
    )),
  ];
}

describe("evaluateBenchmark metrics and frozen evidence", () => {
  it("computes per-rule/overall matching, PR, folding, preserve, citation and percentile metrics", () => {
    const manifest = makeManifest([
      { case_id: "c1", labels: positiveLabels() },
      { case_id: "c2", labels: negativeLabels() },
    ]);
    const result = evaluateBenchmark(request(
      manifest,
      [positivePrediction("m1"), negativePrediction("c2")],
      [positivePrediction("m2"), negativePrediction("c2")],
    ));

    expect(result.manifest).toMatchObject({
      raw_sha256: sha256(JSON.stringify(manifest, null, 2)),
      canonical_sha256: sha256(manifest),
      evaluation_order_hash: sha256(manifest.evaluation_order),
    });
    expect(result.engine_revisions).toEqual(REVISIONS);
    expect(result.metrics.m2.overall).toMatchObject({
      tp: 2,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
      target_tp: 2,
      target_fn: 0,
      target_recall: 1,
    });
    expect(result.metrics.m2.by_rule["rule.a"]).toMatchObject({ tp: 2, fp: 0, fn: 0 });
    expect(result.metrics.m2.pr).toMatchObject({
      tp: 1,
      fp: 0,
      fn: 0,
      precision: 1,
      negative_pr_count: 1,
    });
    expect(result.metrics.m2.fpr).toMatchObject({
      numerator: 0,
      denominator: 1,
      value: 0,
      zero_false_positive_prs: 1,
    });
    expect(result.metrics.m2.root_causes).toMatchObject({
      expected_pairs: 1,
      correctly_folded_pairs: 1,
      folding_accuracy: 1,
      wrong_merges: 0,
    });
    expect(result.metrics.m2.preserve).toMatchObject({ missed: 0, erased: 0 });
    expect(result.metrics.m2.citations).toMatchObject({
      expected: 1,
      physically_valid: 1,
      physical_validity: 1,
    });
    expect(result.metrics.m2.latency_ms).toMatchObject({ p50: 10, p95: 12 });
    expect(result.metrics.m2.tokens).toMatchObject({ total: 130, per_pr: 65 });
    expect(result.metric_definitions.fpr).toContain("negative_pr");
    expect(result.level_b_auto_enable).toBe(false);
    expect(result.host_resident_zero_regression.status).toBe("blocked");
  });

  it("counts unmatched findings as FP and unmatched expected truths as FN without zero-fill", () => {
    const labels = { ...positiveLabels(), expected_findings: positiveLabels().expected_findings };
    const manifest = makeManifest([{ case_id: "c1", labels }]);
    const m1 = [prediction("c1", {
      findings: [finding("f1", "t1"), finding("fx", null)],
    })];
    const result = evaluateBenchmark(request(manifest, m1, m1));
    expect(result.metrics.m1.overall).toMatchObject({ tp: 1, fp: 1, fn: 1 });
    expect(result.metrics.m1.overall.precision).toBe(0.5);
    expect(result.metrics.m1.overall.recall).toBe(0.5);
  });

  it("computes zero-event one-sided 95% FPR upper bound and refuses small-sample guarantee", () => {
    expect(zeroEventFprUpperBound(59)).toBeCloseTo(1 - Math.pow(0.05, 1 / 59), 12);
    expect(zeroEventFprUpperBound(59)).toBeLessThan(0.05);
    expect(zeroEventFprUpperBound(0)).toBeNull();
    const manifest = makeManifest([{ case_id: "n1", labels: negativeLabels() }]);
    const empty = [negativePrediction("n1")];
    const result = evaluateBenchmark(request(manifest, empty, empty));
    expect(result.metrics.m1.fpr.one_sided_95_upper_bound).toBe(0.95);
    expect(result.metrics.m1.thresholds.channel_2.fpr_upper_bound.status).toBe("insufficient_data");
  });

  it("accepts explicit finding-to-truth matches and counts obligation/error evidence", () => {
    const manifest = makeManifest([{ case_id: "c1", labels: positiveLabels() }]);
    const predictionWithMatches = positivePrediction("m2");
    for (const item of predictionWithMatches.findings) delete item.truth_id;
    predictionWithMatches.matches = predictionWithMatches.findings.map((item, index) => ({
      finding_id: item.finding_id,
      truth_id: index === 0 ? "t1" : "t2",
    }));
    predictionWithMatches.ambiguous_bytes = 10 * 1024 + 1;
    predictionWithMatches.errors = ["parser-degraded"];
    const result = evaluateBenchmark(request(manifest, [predictionWithMatches], [predictionWithMatches]));
    expect(result.metrics.m1.overall).toMatchObject({ tp: 2, fp: 0, fn: 0 });
    expect(result.metrics.m1.obligation_overflows).toBe(1);
    expect(result.metrics.m1.error_count).toBe(1);
    expect(result.metrics.m1.thresholds.obligations.status).toBe("fail");
  });

  it("accepts a matching per-case engine revision but rejects a different one", () => {
    const manifest = makeManifest([{ case_id: "c1", labels: positiveLabels() }]);
    const valid = positivePrediction("m1");
    valid.engine_revision = REVISIONS.m1;
    const validM2 = positivePrediction("m2");
    validM2.engine_revision = REVISIONS.m2;
    const accepted = evaluateBenchmark(request(manifest, [valid], [validM2]));
    expect(accepted.status).toBe("ok");
    valid.engine_revision = "other";
    expect(() => evaluateBenchmark(request(manifest, [valid], [validM2])))
      .toThrow("engine_revision_mismatch");
  });

  it("hashes external labels without echoing their contents", () => {
    const labels = {
      "case-secret": {
        ...negativeLabels(),
        secret_truth_marker: "do-not-output-this-label",
      },
    };
    const panel = [{ case_id: "case-secret", labels: labels["case-secret"] }];
    const manifest = makeManifest(
      [{ case_id: "case-secret", labels_ref: "labels.json" }],
      { evidence_class: "external_blind" },
    );
    manifest.label_panel_hash = sha256(panel);
    const raw = JSON.stringify(manifest);
    const result = evaluateBenchmark({
      manifest,
      manifestRaw: raw,
      labels,
      m1: bundle("m1", [negativePrediction("case-secret")]),
      m2: bundle("m2", [negativePrediction("case-secret")]),
    });
    expect(result.manifest.label_panel_hash).toBe(manifest.label_panel_hash);
    expect(JSON.stringify(result)).not.toContain("do-not-output-this-label");
    expect(JSON.stringify(result)).not.toContain("secret_truth_marker");
  });
});

describe("evaluateBenchmark fail-closed prediction and manifest validation", () => {
  const manifest = makeManifest([
    { case_id: "c1", labels: positiveLabels() },
    { case_id: "c2", labels: negativeLabels() },
  ]);
  const m1 = [positivePrediction("m1"), negativePrediction("c2")];
  const m2 = [positivePrediction("m2"), negativePrediction("c2")];

  it.each([
    ["missing_prediction", (request: EvaluationRequest) => {
      (request.m1 as { predictions: unknown[] }).predictions.pop();
    }],
    ["duplicate_case", (request: EvaluationRequest) => {
      const predictions = (request.m1 as { predictions: unknown[] }).predictions;
      predictions.push({ ...predictions[0] });
    }],
    ["prediction_order_mismatch", (request: EvaluationRequest) => {
      const predictions = (request.m1 as { predictions: unknown[] }).predictions;
      predictions.reverse();
    }],
    ["unknown_case", (request: EvaluationRequest) => {
      Object.assign((request.m1 as { predictions: unknown[] }).predictions[0] as object, { case_id: "unknown" });
    }],
    ["duplicate_finding", (request: EvaluationRequest) => {
      const item = (request.m1 as { predictions: Array<{ findings: unknown[] }> }).predictions[0]!;
      item.findings.push(item.findings[0]);
    }],
    ["dangling_root_reference", (request: EvaluationRequest) => {
      const item = (request.m1 as { predictions: Array<{ findings: unknown[] }> }).predictions[0]!;
      Object.assign(item.findings[0] as object, { root_cause_id: "missing-root" });
    }],
    ["dangling_preserve_reference", (request: EvaluationRequest) => {
      const item = (request.m1 as { predictions: Array<{ preserve: unknown[] }> }).predictions[0]!;
      item.preserve = [{ anchor_id: "missing-anchor", status: "preserved" }];
    }],
    ["dangling_citation_reference", (request: EvaluationRequest) => {
      const item = (request.m1 as { predictions: Array<{ citations: unknown[] }> }).predictions[0]!;
      item.citations = [{ citation_id: "missing-cite", physical_valid: true }];
    }],
    ["negative_timing", (request: EvaluationRequest) => {
      const item = (request.m1 as { predictions: Array<{ timings: unknown }> }).predictions[0]!;
      item.timings = { total_ms: -1 };
    }],
    ["negative_tokens", (request: EvaluationRequest) => {
      const item = (request.m1 as { predictions: Array<{ token_usage: unknown }> }).predictions[0]!;
      item.token_usage = { total: -1 };
    }],
    ["engine_revision_mismatch", (request: EvaluationRequest) => {
      (request.m1 as { engine_revision: string }).engine_revision = "wrong-revision";
    }],
  ])("fails closed with %s", (code, mutate) => {
    const input = request(manifest, structuredClone(m1), structuredClone(m2));
    mutate(input);
    expect(() => evaluateBenchmark(input)).toThrow(code);
  });

  it("rejects label hash mismatch and semantic raw/manifest mismatch", () => {
    const badHash = structuredClone(manifest);
    badHash.label_panel_hash = "0".repeat(64);
    expect(() => evaluateBenchmark(request(badHash, m1, m2))).toThrow("label_panel_hash_mismatch");
    const input = request(manifest, m1, m2);
    input.manifestRaw = JSON.stringify({ ...manifest, benchmark_id: "different" });
    expect(() => evaluateBenchmark(input)).toThrow("manifest_raw_mismatch");
  });

  it("rejects inline labels for external blind evidence", () => {
    const external = makeManifest(
      [{ case_id: "c2", labels: negativeLabels() }],
      { evidence_class: "external_blind" },
    );
    const empty = [negativePrediction("c2")];
    expect(() => evaluateBenchmark(request(external, empty, empty)))
      .toThrow("external_labels_required");
  });
});

describe("evaluateBenchmark paired ablation", () => {
  it("reports per-case deltas and promotes only a positive net target gain with acceptable gates", () => {
    const manifest = largeNegativeManifest();
    const result = evaluateBenchmark(request(
      manifest,
      largePredictions("m1"),
      largePredictions("m2"),
    ));
    expect(result.ablation.cases).toHaveLength(60);
    expect(result.ablation).toMatchObject({
      target_recall_gain: 0.5,
      target_tp_gain: 1,
      new_false_positives: 0,
      reduced_false_positives: 0,
      folding_accuracy_delta: 0,
      preserve_missed_delta: 0,
      preserve_erased_delta: 0,
      citation_physical_validity_delta: 0,
      token_total_delta: 20,
      net_gain: 1,
      decision: "promote_candidate",
    });
    expect(result.promotion_eligible).toBe(false);
    expect(result.external_evidence_status).toBe("blocked");
    expect(result.recommendation).toContain("keep");
    expect(JSON.stringify(result)).not.toContain('"promotion_eligible":true');
  });

  it("returns no_net_gain and disable_or_keep_off when M2 has no target gain", () => {
    const manifest = largeNegativeManifest();
    const result = evaluateBenchmark(request(
      manifest,
      largePredictions("m1"),
      largePredictions("m1"),
    ));
    expect(result.ablation.target_recall_gain).toBe(0);
    expect(result.ablation.net_gain).toBe(0);
    expect(result.ablation.decision).toBe("no_net_gain");
    expect(result.ablation.recommendation).toBe("disable_or_keep_off");
  });

  it("counts new FP and blocks promotion despite target gain", () => {
    const manifest = largeNegativeManifest();
    const m2 = largePredictions("m2");
    m2[1] = prediction("negative-01", { findings: [finding("new-fp", null)] });
    const result = evaluateBenchmark(request(
      manifest,
      largePredictions("m1"),
      m2,
    ));
    expect(result.ablation).toMatchObject({
      new_false_positives: 1,
      reduced_false_positives: 0,
      net_gain: 0,
      decision: "no_net_gain",
    });
    expect(result.metrics.m2.hard_negative_failures).toBe(1);
  });

  it("blocks promotion for unacceptable P95 latency regression", () => {
    const manifest = largeNegativeManifest();
    const m2 = largePredictions("m2").map((item) => ({
      ...item,
      timings: { total_ms: 100 },
    }));
    const result = evaluateBenchmark(request(
      manifest,
      largePredictions("m1"),
      m2,
    ));
    expect(result.ablation.performance_acceptable).toBe(false);
    expect(result.ablation.decision).toBe("no_net_gain");
  });

  it("marks attested external holdout separately from synthetic self-test", () => {
    const cases = [{ case_id: "n1", labels_ref: "labels.json" }];
    const labels = { n1: negativeLabels() };
    const panel = [{ case_id: "n1", labels: labels.n1 }];
    const manifest = makeManifest(cases, {
      evidence_class: "external_blind",
      independent_holdout: true,
      annotation_development_separated: true,
      blind_judge: true,
    });
    manifest.label_panel_hash = sha256(panel);
    const empty = [negativePrediction("n1")];
    const result = evaluateBenchmark({
      manifest,
      manifestRaw: JSON.stringify(manifest),
      labels,
      m1: bundle("m1", empty),
      m2: bundle("m2", empty),
    });
    expect(result.external_evidence_status).toBe("attested");
    expect(result.promotion_eligible).toBe(false);
    expect(result.host_resident_zero_regression.status).toBe("blocked");
  });
});
