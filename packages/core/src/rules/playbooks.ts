import { RULES } from "./registry.js";

export type PlaybookRootLevel = "L0_ARCHITECTURE" | "L1_MODULE_CONTRACT" | "ANY";
export type PlaybookExecutionMode = "blueprint_only_no_code_mutation";

export interface PlaybookDefinition {
  playbook_id: string; phenomenon_signature: string;
  additional_signatures?: readonly string[]; applicable_rule_ids: readonly string[];
  root_level: PlaybookRootLevel; strategy_summary: string;
  ordered_steps: readonly string[]; preserve_requirements: readonly string[];
  formal_exit_assertion: string; execution_mode: PlaybookExecutionMode;
}

export interface PlaybookSelection {
  ruleId?: string; rule_id?: string; category?: string; level?: string;
  signature?: string; phenomenon_signature?: string;
  target?: string; pullRequest?: number;
}

export interface PlaybookSlot {
  phenomenon_signature: string; playbook_id: string; execution_mode: PlaybookExecutionMode;
}

type PlaybookSeed = Omit<PlaybookDefinition, "execution_mode">;

const COMPATIBILITY_PRESERVE = [
  "preserve caller-visible behavior and migration compatibility",
  "protect independent orthogonal hunks and legitimate variants",
];

function playbook(seed: PlaybookSeed): PlaybookDefinition {
  return { ...seed, execution_mode: "blueprint_only_no_code_mutation" };
}

