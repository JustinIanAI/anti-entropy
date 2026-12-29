import { RULES, type RuleOverride } from "@seg/core";
import { writeRuleOverride } from "@seg/infra";
import { InputError } from "@seg/app/errors";

export interface DemoteRuleInput {
  cwd: string;
  ruleId: string;
  reason: string;
}

export function demoteRule(input: DemoteRuleInput): RuleOverride & { schema_version: string; rule_id: string } {
  if (!RULES.some((rule) => rule.id === input.ruleId)) {
    throw new InputError("unknown_rule", `unknown rule: ${input.ruleId}`);
  }
  const reason = input.reason.trim();
  if (!reason) throw new InputError("missing_reason", "--reason must not be empty");

  const override: RuleOverride = { enabled: false, lifecycle: "shadow", reason };
  writeRuleOverride(input.cwd, input.ruleId, override);
  return { schema_version: "seg_rule_demotion_v1", rule_id: input.ruleId, ...override };
}
