import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import {
  PLAYBOOK_CATALOG,
  RULES,
  normalizePhenomenonSignature,
  resolvePlaybook,
  selectPlaybook,
} from "@seg/core";

const root = resolve(import.meta.dirname, "../../..");
const design = readFileSync(
  resolve(root, "docs/design/04-seg-contracts-and-schemas-v1.0.md"),
  "utf8",
);
const schema = JSON.parse(design.match(/```json\n([\s\S]*?)```/)![1]!);
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateRootCause = ajv.compile({
  $ref: "#/$defs/rootCauseNode",
  $defs: schema.$defs,
});

function expectValidSlot(slot: {
  phenomenon_signature: string;
  playbook_id: string;
  execution_mode: "blueprint_only_no_code_mutation";
}): void {
  const valid = validateRootCause({
    root_cause_id: "RC-test",
    level: "L0_ARCHITECTURE",
    category: "E2",
    severity: "S2",
    title: "test",
    causal_explanation: "test",
    symptom_finding_ids: ["f1"],
    remediation_blueprint: {
      canonical_target: "missing-owner:test",
      strategy_summary: "test",
      ordered_steps: ["review"],
      preserve: [],
      formal_exit_assertion: "assertion",
    },
    commercial_playbook_slot: slot,
  });
  expect(valid, JSON.stringify(validateRootCause.errors?.slice(0, 3))).toBe(true);
}

describe("read-only playbook catalog", () => {
  it("covers all registered rules with complete, unique and non-sensitive definitions", () => {
    const ids = new Set(PLAYBOOK_CATALOG.map((entry) => entry.playbook_id));
    const signatures = new Set(PLAYBOOK_CATALOG.map((entry) => entry.phenomenon_signature));
    expect(ids.size).toBe(PLAYBOOK_CATALOG.length);
    expect(signatures.size).toBe(PLAYBOOK_CATALOG.length);

    const applicable = PLAYBOOK_CATALOG.flatMap((entry) => entry.applicable_rule_ids);
    for (const rule of RULES) expect(applicable).toContain(rule.id);
    for (const entry of PLAYBOOK_CATALOG) {
      expect(entry.playbook_id).toMatch(/^seg-pro\.[a-z0-9-]+$/);
      expect(entry.phenomenon_signature).toMatch(/^[a-z0-9-]+$/);
      if (entry.playbook_id === "seg-pro.general-architecture-convergence") {
        expect(entry.applicable_rule_ids).toEqual([]);
      } else {
        expect(entry.applicable_rule_ids.length).toBeGreaterThan(0);
      }
      expect(entry.strategy_summary.length).toBeGreaterThan(0);
      expect(entry.ordered_steps.length).toBeGreaterThan(0);
      expect(entry.preserve_requirements.length).toBeGreaterThan(0);
      expect(entry.formal_exit_assertion.length).toBeGreaterThan(0);
      expect(entry.execution_mode).toBe("blueprint_only_no_code_mutation");
      expect(new Set(entry.preserve_requirements).size).toBe(entry.preserve_requirements.length);
      expectValidSlot({
        phenomenon_signature: entry.phenomenon_signature,
        playbook_id: entry.playbook_id,
        execution_mode: entry.execution_mode,
      });
    }

    const serialized = JSON.stringify(PLAYBOOK_CATALOG);
    expect(serialized).not.toMatch(/11639|12359|12462|gh:pr|acme|\/Users\//);
  });

  it("preserves the established clone, in-flight foundation and scope identifiers", () => {
    const clone = selectPlaybook({ ruleId: "cluster.boilerplate-clone-wave" });
    expect(clone).toMatchObject({
      phenomenon_signature: "cross-module-primitive-clone-wave",
      playbook_id: "seg-pro.converge-scattered-io-primitive",
    });
    const foundation = selectPlaybook({ signature: "cross-module-primitive-clone-with-in-flight-foundation" });
    expect(foundation.playbook_id).toBe("seg-pro.converge-scattered-io-primitive");
    const scope = selectPlaybook({ ruleId: "budget.pr-scope-circuit-breaker" });
    expect(scope).toMatchObject({
      phenomenon_signature: "pr-scope-goal-drift",
      playbook_id: "seg-pro.scope-goal-alignment",
    });
  });

  it("normalizes known phenomena independently of target, PR, ordering and selection details", () => {
    const first = {
      ruleId: "cluster.boilerplate-clone-wave",
      category: "E2",
      level: "L0_ARCHITECTURE",
      target: "src/a/runtime.ts",
      pullRequest: 11639,
    };
    const second = {
      pullRequest: 99999,
      target: "src/b/other.ts",
      level: "L0_ARCHITECTURE",
      category: "E2",
      ruleId: "cluster.boilerplate-clone-wave",
    };
    expect(normalizePhenomenonSignature(first)).toBe("cross-module-primitive-clone-wave");
    expect(normalizePhenomenonSignature(second)).toBe(normalizePhenomenonSignature(first));
    expect(resolvePlaybook(second)).toEqual(selectPlaybook(first));
  });

  it("uses the generic definition without echoing unknown raw phenomena", () => {
    const raw = "pr-12462 /Users/example/private.ts gh:pr:12359";
    for (const selection of [
      { ruleId: "unknown.private-rule", category: "E99" },
      { category: "E99", level: "L9" },
      { signature: raw },
      raw,
    ]) {
      const entry = selectPlaybook(selection);
      expect(entry.playbook_id).toBe("seg-pro.general-architecture-convergence");
      expect(entry.phenomenon_signature).toBe("general-architecture-convergence");
      expect(normalizePhenomenonSignature(selection)).toBe("general-architecture-convergence");
      expect(JSON.stringify(entry)).not.toContain("private.ts");
      expect(JSON.stringify(entry)).not.toContain("/Users/");
      expect(JSON.stringify(entry)).not.toContain("12462");
    }
  });
});
