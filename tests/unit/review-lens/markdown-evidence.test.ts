import { describe, expect, it } from "vitest";
import { assembleEvaluationReport, projectReviewComment } from "@seg/app";
import type { EvaluationReport, RootCause } from "@seg/core";

function report(): EvaluationReport {
  return assembleEvaluationReport({
    snapshot: {
      snapshot_id: "snapshot-markdown",
      repository: "acme/widgets",
      config_base_oid: "a".repeat(40),
      diff_base_oid: "b".repeat(40),
      target_kind: "remote_pr_head",
      target_content_oid: "c".repeat(40),
      pr_goal_anchor: "123",
      captured_at: "2026-12-29T00:00:00Z",
    },
    records: [{ node_id: "architecture_global", level: "L0", state: "VERIFIED_FACT", outcome: "fact", findings: [], not_measured: [] }],
    completeness: { lang_level_a: "full", open_pr_queue: "partial" },
  });
}

function rootCause(): RootCause {
  return {
    root_cause_id: "RC-EVIDENCE",
    level: "L0_ARCHITECTURE",
    category: "duplicate_owner",
    severity: "S1",
    title: "重复状态 owner",
    causal_explanation: "two writers",
    symptom_finding_ids: ["FINDING-1"],
    remediation_blueprint: {
      canonical_target: "state/canonical",
      strategy_summary: "collapse writers",
      ordered_steps: ["先合并写入口", "再迁移调用方"],
      preserve: ["preserve audit event order"],
      formal_exit_assertion: "only canonical owner writes state",
    },
    commercial_playbook_slot: {
      phenomenon_signature: "duplicate writers",
      playbook_id: "PLAYBOOK-1",
      execution_mode: "blueprint_only_no_code_mutation",
    },
  };
}

