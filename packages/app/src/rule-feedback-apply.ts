import { stableStringify, type RuleOverride } from "@seg/core";
import { readRuleOverrides, ruleOverridePath, writeRuleOverride } from "@seg/infra";
import type { RuleFeedbackReport, RuleFeedbackSummary } from "./rule-feedback.js";

export interface AppliedFeedbackRule extends RuleFeedbackSummary {
  window: RuleFeedbackReport["window"];
  changed: boolean;
  lifecycle: "shadow" | null;
}

export interface AppliedFeedbackReport extends Omit<RuleFeedbackReport, "rules"> {
  applied: boolean;
  override_path: string;
  rules: AppliedFeedbackRule[];
}

export function applyRuleFeedback(
  cwd: string,
  report: RuleFeedbackReport,
  apply: boolean,
): AppliedFeedbackReport {
  const current = apply ? readRuleOverrides(cwd) : {};
  const rules = report.rules.map((summary): AppliedFeedbackRule => {
    const desired: RuleOverride = {
      enabled: false,
      lifecycle: "shadow",
      reason: `rule_feedback_overturned_rate=${summary.rate ?? 0};window=${report.window.start}/${report.window.end}`,
    };
    const changed = apply && summary.would_demote
      && stableStringify(current[summary.rule_id] ?? null) !== stableStringify(desired);
    if (changed) writeRuleOverride(cwd, summary.rule_id, desired);
    return {
      ...summary,
      window: report.window,
      changed,
      lifecycle: summary.would_demote ? "shadow" : null,
    };
  });
  return {
    ...report,
    applied: apply,
    override_path: ruleOverridePath(cwd),
    rules,
  };
}
