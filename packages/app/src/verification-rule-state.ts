import { RULES, type RuleOverride, type SnapshotBinding } from "@seg/core";
import { readRuleOverrides } from "@seg/infra";
import { InputError } from "./errors.js";
import type { TrustedConfig } from "./trusted-config.js";
import { createVerificationCacheKey } from "./verification-cache-key.js";
import { DETECTOR_VERSIONS } from "./detector-identity.js";

export function createVerificationRuleState(
  cwd: string,
  input: {
    snapshot: SnapshotBinding;
    inputHash: string;
    targetOid: string;
    config: TrustedConfig;
  },
): { ruleOverrides: Record<string, RuleOverride>; cacheKey: string } {
  let ruleOverrides: Record<string, RuleOverride>;
  try {
    ruleOverrides = readRuleOverrides(cwd);
  } catch {
    throw new InputError("rule_override_read_error", `cannot read rule overrides for ${cwd}`);
  }
  const trustedDisabled = Object.fromEntries((input.config.review.disabled_rules ?? []).map((entry) => [
    entry.rule_id,
    {
      enabled: false,
      lifecycle: "shadow" as const,
      reason: `trusted_review_policy: ${entry.reason}`,
    },
  ]));
  ruleOverrides = { ...ruleOverrides, ...trustedDisabled };
  const ruleVersions = Object.fromEntries(RULES.map((rule) => [rule.id, rule.version]));
  const cacheKey = createVerificationCacheKey({
    ...input, ruleVersions, detectorVersions: DETECTOR_VERSIONS, ruleOverrides,
  });
  return { ruleOverrides, cacheKey };
}