export const PLAYBOOK_CATALOG: readonly PlaybookDefinition[] = [
  playbook({
    playbook_id: "seg-pro.converge-scattered-io-primitive",
    phenomenon_signature: "cross-module-primitive-clone-wave",
    additional_signatures: ["cross-module-primitive-clone-with-in-flight-foundation"],
    applicable_rule_ids: ["cluster.boilerplate-clone-wave"],
    root_level: "L0_ARCHITECTURE",
    strategy_summary: "Converge repeated implementations onto one authoritative owner in a separate migration slice.",
    ordered_steps: [
      "Review preserved hunks and keep unrelated behavior unchanged.",
      "Establish {target} as the single authoritative implementation owner, or re-sequence its matching foundation.",
      "Migrate callers and remove superseded copies without mixing in unrelated fixes.",
    ],
    preserve_requirements: COMPATIBILITY_PRESERVE,
    formal_exit_assertion: "owner_count({target}) == 1 && callers_migrated_to({target}) == all",
  }),
  playbook({
    playbook_id: "seg-pro.resolve-duplicate-topic-foundation",
    phenomenon_signature: "duplicate-topic-in-flight-wave",
    applicable_rule_ids: ["cluster.duplicate-topic-in-flight"],
    root_level: "L0_ARCHITECTURE",
    strategy_summary: "Sequence overlapping in-flight work around one shared foundation instead of merging independent topic owners.",
    ordered_steps: [
      "Compare topic boundaries and identify the shared dependency.",
      "Re-sequence or explicitly accept overlapping work before choosing a canonical owner.",
      "Close superseded topics only after their callers migrate.",
    ],
    preserve_requirements: COMPATIBILITY_PRESERVE,
    formal_exit_assertion: "topic_owner_count == 1 && all_in_flight_dependencies_are_accepted_or_resequenced",
  }),
  playbook({
    playbook_id: "seg-pro.resolve-symbol-collision",
    phenomenon_signature: "cross-module-symbol-collision",
    applicable_rule_ids: ["cluster.exact-symbol-collision"],
    root_level: "L1_MODULE_CONTRACT",
    strategy_summary: "Separate accidental symbol collisions from intentional shared contracts and converge only true duplicates.",
    ordered_steps: [
      "Resolve each colliding symbol to its module and semantic owner.",
      "Rename unrelated collisions or migrate true duplicates to one exported contract.",
      "Rebuild downstream references and remove obsolete exports.",
    ],
    preserve_requirements: ["preserve intentional overloads and platform-specific symbol variants", ...COMPATIBILITY_PRESERVE],
    formal_exit_assertion: "each_exported_symbol_has_one_unambiguous_owner && all_references_resolve",
  }),
  playbook({
    playbook_id: "seg-pro.align-cross-runtime-vocabulary",
    phenomenon_signature: "cross-runtime-contract-vocabulary-drift",
    applicable_rule_ids: ["vocab.contract-symmetry-broken", "vocab.cross-runtime-twin-drift"],
    root_level: "ANY",
    strategy_summary: "Restore one contract vocabulary across runtime boundaries without forcing unrelated runtime semantics to merge.",
    ordered_steps: [
      "Compare producer, consumer and cross-runtime contract fields.",
      "Identify whether the drift is a missing mapping or an intentional runtime-specific extension.",
      "Update the shared contract and every synchronized adapter together.",
    ],
    preserve_requirements: ["preserve intentional runtime-specific fields and compatibility aliases"],
    formal_exit_assertion: "shared_contract_fields_match_across_runtimes && all_mappings_are_explicit",
  }),
  playbook({
    playbook_id: "seg-pro.restore-architecture-boundary",
    phenomenon_signature: "architecture-boundary-bypass-wave",
    applicable_rule_ids: [
      "arch.forbidden-layer-import",
      "arch.pure-layer-io-import",
      "arch.adapter-bypass-surface",
    ],
    root_level: "L0_ARCHITECTURE",
    strategy_summary: "Move blocked dependencies behind the declared port or adapter and restore the intended dependency direction.",
    ordered_steps: [
      "Identify the forbidden edge and the owning architectural layer.",
      "Introduce or reuse the narrow declared adapter at the boundary.",
      "Migrate callers and remove the bypassing imports.",
    ],
    preserve_requirements: ["preserve legitimate composition-root wiring and platform adapters"],
    formal_exit_assertion: "forbidden_import_count == 0 && all_external_effects_cross_declared_ports",
  }),
  playbook({
    playbook_id: "seg-pro.close-coverage-denominator-gap",
    phenomenon_signature: "coverage-denominator-gap",
    applicable_rule_ids: ["gov.coverage-denominator-gap"],
    root_level: "L0_ARCHITECTURE",
    strategy_summary: "Make the measured denominator explicit so omitted modules cannot appear as verified coverage.",
    ordered_steps: [
      "Enumerate all required production and test sources in the denominator.",
      "Classify excluded paths with an explicit accepted reason.",
      "Recompute coverage and fail closed for unclassified omissions.",
    ],
    preserve_requirements: ["preserve explicitly accepted generated or vendored-source exclusions"],
    formal_exit_assertion: "every_required_source_is_classified && unclassified_denominator_gaps == 0",
  }),
  playbook({
    playbook_id: "seg-pro.retire-dead-and-residual-references",
    phenomenon_signature: "retirement-residual-reference-wave",
    applicable_rule_ids: [
      "prose.dead-code-or-spec-reference",
      "retire.retired-path-reintroduced",
      "retire.symbol-residual-reference",
      "polyfill.retirement-ready",
    ],
    root_level: "ANY",
    strategy_summary: "Complete retirement by removing residual references while preserving accepted migration history.",
    ordered_steps: [
      "Confirm the retired path or symbol and its replacement owner.",
      "Migrate live references and delete reintroduced compatibility copies.",
      "Update active specifications and retain only intentional historical records.",
    ],
    preserve_requirements: ["preserve immutable historical decisions and intentional migration aliases"],
    formal_exit_assertion: "active_residual_references == 0 && retired_paths_remain_absent",
  }),
  playbook({
    playbook_id: "seg-pro.restore-ratchet-and-shortcut-discipline",
    phenomenon_signature: "complexity-ratchet-or-expired-shortcut",
    applicable_rule_ids: [
      "ratchet.module-ceiling-exceeded",
      "ratchet.shortcut-expired-or-malformed",
      "prose.active-adr-ceiling-warning",
    ],
    root_level: "L1_MODULE_CONTRACT",
    strategy_summary: "Restore the approved size or decision ceiling and replace expired shortcuts with a bounded follow-up owner.",
    ordered_steps: [
      "Separate genuine new responsibility from incidental growth.",
      "Extract a focused owner or renew the explicit exception with evidence.",
      "Remove expired shortcut markers and rerun the ratchet.",
    ],
    preserve_requirements: ["preserve accepted temporary exceptions that have not expired"],
    formal_exit_assertion: "module_size_within_ratchet && valid_shortcut_metadata && active_decision_ceiling_accepted",
  }),
  playbook({
    playbook_id: "seg-pro.scope-goal-alignment",
    phenomenon_signature: "pr-scope-goal-drift",
    applicable_rule_ids: ["budget.pr-scope-circuit-breaker"],
    root_level: "L1_MODULE_CONTRACT",
    strategy_summary: "Keep the change non-blocking; confirm the declared goal and split unrelated changes before later convergence.",
    ordered_steps: [
      "Review preserved hunks and compare them with the declared PR goal.",
      "Split unrelated scope or obtain explicit acceptance for the expansion.",
      "Re-run the scope budget after the goal boundary is restored.",
    ],
    preserve_requirements: ["preserve independent fixes and explicitly accepted goal-related scope"],
    formal_exit_assertion: "PR goal alignment is confirmed and unrelated scope is split or explicitly accepted",
  }),
  playbook({
    playbook_id: "seg-pro.restore-verification-safety-net",
    phenomenon_signature: "never-cut-assertion-or-verification-gap",
    applicable_rule_ids: ["gov.never-cut-assertion-removed", "verify.stateless-mock-or-empty-test"],
    root_level: "ANY",
    strategy_summary: "Restore required assertions and meaningful verification before treating a simplification as safe.",
    ordered_steps: [
      "Identify the removed invariant or empty test boundary.",
      "Restore a behavioral assertion that can fail for the intended regression.",
      "Keep stateless doubles limited to the external boundary they replace.",
    ],
    preserve_requirements: ["preserve legitimate test refactors that retain equivalent failing coverage"],
    formal_exit_assertion: "all_never_cut_assertions_are_enforced && empty_or_stateless_false_positive_tests == 0",
  }),
  playbook({
    playbook_id: "seg-pro.remove-runtime-and-secret-pollution",
    phenomenon_signature: "runtime-or-secret-tracked",
    applicable_rule_ids: ["pollute.runtime-or-secret-tracked"],
    root_level: "L0_ARCHITECTURE",
    strategy_summary: "Remove generated runtime state and exposed secrets from the change without rewriting unrelated history automatically.",
    ordered_steps: [
      "Classify the tracked runtime artifact or secret location.",
      "Remove it from the proposed change and rotate any exposed credential through the owning process.",
      "Restore ignore or generation controls and verify no secret content is emitted.",
    ],
    preserve_requirements: ["preserve intentionally tracked sanitized fixtures and public configuration examples"],
    formal_exit_assertion: "runtime_pollution == 0 && exposed_secrets_are_rotated_and_absent",
  }),
  playbook({
    playbook_id: "seg-pro.restore-fail-closed-policy-baseline",
    phenomenon_signature: "policy-or-baseline-fail-open",
    applicable_rule_ids: ["gov.fail-closed-baseline-missing", "gov.policy-or-baseline-mutation"],
    root_level: "L0_ARCHITECTURE",
    strategy_summary: "Restore an approved policy baseline and make missing or mutated governance evidence fail closed.",
    ordered_steps: [
      "Identify the missing baseline or unauthorized policy delta.",
      "Restore the approved source and require explicit review for intentional changes.",
      "Verify that absent evidence cannot be interpreted as a clean result.",
    ],
    preserve_requirements: ["preserve reviewed and explicitly approved policy migrations"],
    formal_exit_assertion: "required_baselines_present && policy_mutations_have_approval && missing_evidence_fails_closed",
  }),
  playbook({
    playbook_id: "seg-pro.reduce-cold-start-surface",
    phenomenon_signature: "cold-start-or-surface-budget-overrun",
    applicable_rule_ids: ["arch.surface-thickness-warning", "prose.cold-start-budget-exceeded"],
    root_level: "L1_MODULE_CONTRACT",
    strategy_summary: "Thin the eager entry surface and move non-critical work behind its existing lazy boundary.",
    ordered_steps: [
      "Measure the entry surface and cold-start contributors.",
      "Remove unrelated eager exports or defer non-critical initialization.",
      "Recheck the budget while preserving required public entry behavior.",
    ],
    preserve_requirements: ["preserve required public exports and startup-critical behavior"],
    formal_exit_assertion: "cold_start_within_budget && entry_surface_within_limit && public_contract_tests_pass",
  }),
  playbook({
    playbook_id: "seg-pro.general-architecture-convergence",
    phenomenon_signature: "general-architecture-convergence",
    applicable_rule_ids: [],
    root_level: "ANY",
    strategy_summary: "Investigate the shared dependency and define one bounded convergence owner before changing code.",
    ordered_steps: [
      "Review the preserved symptoms and independent hunks.",
      "Confirm the canonical owner and migration boundary from local evidence.",
      "Migrate callers and verify the resulting invariants in a dedicated change.",
    ],
    preserve_requirements: COMPATIBILITY_PRESERVE,
    formal_exit_assertion: "canonical_owner_confirmed && callers_migrated && preserved_behavior_verified",
  }),
];

