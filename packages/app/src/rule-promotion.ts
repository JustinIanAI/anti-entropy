import { RULES, stableStringify, type RuleOverride } from "@seg/core";
import { readRuleOverrides, ruleOverridePath, writeRuleOverride } from "@seg/infra";
import { InputError } from "./errors.js";
import { binomialFprUpperBound } from "./binomial-fpr.js";

export type PromotionTarget = "advisory_review" | "convergence_digest";
export type PromotionChannel = "formal" | "empirical" | "root_cause";

export interface PromotionDecision {
  eligible: boolean;
  reason: string;
  rule_id: string;
  rule_revision: string | null;
  target: PromotionTarget | null;
  lifecycle: PromotionTarget | null;
  channel: PromotionChannel | null;
  manifest_sha256: string | null;
  label_panel_hash: string | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function reason(
  base: Omit<PromotionDecision, "eligible" | "reason">,
  code: string,
): PromotionDecision {
  return { ...base, eligible: false, reason: code };
}

function pass(base: Omit<PromotionDecision, "eligible" | "reason">): PromotionDecision {
  return { ...base, eligible: true, reason: "evidence_gates_passed" };
}

export function evaluateRulePromotion(request: { ruleId: string; evidence: unknown }): PromotionDecision {
  const evidence = request.evidence && typeof request.evidence === "object" && !Array.isArray(request.evidence)
    ? request.evidence as Record<string, unknown>
    : {};
  const rule = RULES.find((item) => item.id === request.ruleId);
  const target: PromotionTarget | null = evidence.target === "advisory_review" || evidence.target === "convergence_digest"
    ? evidence.target : null;
  const channel: PromotionChannel | null = evidence.channel === "formal" || evidence.channel === "empirical" || evidence.channel === "root_cause"
    ? evidence.channel : null;
  const base = {
    rule_id: request.ruleId,
    rule_revision: text(evidence.rule_version),
    target,
    lifecycle: target,
    channel,
    manifest_sha256: text(evidence.manifest_sha256),
    label_panel_hash: text(evidence.label_panel_hash),
  };
  if (!rule) return reason(base, "unknown_rule");
  if (evidence.schema_version !== "seg_rule_promotion_evidence_v1") return reason(base, "unsupported_evidence_schema");
  if (evidence.rule_id !== request.ruleId) return reason(base, "rule_id_mismatch");
  if (!target) return reason(base, "invalid_promotion_target");
  if (!channel) return reason(base, "invalid_promotion_channel");
  if (evidence.rule_version !== rule.version) return reason(base, "rule_revision_mismatch");
  if (!/^[a-f0-9]{64}$/i.test(base.manifest_sha256 ?? "")) return reason(base, "manifest_sha256_required");
  if (!/^[a-f0-9]{64}$/i.test(base.label_panel_hash ?? "")) return reason(base, "label_panel_hash_required");
  if (!text(evidence.engine_revision)) return reason(base, "engine_revision_required");

  if (channel === "formal") {
    if (evidence.evidence_class !== "real_shadow") return reason(base, "real_shadow_evidence_required");
    const formal = evidence.formal && typeof evidence.formal === "object"
      ? evidence.formal as Record<string, unknown> : {};
    if (formal.shortest_counterexample !== true || formal.input_self_defense !== true
      || formal.hard_negative_zero_fp !== true) return reason(base, "formal_self_defense_incomplete");
    if (formal.legal_variants !== true) return reason(base, "formal_legal_variant_failures");
    if (!Number.isInteger(formal.shadow_negative_prs) || (formal.shadow_negative_prs as number) < 1) {
      return reason(base, "real_shadow_evidence_required");
    }
    if (formal.shadow_false_positives !== 0) return reason(base, "real_shadow_negative_false_positives_not_zero");
    return pass(base);
  }

  if (evidence.evidence_class !== "external_blind") return reason(base, "external_evidence_required");
  const attestations = evidence.attestations && typeof evidence.attestations === "object"
    ? evidence.attestations as Record<string, unknown> : {};
  if (attestations.independent_holdout !== true) return reason(base, "independent_holdout_attestation_required");
  if (attestations.annotation_development_separated !== true) {
    return reason(base, "annotation_development_separated_attestation_required");
  }
  if (attestations.blind_judge !== true) return reason(base, "blind_judge_attestation_required");
  if (attestations.annotator_count === 1) return reason(base, "non_final_calibration_only");
  if (!Number.isInteger(attestations.annotator_count) || (attestations.annotator_count as number) < 2) {
    return reason(base, "annotator_count_required");
  }
  const shadow = evidence.shadow && typeof evidence.shadow === "object"
    ? evidence.shadow as Record<string, unknown> : {};
  if (shadow.evidence_class !== "real_shadow"
    || typeof shadow.negative_prs !== "number" || shadow.negative_prs < 1) {
    return reason(base, "real_shadow_evidence_required");
  }
  if (shadow.false_positives !== 0) return reason(base, "real_shadow_negative_false_positives_not_zero");
  const metrics = evidence.metrics && typeof evidence.metrics === "object"
    ? evidence.metrics as Record<string, unknown> : {};

  if (channel === "empirical") {
    if (metrics.hard_negative_failures !== 0) return reason(base, "hard_negative_failures_not_zero");
    if (metrics.obligation_overflows !== 0) return reason(base, "obligation_overflows_not_zero");
    const precision = number(metrics.finding_precision);
    const prPrecision = number(metrics.pr_precision);
    const fpr = number(metrics.fpr);
    if (precision === null || precision < 0.92) return reason(base, "finding_precision_below_0.92");
    if (prPrecision === null || prPrecision < 0.90) return reason(base, "pr_precision_below_0.90");
    if (fpr === null || fpr >= 0.05) return reason(base, "fpr_not_below_0.05");
    const n = number(metrics.negative_pr_count);
    const suppliedUpper = number(metrics.fpr_upper_bound);
    if (n === null || !Number.isInteger(n) || n < 1 || (fpr > 0 && suppliedUpper === null)) {
      return reason(base, "fpr_upper_bound_not_below_0.05");
    }
    const events = number(metrics.false_positive_negative_prs);
    if (events === null || !Number.isInteger(events) || events < 0 || events > n) {
      return reason(base, "fpr_false_positive_count_required");
    }
    if (Math.abs(fpr - events / n) > 1e-12) return reason(base, "fpr_count_mismatch");
    const upper = binomialFprUpperBound(events, n);
    if (upper === null || upper >= 0.05) return reason(base, "fpr_upper_bound_not_below_0.05");
    if (suppliedUpper !== null && Math.abs(upper - suppliedUpper) > 1e-12) {
      return reason(base, "fpr_upper_bound_mismatch");
    }
    return pass(base);
  }

  const folding = number(metrics.folding_accuracy);
  const minimum = target === "convergence_digest" ? 0.90 : 0.85;
  if (folding === null || folding < minimum) {
    return reason(base, target === "convergence_digest" ? "folding_full_below_0.90" : "folding_pilot_below_0.85");
  }
  if (number(metrics.citation_physical_validity) !== 1) return reason(base, "citation_validity_below_1");
  if (metrics.preserve_missed !== 0 || metrics.preserve_erased !== 0) return reason(base, "preserve_loss_not_zero");
  return pass(base);
}

export function promoteRule(request: { cwd: string; ruleId: string; evidence: unknown }) {
  const decision = evaluateRulePromotion(request);
  if (!decision.eligible || !decision.target) throw new InputError(decision.reason, decision.reason);
  const desired: RuleOverride = {
    enabled: true,
    lifecycle: decision.target,
    reason: `promoted:manifest=${decision.manifest_sha256};labels=${decision.label_panel_hash}`,
  };
  const current = readRuleOverrides(request.cwd)[request.ruleId];
  const changed = stableStringify(current ?? null) !== stableStringify(desired);
  if (changed) writeRuleOverride(request.cwd, request.ruleId, desired);
  return {
    ...decision,
    changed,
    override_path: ruleOverridePath(request.cwd),
  };
}
