import type { RuleLifecycle } from "../contracts/types.js";

export interface RuleDefinition {
  id: string;
  version: string;
  tree_level: "L0" | "L1" | "L2";
  category: string;
  default_severity: "S0" | "S1" | "S2" | "S3";
  detection_method: "formal" | "deterministic" | "structural" | "hybrid";
  lifecycle: RuleLifecycle;
  enabledByDefault: boolean;
}

type RuleTuple = [id: string, level: RuleDefinition["tree_level"], method: RuleDefinition["detection_method"]];

const ruleTuples: RuleTuple[] = [
  ["gov.fail-closed-baseline-missing", "L0", "formal"],
  ["gov.policy-or-baseline-mutation", "L0", "deterministic"],
  ["pollute.runtime-or-secret-tracked", "L0", "deterministic"],
  ["gov.coverage-denominator-gap", "L0", "formal"],
  ["arch.forbidden-layer-import", "L0", "formal"],
  ["arch.pure-layer-io-import", "L0", "formal"],
  ["arch.adapter-bypass-surface", "L0", "hybrid"],
  ["vocab.contract-symmetry-broken", "L0", "hybrid"],
  ["prose.dead-code-or-spec-reference", "L1", "hybrid"],
  ["prose.active-adr-ceiling-warning", "L1", "deterministic"],
  ["ratchet.module-ceiling-exceeded", "L1", "deterministic"],
  ["ratchet.shortcut-expired-or-malformed", "L1", "deterministic"],
  ["retire.retired-path-reintroduced", "L0", "formal"],
  ["arch.surface-thickness-warning", "L1", "deterministic"],
  ["budget.pr-scope-circuit-breaker", "L1", "deterministic"],
  ["cluster.boilerplate-clone-wave", "L2", "structural"],
  ["gov.never-cut-assertion-removed", "L0", "formal"],
  ["verify.stateless-mock-or-empty-test", "L2", "hybrid"],
  ["prose.cold-start-budget-exceeded", "L1", "deterministic"],
  ["cluster.exact-symbol-collision", "L2", "structural"],
  ["cluster.duplicate-topic-in-flight", "L2", "hybrid"],
  ["polyfill.retirement-ready", "L1", "hybrid"],
  ["vocab.cross-runtime-twin-drift", "L1", "hybrid"],
  ["retire.symbol-residual-reference", "L1", "formal"],
];

export const RULES: RuleDefinition[] = ruleTuples.map(([id, tree_level, detection_method], index) => ({
  id,
  version: "1.0.0",
  tree_level,
  category: `E${(index % 12) + 1}`,
  default_severity: id.startsWith("gov.") || id.startsWith("retire.") ? "S1" : "S2",
  detection_method,
  lifecycle: "shadow",
  enabledByDefault: true,
}));

export interface RuleOverride {
  enabled: boolean;
  lifecycle: RuleLifecycle;
  reason: string;
}

export function applyRuleOverrides(
  rules: readonly RuleDefinition[],
  overrides: Readonly<Record<string, RuleOverride>>,
): RuleDefinition[] {
  return rules.map((rule) => {
    const override = overrides[rule.id];
    return override ? { ...rule, enabledByDefault: override.enabled, lifecycle: override.lifecycle } : { ...rule };
  });
}