describe("review markdown evidence projection", () => {
  it("keeps at most three roots and renders blueprint, preserve, gray question and auditable evidence", () => {
    const input = report();
    input.root_causes = [rootCause()];
    input.findings = [{
      finding_id: "FINDING-1",
      fingerprint: "fingerprint-1",
      rule_id: "dual_owner",
      rule_version: "1",
      rule_lifecycle: "advisory_review",
      tree_level: "L0",
      category: "duplicate_owner",
      secondary_categories: [],
      severity: "S1",
      basis: "deterministic_fact",
      analysis_method: "test",
      title: "two owners",
      evidence: [{
        evidence_id: "EVIDENCE-1",
        role: "supporting",
        kind: "git_blob",
        uri: "git:src/state.ts",
        revision: "c".repeat(40),
        locator: "src/state.ts:10-14",
        blob_oid: "e".repeat(40),
      }],
      preserve: ["audit order"],
    }];
    input.ambiguous_obligations = [{
      obligation_id: "GRAY-1",
      tree_node_id: "architecture_global",
      question_for_host_llm: "两个写入者是否共享同一一致性契约？",
      goal_alignment_check: "不改变可用性目标",
      slice_bytes: 100,
      candidate_locators: ["src/state.ts:10-14"],
    }];

    const projection = projectReviewComment(input);

    expect(projection.markdown).toContain("旁路架构演进建议，不阻塞合入");
    expect(projection.markdown).toContain("先合并写入口");
    expect(projection.markdown).toContain("再迁移调用方");
    expect(projection.markdown).toContain("preserve audit event order");
    expect(projection.markdown).toContain("only canonical owner writes state");
    expect(projection.markdown).toContain("两个写入者是否共享同一一致性契约？");
    expect(projection.markdown).toContain("EVIDENCE-1");
    expect(projection.markdown).toContain("c".repeat(40));
    expect(projection.markdown).toContain("e".repeat(40));
    expect(input.findings).toHaveLength(1);
  });

  it("does not call a report with data gaps clean when no root cause is selected", () => {
    const input = report();
    input.missing = ["open_pr_queue"];
    input.data_completeness.not_measured = ["ast_not_measured:src/unknown.zz"];

    const projection = projectReviewComment(input);

    expect(projection.root_causes).toEqual([]);
    expect(projection.markdown).toContain("no blocking findings");
    expect(projection.markdown).toContain("不等于 clean");
    expect(projection.markdown).toContain("open_pr_queue");
    expect(projection.markdown).toContain("ast_not_measured:src/unknown.zz");
  });

  it("keeps missing data, unmeasured detectors and queue state visible beside a selected root cause", () => {
    const input = report();
    input.root_causes = [rootCause()];
    input.findings = [{
      finding_id: "FINDING-1",
      fingerprint: "fingerprint-1",
      rule_id: "dual_owner",
      rule_version: "1",
      rule_lifecycle: "advisory_review",
      tree_level: "L0",
      category: "duplicate_owner",
      secondary_categories: [],
      severity: "S1",
      basis: "deterministic_fact",
      analysis_method: "test",
      title: "two owners",
      evidence: [],
      preserve: [],
    }];
    input.missing = ["missing_probe"];
    input.data_completeness.not_measured = [
      "ast_not_measured:src/unknown.zz",
      "open_pr_queue:open_pr_queue",
    ];

    const projection = projectReviewComment(input);

    expect(projection.root_causes.map((cause) => cause.root_cause_id)).toEqual(["RC-EVIDENCE"]);
    expect(projection.markdown).toContain("RC-EVIDENCE");
    expect(projection.markdown).toContain("开放 PR 队列完整性：`partial`");
    expect(projection.markdown).toContain("missing_probe");
    expect(projection.markdown).toContain("ast_not_measured:src/unknown.zz");
    expect(projection.markdown).toContain("open_pr_queue:open_pr_queue");
    expect(input.missing).toEqual(["missing_probe"]);
    expect(input.data_completeness.not_measured).toEqual([
      "ast_not_measured:src/unknown.zz",
      "open_pr_queue:open_pr_queue",
    ]);
  });

  it("renders a top-level verdict, module list, and primary-to-related evidence table", () => {
    const input = report();
    input.root_causes = [rootCause()];
    input.findings = [{
      finding_id: "FINDING-1",
      fingerprint: "fingerprint-1",
      rule_id: "cluster.boilerplate-clone-wave",
      rule_version: "1.0.0",
      rule_lifecycle: "advisory_review",
      tree_level: "L2",
      category: "E4",
      secondary_categories: [],
      severity: "S2",
      basis: "structural_candidate",
      analysis_method: "deterministic_la",
      title: "AST clone candidate resembles 2 function(s) across 2 other file(s)",
      evidence: [
        {
          evidence_id: "EVIDENCE-PRIMARY",
          role: "supporting",
          kind: "code_symbol",
          uri: `git:${"c".repeat(40)}:loopx/control_plane/turn_driver/replan.py`,
          revision: "c".repeat(40),
          locator: "loopx/control_plane/turn_driver/replan.py:225-233",
          blob_oid: "e".repeat(40),
          ast_jaccard: 0.785,
        },
        {
          evidence_id: "EVIDENCE-RELATED",
          role: "supporting",
          kind: "code_symbol",
          uri: `git:${"c".repeat(40)}:loopx/control_plane/goals/cursor.py`,
          revision: "c".repeat(40),
          locator: "loopx/control_plane/goals/cursor.py:40-50",
          blob_oid: "f".repeat(40),
          ast_jaccard: 0.785,
        },
      ],
      preserve: [],
    }];

    const projection = projectReviewComment(input);
    expect(projection.markdown).toContain("### 一、总结论");
    expect(projection.markdown).toContain("是否存在熵增问题");
    expect(projection.markdown).toContain("`loopx/control_plane/turn_driver`");
    expect(projection.markdown).toContain("`loopx/control_plane/goals`");
    expect(projection.markdown).toContain("| 原始位置 | `loopx/control_plane/turn_driver/replan.py:225-233` |");
    expect(projection.markdown).toContain("| 关联文件 | `loopx/control_plane/goals/cursor.py:40-50` |");
    expect(projection.markdown).toContain("78.5%");
  });

  it("surfaces a readable candidate preview table when shadow findings are not expanded", () => {
    const input = report();
    input.root_causes = [rootCause()];
    input.findings = [{
      finding_id: "FINDING-1",
      fingerprint: "fingerprint-1",
      rule_id: "cluster.boilerplate-clone-wave",
      rule_version: "1.0.0",
      rule_lifecycle: "shadow",
      tree_level: "L2",
      category: "E4",
      secondary_categories: [],
      severity: "S2",
      basis: "structural_candidate",
      analysis_method: "deterministic_la",
      title: "AST clone candidate resembles 3 function(s) across 3 other file(s)",
      evidence: [{
        evidence_id: "EVIDENCE-1",
        role: "supporting",
        kind: "code_symbol",
        uri: `git:${"c".repeat(40)}:loopx/control_plane/turn_driver/store.py`,
        revision: "c".repeat(40),
        locator: "loopx/control_plane/turn_driver/store.py:10-20",
        blob_oid: "e".repeat(40),
        ast_jaccard: 0.812,
      }],
      preserve: [],
    }];

    const projection = projectReviewComment(input);
    expect(projection.root_causes).toEqual([]);
    expect(projection.markdown).toContain("no blocking findings");
    expect(projection.markdown).toContain("不等于 clean");
    expect(projection.markdown).toContain("### 二、未展开的候选信号速览");
    expect(projection.markdown).toContain("`loopx/control_plane/turn_driver/store.py:10-20`");
    expect(projection.markdown).toContain("81.2%");
  });

  it("formats non-numeric pr_goal_anchor as goal text and keeps evidence tables flush at column 0", () => {
    const input = report();
    input.snapshot.pr_goal_anchor = "harden state reads";
    input.root_causes = [rootCause()];
    input.findings = [{
      finding_id: "FINDING-1",
      fingerprint: "fingerprint-1",
      rule_id: "dual_owner",
      rule_version: "1",
      rule_lifecycle: "advisory_review",
      tree_level: "L0",
      category: "duplicate_owner",
      secondary_categories: [],
      severity: "S1",
      basis: "deterministic_fact",
      analysis_method: "test",
      title: "two owners",
      evidence: [{
        evidence_id: "EVIDENCE-1",
        role: "supporting",
        kind: "git_blob",
        uri: "git:src/state.ts",
        revision: "c".repeat(40),
        locator: "src/state.ts:10-14",
        blob_oid: "e".repeat(40),
      }],
      preserve: [],
    }];

    const projection = projectReviewComment(input);
    expect(projection.markdown).toContain("目标：harden state reads");
    expect(projection.markdown).not.toContain("PR #harden state reads");
    expect(projection.markdown).toContain("\n| 角色 | 文件与行号 | 所属模块 | 相似度 | 审计锚点 |\n");
  });
});
