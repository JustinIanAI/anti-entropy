import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { stableStringify, type RuleOverride } from "@seg/core";
import { resolveGitCommonDir } from "../git/common-dir.js";

interface OverrideFile {
  schema_version: "seg_rule_overrides_v1";
  overrides: Record<string, RuleOverride>;
}

function isOverride(value: unknown): value is RuleOverride {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<RuleOverride>;
  return typeof candidate.enabled === "boolean" && typeof candidate.reason === "string" &&
    ["proposed", "shadow", "advisory_review", "convergence_digest", "deprecated"].includes(candidate.lifecycle ?? "");
}

export function ruleOverridePath(cwd: string, commonDir = resolveGitCommonDir(cwd)): string {
  return join(commonDir, "seg", "rule-overrides.json");
}

export function readRuleOverrides(cwd: string): Record<string, RuleOverride> {
  const path = ruleOverridePath(cwd);
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }

  const parsed = JSON.parse(source) as Partial<OverrideFile>;
  if (parsed.schema_version !== "seg_rule_overrides_v1" || !parsed.overrides || typeof parsed.overrides !== "object") {
    throw new Error(`invalid rule override file: ${path}`);
  }
  for (const [ruleId, override] of Object.entries(parsed.overrides)) {
    if (!isOverride(override)) throw new Error(`invalid rule override for ${ruleId}`);
  }
  return parsed.overrides;
}

export function writeRuleOverride(cwd: string, ruleId: string, override: RuleOverride): Record<string, RuleOverride> {
  const overrides = readRuleOverrides(cwd);
  if (stableStringify(overrides[ruleId] ?? null) === stableStringify(override)) return overrides;
  overrides[ruleId] = override;
  const sorted = Object.fromEntries(Object.entries(overrides).sort(([left], [right]) => left.localeCompare(right)));
  const path = ruleOverridePath(cwd);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const content: OverrideFile = { schema_version: "seg_rule_overrides_v1", overrides: sorted };
  writeFileSync(temporary, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
  return sorted;
}
