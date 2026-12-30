import type { EvaluationReport, SnapshotBinding } from "@seg/core";
import type { TrustedConfig } from "./trusted-config.js";

export type SnapshotTargetKind = "commit" | "staged" | "worktree" | "remote_pr_head";

export interface SnapshotRequest {
  cwd: string;
  objectCwd?: string;
  repository?: string;
  configBaseOid?: string;
  baseOid?: string;
  targetKind?: SnapshotTargetKind;
  targetOid?: string;
  expectedHeadOid?: string;
  remotePrHeadOid?: string;
  prNumber?: number;
  remote?: string;
  capturedAt?: string;
  goal?: string;
  intent?: string;
}

export interface SnapshotProblem {
  code: string;
  message: string;
}

export type SnapshotResult =
  | {
      ok: true;
      snapshot: SnapshotBinding;
      config: TrustedConfig;
    }
  | {
      ok: false;
      report: EvaluationReport;
      problems: SnapshotProblem[];
    };
