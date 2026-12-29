export type SourceCoverage = "full" | "partial" | "stale" | "unavailable";

export interface SourceError {
  code: string;
  message: string;
  status?: number;
  page?: number;
}

export interface CollectedChange {
  id: string;
  source_kind: "remote_pr" | "local_worktree";
  head_oid: string;
  target_content_oid: string;
  content_oid: string | null;
  base_oid: string | null;
  refs: string[];
  as_of: string;
  coverage: SourceCoverage;
  repository?: string;
  pr_number?: number;
  worktree_path?: string;
  dirty?: boolean;
}

export interface SourceCollection {
  as_of: string;
  coverage: SourceCoverage;
  changes: CollectedChange[];
  errors: SourceError[];
  missing: string[];
}
