import { stableStringify } from "@seg/core/serialization";
import type { SnapshotBinding } from "@seg/core";
import type { ParsedCli } from "./cli-options.js";
import { UsageError } from "./cli-options.js";
import { readJson } from "./local-commands.js";

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function extractSnapshot(input: unknown): SnapshotBinding {
  if (isObject(input) && isObject(input.snapshot)) return input.snapshot as unknown as SnapshotBinding;
  if (isObject(input) && isObject(input.report) && isObject(input.report.snapshot)) {
    return input.report.snapshot as unknown as SnapshotBinding;
  }
  return input as SnapshotBinding;
}

export async function runVerifyCitations(parsed: ParsedCli): Promise<number> {
  const values = parsed.values;
  if (!values.input || !values.snapshot) {
    throw new UsageError("verify-citations requires --input <verdict.json|-> and --snapshot <report|snapshot.json>");
  }
  const cwd = values.cwd ?? process.cwd();
  const expectedPrNumber = values.pr === undefined ? undefined : Number(values.pr);
  if (expectedPrNumber !== undefined && (!Number.isInteger(expectedPrNumber) || expectedPrNumber <= 0)) {
    throw new UsageError("--pr must be a positive integer");
  }
  const verdict = readJson(cwd, values.input);
  const snapshot = extractSnapshot(readJson(cwd, values.snapshot));
  const [{ verifyCitations }, { createTreeSitterAstOracle }] = await Promise.all([
    import("@seg/app"),
    import("@seg/infra"),
  ]);
  const result = await verifyCitations({
    verdict,
    snapshot,
    cwd,
    oracle: createTreeSitterAstOracle(),
    ...(expectedPrNumber !== undefined ? { expectedPrNumber } : {}),
  });
  process.stdout.write(`${stableStringify(result)}\n`);
  return (values["strict-self-check"] || values.strict) && !result.all_valid ? 1 : 0;
}
