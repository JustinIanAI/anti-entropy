import type { LocalQueueInput, QueueChange, QueueView } from "./queue-contracts.js";

export interface PreflightArchitecture {
  layers?: Array<{ id: string; paths: string[]; [key: string]: unknown }>;
  formal_invariants?: unknown;
  [key: string]: unknown;
}

export type SignpostKind = "reuse" | "wait" | "overlap" | "migrate" | "none";
export type EvidenceConfidence = "high" | "medium" | "low";
export type EvidenceCoverage = "full" | "partial" | "stale" | "unavailable";

export interface PreflightInFlight {
  change_id?: string;
  id?: string;
  health?: "ready" | "blocked" | "unknown" | string;
  status?: string;
  as_of?: string;
  paths?: string[];
  symbols?: string[];
  topics?: string[];
  refs?: string[];
}

export interface PreflightCapability {
  id: string;
  status: string;
  name?: string;
  kind?: string;
  category?: string;
  owner?: string;
  canonical_owner?: string;
  canonical_paths?: string[];
  exported_symbols?: string[];
  owned_paths?: string[];
  topics?: string[];
  as_of?: string;
  refs?: string[];
  downstream_polyfill?: boolean;
  target_upstream?: {
    namespace?: string;
    capability_id: string;
    min_status?: string;
  };
  retire_when?: {
    upstream_declared_and_ready?: boolean;
    parity_suite_passed?: boolean;
    [key: string]: unknown;
  };
  in_flight?: PreflightInFlight;
}

export interface UpstreamCapability {
  capability_id: string;
  namespace?: string;
  status: string;
  as_of?: string;
  [key: string]: unknown;
}

export interface PreflightSnapshot {
  snapshot_id?: string;
  config_base_oid?: string | null;
  target_content_oid?: string | null;
  as_of?: string;
  captured_at?: string;
}

export interface PreflightEvent {
  event_id: string;
  as_of: string;
  change: QueueChange;
}

export interface TimedQueueSnapshot {
  as_of: string;
  queue: LocalQueueInput | QueueView;
}

export interface PreflightRequest {
  intent?: string;
  paths?: string[];
  asOf?: string;
  capabilities?: PreflightCapability[];
  upstreamCatalog?: UpstreamCapability[];
  architecture?: PreflightArchitecture;
  snapshot?: PreflightSnapshot;
  queue?: LocalQueueInput | QueueView;
  queueSnapshots?: TimedQueueSnapshot[];
  events?: PreflightEvent[];
  contextRefs?: string[];
}

export interface PreflightSignpost {
  id: string;
  kind: SignpostKind;
  subject: string;
  severity: "info" | "warning";
  confidence: EvidenceConfidence;
  evidence_refs: string[];
  action: string;
  source_as_of: string;
  blocking: false;
}

export interface PreflightCoverage {
  as_of: string;
  open_pr_queue: EvidenceCoverage;
  formal_graph: EvidenceCoverage;
  base_graph: EvidenceCoverage;
  capabilities: EvidenceCoverage;
  upstream_catalog: EvidenceCoverage;
  candidate_paths: EvidenceCoverage;
  git_diff: "unavailable";
  missing: string[];
  not_measured: string[];
}

export interface PreflightDataCompleteness extends Omit<PreflightCoverage, "as_of"> {
  native_receipts: "off";
}

export interface PreflightResult {
  schema_version: "seg_preflight_result_v1";
  analysis_status: "ready";
  mode: "intent_only" | "evidence_assisted";
  intent: string;
  paths: string[];
  as_of: string;
  non_blocking: true;
  root_causes: [];
  foundations: string[];
  preserve: string[];
  source_refs: string[];
  guidance: {
    recommended_route: string;
    summary: string;
  };
  signposts: PreflightSignpost[];
  coverage: PreflightCoverage;
  data_completeness: PreflightDataCompleteness;
}
