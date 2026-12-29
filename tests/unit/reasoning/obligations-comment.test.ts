import { describe, expect, it } from "vitest";
import {
  validateReportSemantics,
  type AmbiguousObligation,
  type EvaluationReport,
  type RootCause,
} from "@seg/core";
import {
  assembleEvaluationReport,
  packAmbiguousObligations,
  projectReviewComment,
} from "@seg/app";

const snapshot: EvaluationReport["snapshot"] = {
  snapshot_id: "snapshot-reasoning",
  repository: "acme/widgets",
  config_base_oid: "a".repeat(40),
  diff_base_oid: "b".repeat(40),
  target_kind: "commit",
  target_content_oid: "c".repeat(40),
  pr_goal_anchor: "harden state reads",
  captured_at: "2026-12-29T00:00:00Z",
};

function baseReport(): EvaluationReport {
  return assembleEvaluationReport({
    snapshot,
    records: [
      { node_id: "input_guard", level: "L0", state: "VERIFIED_FACT", outcome: "fact", findings: [], not_measured: [] },
      { node_id: "diff_governance", level: "L0", state: "VERIFIED_FACT", outcome: "fact", findings: [], not_measured: [] },
      { node_id: "architecture_global", level: "L0", state: "VERIFIED_FACT", outcome: "fact", findings: [], not_measured: [] },
    ],
    diff: {
      diff_buckets: {
        production_code: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
        behavioral_prose: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
        test_code: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
        spec_docs: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
        mechanical_caller_migration: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
      },
      findings: [],
    },
    architecture: {
      findings: [],
      not_measured: [],
      entrypoint_coverage: { entrypoints: [], scanned: [], missing: [], ratio: 1 },
    },
    completeness: { lang_level_a: "full", open_pr_queue: "full" },
  });
}

function obligation(question: string, id = "OBL-1"): AmbiguousObligation {
  return {
    obligation_id: id,
    tree_node_id: "L1.scope-goal-alignment",
    question_for_host_llm: question,
    goal_alignment_check: "Check the PR goal anchor",
    slice_bytes: 1,
    candidate_locators: ["src/a.ts:1-20"],
  };
}

function reportWithArrayBytes(bytes: number): EvaluationReport {
  const report = baseReport();
  const initial = obligation("");
  const overhead = Buffer.byteLength(JSON.stringify([initial]));
  const question = "q".repeat(Math.max(0, bytes - overhead));
  return { ...report, ambiguous_obligations: [obligation(question)] };
}

function root(id: string, severity: RootCause["severity"]): RootCause {
  return {
    root_cause_id: id,
    level: "L1_MODULE_CONTRACT",
    category: "E7",
    severity,
    title: id,
    causal_explanation: "deterministic test cause",
    symptom_finding_ids: [`F-${id}`],
    remediation_blueprint: {
      canonical_target: "missing-owner:test",
      strategy_summary: "converge later",
      ordered_steps: ["inspect"],
      preserve: [],
      formal_exit_assertion: "owner_count == 1",
    },
    commercial_playbook_slot: {
      phenomenon_signature: "scope-expansion",
      playbook_id: "seg-pro.scope",
      execution_mode: "blueprint_only_no_code_mutation",
    },
  };
}

describe("10 KB ambiguous obligation packing", () => {
  it("accepts an entire JSON array at exactly 10240 UTF-8 bytes and rejects 10241", () => {
    const exact = reportWithArrayBytes(10_240);
    expect(Buffer.byteLength(JSON.stringify(exact.ambiguous_obligations), "utf8")).toBe(10_240);
    expect(validateReportSemantics(exact)).toEqual([]);

    const excessive = reportWithArrayBytes(10_241);
    expect(Buffer.byteLength(JSON.stringify(excessive.ambiguous_obligations), "utf8")).toBe(10_241);
    expect(validateReportSemantics(excessive).join("\n")).toContain("10240");
  });

  it("counts multibyte UTF-8 bytes and names every cumulative excess id", () => {
    const report = baseReport();
    report.ambiguous_obligations = [obligation("界".repeat(4_000), "OBL-MULTIBYTE")];
    expect(validateReportSemantics(report).join("\n")).toContain("OBL-MULTIBYTE");

    report.ambiguous_obligations = [
      obligation("q".repeat(6_000), "OBL-FIRST"),
      obligation("q".repeat(6_000), "OBL-SECOND"),
    ];
    expect(validateReportSemantics(report).join("\n")).toContain("OBL-SECOND");
  });

  it("prioritizes goal drift before dual-stack review and moves oversized ids to not_measured", () => {
    const packed = packAmbiguousObligations({
      goal: "harden state reads",
      candidates: [
        {
          obligation_id: "dual",
          kind: "cross_stack_dual_implementation",
          locators: ["old/a.py", "new/a.ts"],
          slice: "two implementations",
        },
        {
          obligation_id: "goal",
          kind: "goal_drift",
          locators: ["src/unrelated.ts"],
          slice: "large scope",
        },
        {
          obligation_id: "too-big",
          kind: "goal_drift",
          locators: ["src/huge.ts"],
          slice: "x".repeat(10_241),
        },
      ],
    });

    expect(packed.obligations.map((item) => item.obligation_id)).toEqual(["goal", "dual"]);
    expect(packed.obligations[0]!.goal_alignment_check).toContain("harden state reads");
    expect(packed.obligations[1]!.tree_node_id).toBe("L1.variant-or-duplicate");
    expect(packed.obligations.every((item) => item.slice_bytes === Buffer.byteLength(
      item.obligation_id === "goal" ? "large scope" : "two implementations", "utf8",
    ))).toBe(true);
    expect(packed.not_measured).toContain("ambiguous_obligation_excluded:too-big");
    expect(Buffer.byteLength(JSON.stringify(packed.obligations), "utf8")).toBeLessThanOrEqual(10_240);
  });

  it("does not silently drop a later obligation when several candidates cumulatively exceed the budget", () => {
    const packed = packAmbiguousObligations({
      candidates: [
        { obligation_id: "first", kind: "goal_drift", locators: ["a"], slice: "x".repeat(4_500) },
        { obligation_id: "second", kind: "cross_stack_dual_implementation", locators: ["b"], slice: "x".repeat(4_500) },
      ],
    });
    expect(packed.obligations.map((item) => item.obligation_id)).toEqual(["first"]);
    expect(packed.not_measured).toContain("ambiguous_obligation_excluded:second");
  });
});

describe("read-only review comment projection", () => {
  it("returns at most three stable severity-sorted roots without truncating the full report", () => {
    const report = baseReport();
    report.root_causes = [root("RC-LOW", "S2"), root("RC-HIGH", "S0"), root("RC-MED", "S1"), root("RC-LOW-2", "S2")];
    report.findings = report.root_causes.map((cause) => ({
      finding_id: cause.symptom_finding_ids[0],
      rule_id: "test.advisory-rule",
      rule_lifecycle: "advisory_review",
      evidence: [],
    }) as EvaluationReport["findings"][number]);
    const before = structuredClone(report);

    const projection = projectReviewComment(report);
    expect(projection.root_causes.map((cause) => cause.root_cause_id)).toEqual([
      "RC-HIGH", "RC-MED", "RC-LOW",
    ]);
    expect(projection.omitted_root_cause_ids).toEqual(["RC-LOW-2"]);
    expect(projection.markdown).toContain("不阻塞");
    expect(report).toEqual(before);
    expect(report.root_causes).toHaveLength(4);
    expect(projectReviewComment(report, 2).root_causes).toHaveLength(2);
  });
});