const GENERIC_PLAYBOOK = PLAYBOOK_CATALOG[PLAYBOOK_CATALOG.length - 1]!; const knownRuleIds = new Set(RULES.map((rule) => rule.id));

function signatures(entry: PlaybookDefinition): readonly string[] {
  return [entry.phenomenon_signature, ...(entry.additional_signatures ?? [])];
}
function ruleId(input: PlaybookSelection): string | undefined {
  return input.ruleId ?? input.rule_id;
}

export function selectPlaybook(input: PlaybookSelection | string = {}): PlaybookDefinition {
  const selection = typeof input === "string" ? { signature: input } : input;
  const requestedSignature = selection.signature ?? selection.phenomenon_signature;
  if (requestedSignature !== undefined) {
    const normalized = requestedSignature.trim();
    return PLAYBOOK_CATALOG.find((entry) => signatures(entry).includes(normalized)) ?? GENERIC_PLAYBOOK;
  }

  const requestedRule = ruleId(selection);
  if (requestedRule !== undefined) {
    if (!knownRuleIds.has(requestedRule)) return GENERIC_PLAYBOOK;
    return PLAYBOOK_CATALOG.find((entry) => entry.applicable_rule_ids.includes(requestedRule))
      ?? GENERIC_PLAYBOOK;
  }

  if (selection.category !== undefined) {
    const rules = RULES.filter((rule) => rule.category === selection.category).map((rule) => rule.id);
    if (rules.length === 0) return GENERIC_PLAYBOOK;
    return PLAYBOOK_CATALOG.find((entry) => rules.some((id) => entry.applicable_rule_ids.includes(id)))
      ?? GENERIC_PLAYBOOK;
  }

  return GENERIC_PLAYBOOK;
}

export function resolvePlaybook(input: PlaybookSelection | string = {}): PlaybookDefinition { return selectPlaybook(input); }

export function normalizePhenomenonSignature(input: PlaybookSelection | string = {}): string {
  const selection = typeof input === "string" ? { signature: input } : input;
  const entry = selectPlaybook(selection);
  const requestedSignature = selection.signature ?? selection.phenomenon_signature;
  if (requestedSignature !== undefined && entry !== GENERIC_PLAYBOOK) return requestedSignature.trim();
  return entry.phenomenon_signature;
}

export function playbookSlot(input: PlaybookSelection | string = {}): PlaybookSlot {
  const entry = selectPlaybook(input);
  return {
    phenomenon_signature: normalizePhenomenonSignature(input),
    playbook_id: entry.playbook_id,
    execution_mode: entry.execution_mode,
  };
}
