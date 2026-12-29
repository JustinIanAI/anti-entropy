import type { SourceCoverage, SourceError } from "@seg/infra";

export type QueueRole = "foundation" | "point_fix" | "consumer" | "independent" | "unknown";
export type QueueHealth = "ready" | "blocked" | "unknown";
export type QueueEdgeKind = "clone_candidate" | "depends_on" | "symbol_collision" | "topic_overlap" | "co_touch";

export interface QueueHunk {
  path: string;
  start: number;
  end: number;
  symbols?: string[];
  topics?: string[];
  depends_on?: string[];
  independent?: boolean;
  preserve?: string[];
}

export interface QueueChange {
  id: string;
  source_kind: "remote_pr" | "local_worktree" | "local_input";
  head_oid?: string | null;
  target_content_oid: string;
  content_oid?: string | null;
  base?: string;
  base_oid?: string | null;
  role: QueueRole;
  health: QueueHealth;
  refs?: string[];
  as_of?: string;
  coverage?: SourceCoverage;
  repository?: string;
  pr_number?: number;
  worktree_path?: string;
  dirty?: boolean;
  files?: string[];
  symbols?: string[];
  topics?: string[];
  depends_on?: string[];
  root_id?: string;
  foundation_id?: string;
  mixed?: boolean;
  hunks?: QueueHunk[];
}

export interface QueueEdge {
  from: string;
  to: string;
  kind: QueueEdgeKind;
  refs: string[];
}

export interface CloneFunctionEvidence {
  change_id: string;
  path: string;
  start_line: number;
  end_line: number;
  tokens: readonly string[];
}

export interface QueueRelationship {
  from: string;
  to: string;
  relationship: "orthogonal" | "conflict" | "depends_on" | "topic_overlap" | "clone_candidate" | "unknown";
  conflict: "none" | "symbol_collision" | "hunk_overlap" | "unknown";
  refs: string[];
}

export interface QueueReadiness {
  id: string;
  status: "ready" | "blocked" | "unknown";
  reason: string;
}

export interface QueueClosureEntry {
  from: string;
  to: string;
  kind: "depends_on";
  path: string[];
  refs: string[];
}

export interface QueueFoldGroup {
  kind: "shared_root" | "foundation";
  key: string;
  change_ids: string[];
}

export interface QueueView {
  schema_version: "seg_queue_view_v1";
  snapshot_id: string;
  base_oid: string;
  as_of: string;
  coverage: SourceCoverage;
  changes: QueueChange[];
  edges: QueueEdge[];
  relationships?: QueueRelationship[];
  preserve: string[];
  sequence: string[];
  readiness?: QueueReadiness[];
  parallel_groups?: string[][];
  transitive_closure?: QueueClosureEntry[];
  fold_groups?: QueueFoldGroup[];
  mixed_changes?: string[];
  mixed_status: "full" | "partial" | "unknown";
  mixed_unknown_changes: string[];
  data_gaps?: string[];
  missing: string[];
  errors?: SourceError[];
}

export interface LocalQueueInput {
  base_oid?: string;
  as_of?: string;
  changes?: QueueChange[];
  edges?: QueueEdge[];
  clone_functions?: CloneFunctionEvidence[];
  preserve?: string[];
  sequence?: string[];
  missing?: string[];
  errors?: SourceError[];
  data_gaps?: string[];
}

export interface GraphAnalysis {
  changes: QueueChange[];
  edges: QueueEdge[];
  relationships: QueueRelationship[];
  preserve: string[];
  dataGaps: string[];
  foldGroups: QueueFoldGroup[];
  mixedChanges: string[];
}
