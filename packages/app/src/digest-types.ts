import type { EvaluationReport } from "@seg/core";

export interface DigestBuildOptions {
  now?: string;
  asOf?: string;
  since?: string;
  minOccurrences?: number;
}

export interface DigestExclusion {
  repository?: string;
  pr_number?: number;
  head_oid?: string;
  target_content_oid?: string;
  captured_at?: string;
  reason:
    | "missing_pr_identity"
    | "missing_repository_identity"
    | "repository_mismatch"
    | "invalid_report_schema"
    | "invalid_report_semantics"
    | "input_error_report"
    | "critical_data_incomplete"
    | "missing_target_oid"
    | "invalid_report_timestamp"
    | "invalid_observed_at"
    | "future_snapshot"
    | "outside_since"
    | "duplicate_revision"
    | "superseded_revision"
    | "rule_not_promoted"
    | "missing_root_cause_evidence";
  detail?: string;
}

export interface DigestImpact {
  rules: string[];
  paths: string[];
  buckets: string[];
  severities: Record<string, number>;
  finding_count: number;
}

export interface DigestEvidence {
  evidence_id: string;
  group_key: string;
  repository: string;
  pr_number: number;
  head_oid?: string;
  target_content_oid: string;
  captured_at: string;
  root_cause_id: string;
  phenomenon_signature: string;
  canonical_target: string;
  playbook_id: string;
  category: string;
  severity: string;
  finding_ids: string[];
  finding_count: number;
  impact: DigestImpact;
}

export interface DigestBlueprint {
  canonical_target: string;
  strategy_summary: string;
  ordered_steps: string[];
  preserve: string[];
  formal_exit_assertions: string[];
  playbook_id: string;
  execution_mode: "blueprint_only/no code mutation/no ticket created";
}

export interface DigestGroup {
  digest_id: string;
  phenomenon_signature: string;
  canonical_target: string;
  playbook_id: string;
  category: string;
  status: "convergence_candidate" | "below_threshold";
  distinct_pr_count: number;
  pull_requests: string[];
  evidence_ids: string[];
  impact: DigestImpact;
  blueprint?: DigestBlueprint;
}

export interface ConvergenceDigest {
  schema_version: "seg_convergence_digest_v1";
  status: "ok" | "unavailable";
  reason?: "no_data" | "empty_queue" | "missing_report_evidence" | "no_eligible_entries";
  as_of: string;
  since?: string;
  since_cutoff?: string;
  min_occurrences_across_prs: number;
  digest_id?: string;
  groups: DigestGroup[];
  evidence: DigestEvidence[];
  exclusions: DigestExclusion[];
  markdown: string;
}

export interface EligibleDigestEntry {
  repository: string;
  prNumber: number;
  headOid?: string;
  targetOid: string;
  capturedAtMs: number;
  capturedAt: string;
  report: EvaluationReport;
}
