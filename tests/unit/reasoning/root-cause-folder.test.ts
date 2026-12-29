import { describe, expect, it } from "vitest";
import { selectPlaybook, type ExecutionRecord, type Finding } from "@seg/core";
import { foldRootCauses, type ReasoningHunk } from "@seg/app";

function finding(id: string, path: string, ruleId = "cluster.boilerplate-clone-wave"): Finding {
  return {
    finding_id: id,
    fingerprint: `seg-fp1-${id.replaceAll("f", "0").padStart(16, "0").slice(-16)}`,
    rule_id: ruleId,
    rule_version: "1.0.0",
    rule_lifecycle: "advisory_review",
    tree_level: "L2",
    category: "E1",
    secondary_categories: [],
    severity: "S2",
    basis: "structural_candidate",
    analysis_method: "deterministic_la",
    title: `clone at ${path}`,
    evidence: [{
      evidence_id: `ev-${id}`,
      role: "supporting",
      kind: "code_symbol",
      uri: `git:${"a".repeat(40)}:${path}`,
      revision: "a".repeat(40),
      locator: `${path}:10-30`,
    }],
    preserve: [],
  };
}

const records: ExecutionRecord<Finding>[] = [{
  node_id: "ast_level_a",
  level: "L0",
  state: "VERIFIED_FACT",
  outcome: "fact",
  findings: [],
  not_measured: [],
}];

describe("root-cause folding and orthogonal preserve", () => {
  it("folds a clone wave to the nearest common architecture dependency with closed references", () => {
    const findings = Array.from({ length: 7 }, (_, index) =>
      finding(`f${index}`, `src/module-${index}/store.ts`));
    const result = foldRootCauses({
      findings,
      records,
      graph: {
        nodes: [...findings.map((item) => item.evidence[0]!.locator.split(":")[0]!), "src/runtime/safe_io.ts"],
        edges: findings.map((item) => ({
          from: item.evidence[0]!.locator.split(":")[0]!,
          to: "src/runtime/safe_io.ts",
        })),
      },
    });

    expect(result.root_causes).toHaveLength(1);
    const cause = result.root_causes[0]!;
    expect(cause.level).toBe("L0_ARCHITECTURE");
    expect(cause.remediation_blueprint.canonical_target).toBe("src/runtime/safe_io.ts");
    expect(cause.symptom_finding_ids).toHaveLength(7);
    expect(new Set(cause.symptom_finding_ids).size).toBe(7);
    expect(cause.remediation_blueprint.ordered_steps.length).toBeGreaterThan(0);
    expect(cause.remediation_blueprint.formal_exit_assertion).not.toBe("");
    const catalog = selectPlaybook({ ruleId: "cluster.boilerplate-clone-wave" });
    for (const requirement of catalog.preserve_requirements) {
      expect(cause.remediation_blueprint.preserve).toContain(requirement);
    }
    expect(cause.remediation_blueprint.preserve)
      .toEqual([...new Set(cause.remediation_blueprint.preserve)].sort());
    expect(cause.commercial_playbook_slot.execution_mode).toBe("blueprint_only_no_code_mutation");
    expect(cause.commercial_playbook_slot.phenomenon_signature).toBeTruthy();
    for (const symptom of result.findings) {
      expect(symptom.folded_into_root_cause_id).toBe(cause.root_cause_id);
    }

    const reordered = foldRootCauses({
      findings: [...findings].reverse(),
      records,
      graph: { edges: [...findings].reverse().map((item) => ({
        from: item.evidence[0]!.locator.split(":")[0]!,
        to: "src/runtime/safe_io.ts",
      })) },
    });
    expect(reordered.root_causes[0]!.root_cause_id).toBe(cause.root_cause_id);
    expect(reordered.root_causes[0]!.commercial_playbook_slot.phenomenon_signature)
      .toBe(cause.commercial_playbook_slot.phenomenon_signature);
  });

  it("keeps an explicitly independent same-file fix out of the shared root and protects its hunk", () => {
    const findings = [
      finding("f1", "src/module/store.ts"),
      finding("f2", "src/module/store.ts", "arch.adapter-bypass-surface"),
      finding("independent", "src/module/store.ts"),
    ];
    const hunks: ReasoningHunk[] = [{
      hunk_id: "h-retry",
      path: "src/module/store.ts",
      symbol: "typedRetry",
      independent: true,
      related_finding_ids: ["independent"],
      preserve: "src/module/store.ts:90-100#typed-retry",
    }];

    const result = foldRootCauses({ findings, hunks });
    const independent = result.findings.find((item) => item.finding_id === "independent")!;
    expect(independent.folded_into_root_cause_id).toBeUndefined();
    expect(independent.preserve).toContain("src/module/store.ts:90-100#typed-retry");
    for (const cause of result.root_causes) {
      expect(cause.symptom_finding_ids).not.toContain("independent");
      expect(cause.remediation_blueprint.preserve).toContain("src/module/store.ts:90-100#typed-retry");
    }
  });

  it("uses a matching in-flight foundation instead of inventing a current owner", () => {
    const result = foldRootCauses({
      findings: [finding("f1", "src/a/store.ts"), finding("f2", "src/b/store.ts")],
      foundations: [{
        foundation_id: "gh:pr:18",
        target: "src/runtime/safe_state_io.py",
        paths: ["src/a/store.ts", "src/b/store.ts"],
        health: "blocked",
      }],
    });
    expect(result.root_causes[0]!.remediation_blueprint.canonical_target)
      .toBe("src/runtime/safe_state_io.py");
    expect(result.root_causes[0]!.causal_explanation).toContain("gh:pr:18");
    expect(result.root_causes[0]!.commercial_playbook_slot.phenomenon_signature)
      .toBe("cross-module-primitive-clone-with-in-flight-foundation");
  });

  it("uses a conservative missing-owner target when graph evidence is absent and does not merge unrelated rules", () => {
    const result = foldRootCauses({
      findings: [
        finding("f1", "src/a/store.ts"),
        finding("f2", "src/b/store.ts"),
        finding("secret", "src/a/config.ts", "pollute.runtime-or-secret-tracked"),
      ],
    });
    const cloneCause = result.root_causes.find((cause) => cause.category === "E2")!;
    expect(cloneCause.remediation_blueprint.canonical_target).toMatch(/^missing-owner:/);
    expect(cloneCause.symptom_finding_ids).toEqual(["f1", "f2"]);
    expect(result.findings.find((item) => item.finding_id === "secret")!.folded_into_root_cause_id)
      .toBeUndefined();
  });

  it("keeps the phenomenon signature stable when the canonical target changes", () => {
    const findings = [finding("f1", "src/a/store.ts"), finding("f2", "src/b/store.ts")];
    const fold = (target: string) => foldRootCauses({
      findings,
      graph: {
        edges: ["src/a/store.ts", "src/b/store.ts"].map((from) => ({ from, to: target })),
      },
    }).root_causes[0]!;

    const first = fold("src/first/runtime.ts");
    const second = fold("src/second/runtime.ts");
    expect(first.remediation_blueprint.canonical_target).toBe("src/first/runtime.ts");
    expect(second.remediation_blueprint.canonical_target).toBe("src/second/runtime.ts");
    expect(second.commercial_playbook_slot).toEqual(first.commercial_playbook_slot);
  });
});
