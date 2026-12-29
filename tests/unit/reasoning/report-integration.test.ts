import { describe, expect, it } from "vitest";
import type { ExecutionRecord } from "@seg/core";
import { assembleEvaluationReport } from "@seg/app";
import { expectValidEvaluationReport } from "../../integration/git/report-contract.js";

const snapshot = {
  snapshot_id: "snapshot-scope",
  repository: "acme/widgets",
  config_base_oid: "a".repeat(40),
  diff_base_oid: "b".repeat(40),
  target_kind: "commit" as const,
  target_content_oid: "c".repeat(40),
  pr_goal_anchor: "harden state reads",
  captured_at: "2026-12-29T00:00:00Z",
};

const records: ExecutionRecord[] = ["input_guard", "diff_governance", "architecture_global"].map((id) => ({
  node_id: id,
  level: "L0",
  state: "VERIFIED_FACT",
  outcome: "fact",
  findings: [],
  not_measured: [],
}));

const buckets = {
  production_code: { files: 30, additions: 3_813, deletions: 0, net_additions: 3_813 },
  behavioral_prose: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
  test_code: { files: 1, additions: 20, deletions: 0, net_additions: 20 },
  spec_docs: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
  mechanical_caller_migration: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
};

const architecture = {
  findings: [],
  not_measured: [],
  entrypoint_coverage: { entrypoints: [], scanned: [], missing: [], ratio: 1 },
};

describe("report reasoning integration", () => {
  it("turns severe scope drift into one high-priority root and a goal-alignment obligation", () => {
    const report = assembleEvaluationReport({
      snapshot,
      records,
      diff: { diff_buckets: buckets, findings: [] },
      architecture,
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
      reasoning: { commits: 31 },
    });

    expect(report.analysis_status).toBe("entropy_detected");
    expect(report.findings.map((finding) => finding.rule_id)).toContain("budget.pr-scope-circuit-breaker");
    expect(report.root_causes).toHaveLength(1);
    expect(report.root_causes[0]).toMatchObject({ category: "E7", severity: "S1" });
    expect(report.root_causes[0]!.symptom_finding_ids).toHaveLength(1);
    expect(report.ambiguous_obligations.map((item) => item.tree_node_id)).toContain("L1.scope-goal-alignment");
    expectValidEvaluationReport(report);
  });

  it("honors disabled scope and never-cut rules before folding and foundation exemption", () => {
    const suppressedScope = assembleEvaluationReport({
      snapshot,
      records,
      diff: { diff_buckets: buckets, findings: [] },
      architecture,
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
      reasoning: { commits: 31 },
      ruleOverrides: {
        "budget.pr-scope-circuit-breaker": { enabled: false, lifecycle: "shadow", reason: "retreat" },
      },
    });
    expect(suppressedScope.findings).toEqual([]);
    expect(suppressedScope.root_causes).toEqual([]);

    const exemptedNeverCut = assembleEvaluationReport({
      snapshot,
      records,
      diff: { diff_buckets: buckets, findings: [] },
      architecture,
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
      reasoning: {
        commits: 31,
        callerFilesMigrated: 12,
        netBoilerplateReduction: 5_000,
        deletedOldModules: ["old/a.ts", "old/b.ts"],
        neverCutViolation: true,
      },
      ruleOverrides: {
        "gov.never-cut-assertion-removed": { enabled: false, lifecycle: "shadow", reason: "retreat" },
      },
    });
    expect(exemptedNeverCut.foundation_exemption_applied).toBe(true);
    expect(exemptedNeverCut.findings).toEqual([]);
    expect(exemptedNeverCut.root_causes).toEqual([]);
  });

  it("sets the foundation flag and keeps a converged large deletion free of scope findings", () => {
    const report = assembleEvaluationReport({
      snapshot,
      records,
      diff: { diff_buckets: buckets, findings: [] },
      architecture,
      completeness: { lang_level_a: "full", open_pr_queue: "full" },
      reasoning: {
        commits: 31,
        callerFilesMigrated: 12,
        netBoilerplateReduction: 5_000,
        deletedOldModules: ["old/a.ts", "old/b.ts"],
      },
    });

    expect(report.foundation_exemption_applied).toBe(true);
    expect(report.findings.some((finding) => finding.rule_id === "budget.pr-scope-circuit-breaker")).toBe(false);
    expect(report.root_causes).toEqual([]);
    expect(report.ambiguous_obligations).toEqual([]);
    expect(report.analysis_status).toBe("clean");
    expectValidEvaluationReport(report);
  });
});
