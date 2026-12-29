export const NODE_STATES = ["CLEAN", "VERIFIED_FACT", "AMBIGUOUS_SLICE"] as const;
export type NodeState = (typeof NODE_STATES)[number];

export const ANALYSIS_STATUSES = [
  "clean",
  "entropy_detected",
  "ambiguous_needs_host_llm",
  "input_error",
] as const;
export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];

export const DETECTOR_OUTCOMES = ["fact", "candidate", "insufficient", "error"] as const;
export type DetectorOutcome = (typeof DETECTOR_OUTCOMES)[number];

export const RULE_LIFECYCLES = [
  "proposed",
  "shadow",
  "advisory_review",
  "convergence_digest",
  "deprecated",
] as const;
export type RuleLifecycle = (typeof RULE_LIFECYCLES)[number];

export interface SnapshotBinding {
  snapshot_id: string;
  repository: string;
  config_base_oid: string | null;
  diff_base_oid: string | null;
  target_kind: "remote_pr_head" | "commit" | "staged" | "worktree" | "integration_tree" | "intent_only";
  target_content_oid: string | null;
  pr_number?: number;
  pr_goal_anchor?: string;
  captured_at: string;
}

export interface DiffBucket {
  files: number;
  additions: number;
  deletions: number;
  net_additions: number;
}

export interface EvidenceAnchor {
  evidence_id: string;
  role: "supporting" | "counter" | "missing";
  kind: string;
  uri: string;
  revision: string;
  locator: string;
  blob_oid?: string;
  ast_jaccard?: number;
  symbol?: string;
  resolved_target?: string;
  target_oid?: string;
  path?: string;
  line?: number;
}

export interface Finding {
  finding_id: string;
  fingerprint: string;
  rule_id: string;
  rule_version: string;
  rule_lifecycle: RuleLifecycle;
  tree_level: "L0" | "L1" | "L2";
  folded_into_root_cause_id?: string;
  category: string;
  secondary_categories: string[];
  severity: "S0" | "S1" | "S2" | "S3";
  basis: "formal_proof" | "deterministic_fact" | "structural_candidate" | "insufficient";
  analysis_method: string;
  title: string;
  evidence: EvidenceAnchor[];
  preserve: string[];
}

export interface RemediationBlueprint {
  canonical_target: string;
  strategy_summary: string;
  ordered_steps: string[];
  preserve: string[];
  formal_exit_assertion: string;
}

export interface RootCause {
  root_cause_id: string;
  level: "L0_ARCHITECTURE" | "L1_MODULE_CONTRACT";
  category: string;
  severity: "S0" | "S1" | "S2" | "S3";
  title: string;
  causal_explanation: string;
  formal_counterexample?: string[];
  symptom_finding_ids: string[];
  remediation_blueprint: RemediationBlueprint;
  commercial_playbook_slot: {
    phenomenon_signature: string;
    playbook_id: string;
    execution_mode: "blueprint_only_no_code_mutation";
  };
}

export interface AmbiguousObligation {
  obligation_id: string;
  tree_node_id: string;
  question_for_host_llm: string;
  goal_alignment_check: string;
  slice_bytes: number;
  candidate_locators: string[];
}

export interface EvaluationReport {
  schema_version: "seg_evaluation_report_v1";
  engine_version: string;
  bypass_contract: "non_blocking_exit_0";
  mode: "shadow" | "advisory_review" | "convergence_digest";
  analysis_status: AnalysisStatus;
  snapshot: SnapshotBinding;
  verify_tree_summary: {
    total_nodes: number;
    pruned_clean_nodes: number;
    verified_fact_nodes: number;
    ambiguous_slice_nodes: number;
  };
  foundation_exemption_applied: boolean;
  diff_buckets: Record<"production_code" | "behavioral_prose" | "test_code" | "spec_docs" | "mechanical_caller_migration", DiffBucket>;
  data_completeness: {
    git_trees: "full" | "partial";
    formal_graph: "full" | "partial";
    lang_level_a: "full" | "partial";
    lang_level_b: "full" | "partial" | "off";
    open_pr_queue: "full" | "partial" | "stale" | "unavailable";
    native_receipts: "consumed" | "partial" | "unavailable" | "off";
    entrypoint_coverage_ratio: number;
    not_measured: string[];
  };
  missing: string[];
  root_causes: RootCause[];
  findings: Finding[];
  ambiguous_obligations: AmbiguousObligation[];
  detector_errors: Array<{ detector_id: string; message: string }>;
  guidance: { recommended_route: string; summary: string; cli_followup?: string };
  telemetry?: { formal_solver_ms: number; verify_tree_total_ms: number };
}

export interface CitationLocator {
  citation_id: string;
  path?: string;
  revision?: string;
  snapshot_id?: string;
  repository?: string;
  head_oid?: string;
  blob_oid?: string;
  symbol?: string;
  start_line?: number;
  end_line?: number;
  pr_number?: number;
}

export interface ResolvedCitationAnchor {
  path: string;
  revision: string;
  symbol?: string;
  start_line?: number;
  end_line?: number;
  pr_number?: number;
  repository?: string;
  blob_oid?: string;
}

export interface CitationResult {
  schema_version: "seg_citation_check_v1";
  snapshot_id: string;
  all_valid: boolean;
  citations: Array<{
    citation_id: string;
    valid: boolean;
    reason?: string;
    resolved_anchor?: ResolvedCitationAnchor;
  }>;
}
