import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stableStringify } from "@seg/core";
import {
  aggregateRuleFeedback,
  applyRuleFeedback,
  InputError,
  promoteRule,
} from "@seg/app";
import type { ParsedCli } from "./cli-options.js";

function readJson(path: string): unknown {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch {
    throw new InputError("input_io_error", `cannot read input file: ${path}`);
  }
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new InputError("invalid_json", `invalid JSON input: ${path}`);
  }
}

function rootCauseIds(report: unknown): string[] {
  if (!report || typeof report !== "object" || !Array.isArray((report as { root_causes?: unknown }).root_causes)) {
    throw new InputError("invalid_frozen_report", "report.root_causes must be an array");
  }
  const roots = (report as { root_causes: Array<{ root_cause_id?: unknown }> }).root_causes;
  return roots.map((root) => {
    if (typeof root?.root_cause_id !== "string" || root.root_cause_id.length === 0) {
      throw new InputError("invalid_frozen_report", "report root_cause_id is required");
    }
    return root.root_cause_id;
  });
}

export function runRuleFeedback(values: ParsedCli["values"]): number {
  if (!values.input) throw new InputError("missing_input", "rule feedback requires --input <file>");
  if (values.format !== "json") throw new InputError("unsupported_format", "rule feedback supports --format json");
  const cwd = values.cwd ?? process.cwd();
  const inputPath = resolve(cwd, values.input);
  const input = readJson(inputPath);
  const knownRootCauseIds = values.report
    ? rootCauseIds(readJson(resolve(cwd, values.report)))
    : undefined;
  const report = aggregateRuleFeedback(input, {
    ...(values["as-of"] ? { asOf: values["as-of"] } : {}),
    ...(values["window-days"] ? { windowDays: Number(values["window-days"]) } : {}),
    ...(knownRootCauseIds ? { knownRootCauseIds } : {}),
  });
  const result = applyRuleFeedback(cwd, report, values.apply === true);
  process.stdout.write(`${stableStringify(result)}\n`);
  return 0;
}

export function runRulePromotion(values: ParsedCli["values"]): number {
  if (!values.rule) throw new InputError("missing_rule", "rule promote requires --rule <id>");
  if (!values.evidence) throw new InputError("missing_evidence", "rule promote requires --evidence <file>");
  if (values.format !== "json") throw new InputError("unsupported_format", "rule promote supports --format json");
  const cwd = values.cwd ?? process.cwd();
  const evidence = readJson(resolve(cwd, values.evidence));
  const result = promoteRule({ cwd, ruleId: values.rule, evidence });
  process.stdout.write(`${stableStringify(result)}\n`);
  return 0;
}
