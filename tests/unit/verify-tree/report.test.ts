import { describe, expect, it } from "vitest";
import type { ExecutionRecord, SnapshotBinding } from "@seg/core";
import { assembleEvaluationReport } from "@seg/app";

const snapshot: SnapshotBinding = {
  snapshot_id: "seg-snapshot-test",
  repository: "acme/widgets",
  config_base_oid: "a".repeat(40),
  diff_base_oid: "b".repeat(40),
  target_kind: "commit",
  target_content_oid: "c".repeat(40),
  captured_at: "2026-12-29T00:00:00Z",
};

const emptyDiff = {
  diff_buckets: {
    production_code: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
    behavioral_prose: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
    test_code: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
    spec_docs: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
    mechanical_caller_migration: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
  },
  findings: [],
};

const completeArchitecture = {
  findings: [],
  not_measured: [],
  entrypoint_coverage: { entrypoints: ["bin/cli.ts"], scanned: ["bin/cli.ts"], missing: [], ratio: 1 },
};

function requiredRecords(): ExecutionRecord[] {
  return [
    record("input_guard", "VERIFIED_FACT", "fact"),
    record("diff_governance", "VERIFIED_FACT", "fact"),
    record("architecture_global", "VERIFIED_FACT", "fact"),
  ];
}

function record(
  id: string,
  state: ExecutionRecord["state"],
  outcome: ExecutionRecord["outcome"],
  extra: Partial<ExecutionRecord> = {},
): ExecutionRecord {
  return {
    node_id: id,
    level: "L0",
    state,
    outcome,
    findings: [],
    not_measured: [],
    ...extra,
  };
}

describe("evaluation report assembler", () => {
  it("keeps NodeState and AnalysisStatus independent and omits telemetry by default", () => {
    const report = assembleEvaluationReport({
      snapshot,
      records: requiredRecords(),
      diff: emptyDiff,
      architecture: completeArchitecture,
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
    });

    expect(report.schema_version).toBe("seg_evaluation_report_v1");
    expect(report.analysis_status).toBe("clean");
    expect(report.verify_tree_summary.total_nodes).toBe(3);
    expect(report.root_causes).toEqual([]);
    expect(report).not.toHaveProperty("telemetry");
    expect(report.data_completeness.not_measured).toEqual([]);
  });

  it("cannot claim clean when required global nodes or their coverage evidence are absent", () => {
    const report = assembleEvaluationReport({
      snapshot,
      records: [record("input_guard", "VERIFIED_FACT", "fact")],
      diff: emptyDiff,
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
    });

    expect(report.analysis_status).toBe("ambiguous_needs_host_llm");
    expect(report.data_completeness.not_measured).toContain("required_node_not_verified:diff_governance");
    expect(report.data_completeness.not_measured).toContain("required_node_not_verified:architecture_global");
    expect(report.data_completeness.not_measured).toContain("required_evidence_missing:architecture_coverage");
    expect(report.data_completeness.entrypoint_coverage_ratio).toBe(0);
  });

  it("maps detector errors to partial input_error without discarding independent facts", () => {
    const report = assembleEvaluationReport({
      snapshot,
      records: [
        record("input_guard", "VERIFIED_FACT", "fact"),
        record("broken", "AMBIGUOUS_SLICE", "error", {
          error: "boom",
          not_measured: ["detector_error:broken"],
        }),
        record("healthy", "VERIFIED_FACT", "fact"),
      ],
      detectorErrors: [{ detector_id: "broken", message: "boom" }],
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
    });

    expect(report.analysis_status).toBe("input_error");
    expect(report.data_completeness.git_trees).toBe("full");
    expect(report.data_completeness.formal_graph).toBe("partial");
    expect(report.data_completeness.not_measured).toContain("detector_error:broken");
    expect(report.missing).toContain("detector:broken");
    expect(report.detector_errors).toEqual([{ detector_id: "broken", message: "boom" }]);
    expect(report.verify_tree_summary.verified_fact_nodes).toBe(2);
    expect(report.verify_tree_summary.ambiguous_slice_nodes).toBe(1);
  });

  it("does not claim clean when evidence is ambiguous or not measured", () => {
    const ambiguous = assembleEvaluationReport({
      snapshot,
      records: [record("contracts", "AMBIGUOUS_SLICE", "insufficient", {
        not_measured: ["contract_unresolved:INV"],
      })],
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
    });
    expect(ambiguous.analysis_status).toBe("ambiguous_needs_host_llm");
    expect(ambiguous.data_completeness.formal_graph).toBe("partial");

    const notMeasured = assembleEvaluationReport({
      snapshot,
      records: [record("global", "VERIFIED_FACT", "fact")],
      notMeasured: ["entrypoint_not_scanned:bin/unchanged.ts"],
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
    });
    expect(notMeasured.analysis_status).toBe("ambiguous_needs_host_llm");
    expect(notMeasured.data_completeness.not_measured).toContain("entrypoint_not_scanned:bin/unchanged.ts");
  });

  it("allows captured_at and telemetry injection without changing snapshot identity", () => {
    const report = assembleEvaluationReport({
      snapshot,
      records: requiredRecords(),
      diff: emptyDiff,
      architecture: completeArchitecture,
      capturedAt: "2026-12-30T00:00:00Z",
      telemetry: { formal_solver_ms: 4, verify_tree_total_ms: 9 },
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
    });

    expect(report.snapshot.captured_at).toBe("2026-12-30T00:00:00Z");
    expect(report.snapshot.snapshot_id).toBe(snapshot.snapshot_id);
    expect(report.telemetry).toEqual({ formal_solver_ms: 4, verify_tree_total_ms: 9 });
  });
});
