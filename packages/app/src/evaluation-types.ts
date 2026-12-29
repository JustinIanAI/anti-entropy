export interface EvaluationRequest {
  manifest: unknown;
  manifestRaw?: string | Uint8Array;
  labels?: unknown;
  labelsRaw?: string | Uint8Array;
  m1: unknown;
  m2: unknown;
}

export interface EvaluationHashes {
  raw_sha256: string | null;
  canonical_sha256: string;
  evaluation_order_hash: string;
  label_panel_hash: string;
  threshold_set_hash: string;
  threshold_set_pre_registered: boolean;
  raw_bytes_observed: boolean;
}

export interface OverallMetrics {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  target_tp: number;
  target_fp: number;
  target_fn: number;
  target_recall: number | null;
  predicted_findings: number;
}

export interface PrMetrics {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  negative_pr_count: number;
  false_positive_negative_prs: number;
}

export interface FprMetrics {
  numerator: number;
  denominator: number;
  value: number | null;
  zero_false_positive_prs: number;
  one_sided_95_upper_bound: number | null;
  method: string;
}

export interface RootMetrics {
  expected_pairs: number;
  correctly_folded_pairs: number;
  folding_accuracy: number | null;
  wrong_merges: number;
}

export interface PreserveMetrics {
  expected: number;
  preserved: number;
  missed: number;
  erased: number;
}

export interface CitationMetrics {
  expected: number;
  physically_valid: number;
  invalid: number;
  physical_validity: number | null;
}

export interface LatencyMetrics {
  samples: number;
  missing_cases: number;
  p50: number | null;
  p95: number | null;
}

export interface TokenMetrics {
  reported_cases: number;
  missing_cases: number;
  total: number | null;
  per_pr: number | null;
}

export interface ThresholdStatus {
  status: "pass" | "fail" | "insufficient_data" | "not_measured";
  observed: number | null;
  threshold: number | null;
}

export interface VariantMetrics {
  overall: OverallMetrics;
  by_rule: Record<string, OverallMetrics>;
  pr: PrMetrics;
  fpr: FprMetrics;
  root_causes: RootMetrics;
  preserve: PreserveMetrics;
  citations: CitationMetrics;
  latency_ms: LatencyMetrics;
  tokens: TokenMetrics;
  obligation_overflows: number;
  hard_negative_failures: number;
  error_count: number;
  thresholds: {
    channel_2: {
      finding_precision: ThresholdStatus;
      pr_precision: ThresholdStatus;
      fpr: ThresholdStatus;
      fpr_upper_bound: ThresholdStatus;
      rules: Record<string, {
        finding_precision: ThresholdStatus;
        pr_precision: ThresholdStatus;
        fpr: ThresholdStatus;
      }>;
    };
    channel_3: {
      folding_pilot: ThresholdStatus;
      folding_full: ThresholdStatus;
      preserve_zero_loss: ThresholdStatus;
      citation_physical_validity: ThresholdStatus;
    };
    obligations: ThresholdStatus;
  };
}

export interface AblationCase {
  case_id: string;
  target_tp_delta: number;
  fp_delta: number;
  fn_delta: number;
  folding_accuracy_delta: number | null;
  wrong_merges_delta: number;
  preserve_missed_delta: number;
  preserve_erased_delta: number;
  citation_valid_delta: number;
  latency_p95_input_ms: { m1: number | null; m2: number | null };
  token_total_delta: number | null;
  [key: string]: unknown;
}

export interface AblationReport {
  cases: AblationCase[];
  target_recall_gain: number | null;
  target_tp_gain: number;
  new_false_positives: number;
  reduced_false_positives: number;
  folding_accuracy_delta: number | null;
  wrong_merges_delta: number;
  preserve_missed_delta: number;
  preserve_erased_delta: number;
  citation_physical_validity_delta: number | null;
  p50_latency_delta_ms: number | null;
  p95_latency_delta_ms: number | null;
  token_total_delta: number | null;
  token_per_pr_delta: number | null;
  net_gain: number;
  performance_acceptable: boolean;
  gates: Record<string, { acceptable: boolean; detail: string }>;
  decision: "promote_candidate" | "no_net_gain";
  recommendation: string;
}

export interface BenchmarkReport {
  status: "ok";
  schema_version: "seg_evaluation_report_v1";
  benchmark_id: string;
  evidence_class: "external_blind" | "synthetic_self_test";
  manifest: EvaluationHashes;
  engine_revisions: { m1: string; m2: string };
  evaluation_order: string[];
  metrics: { m1: VariantMetrics; m2: VariantMetrics };
  ablation: AblationReport;
  thresholds: Record<string, number>;
  metric_definitions: Record<string, string>;
  external_evidence_status: "blocked" | "attested" | "non_final_calibration_only";
  rework_accounting: {
    evidence_mode: "historical_replay";
    actual_rework_avoided: 0;
    live_pilot_net_benefit: "unmeasured";
  };
  promotion_eligible: boolean;
  recommendation: string;
  level_b_auto_enable: false;
  level_b_default: "off";
  host_resident_zero_regression: {
    status: "blocked";
    reason: string;
    skill_bytes_used_as_quality_evidence: false;
  };
}
