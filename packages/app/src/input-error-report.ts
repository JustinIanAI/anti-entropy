import {
  SEG_VERSION,
  type EvaluationReport,
  type SnapshotBinding,
} from "@seg/core";
import type { SnapshotProblem } from "./snapshot-types.js";

const EMPTY_BUCKET = { files: 0, additions: 0, deletions: 0, net_additions: 0 };

export function createInputErrorReport(
  snapshot: SnapshotBinding,
  missing: string[],
  problems: SnapshotProblem[],
): EvaluationReport {
  return {
    schema_version: "seg_evaluation_report_v1",
    engine_version: SEG_VERSION,
    bypass_contract: "non_blocking_exit_0",
    mode: "shadow",
    analysis_status: "input_error",
    snapshot,
    verify_tree_summary: {
      total_nodes: 1,
      pruned_clean_nodes: 0,
      verified_fact_nodes: 0,
      ambiguous_slice_nodes: 1,
    },
    foundation_exemption_applied: false,
    diff_buckets: {
      production_code: { ...EMPTY_BUCKET },
      behavioral_prose: { ...EMPTY_BUCKET },
      test_code: { ...EMPTY_BUCKET },
      spec_docs: { ...EMPTY_BUCKET },
      mechanical_caller_migration: { ...EMPTY_BUCKET },
    },
    data_completeness: {
      git_trees: "partial",
      formal_graph: "partial",
      lang_level_a: "partial",
      lang_level_b: "off",
      open_pr_queue: "unavailable",
      native_receipts: "off",
      entrypoint_coverage_ratio: 0,
      not_measured: [
        "immutable_diff_statistics",
        "entropy_rules",
        "formal_architecture_graph",
        "language_level_a_references",
        "open_pr_queue",
      ],
    },
    missing,
    root_causes: [],
    findings: [],
    ambiguous_obligations: [],
    detector_errors: problems.map((problem) => ({
      detector_id: "snapshot_input",
      message: `${problem.code}: ${problem.message}`,
    })),
    guidance: {
      recommended_route: "fix_input_source",
      summary: "修复不可变 Git 基线、Base-Trusted 配置或远端 HEAD 绑定后重试。",
    },
  };
}
