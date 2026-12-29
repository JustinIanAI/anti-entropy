#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { evaluateBenchmark, InputError } from "@seg/app";

function usage(message) {
  process.stdout.write(`${JSON.stringify({
    status: "usage_error",
    reason: message ?? "usage_error",
    usage: "node scripts/evaluate-benchmark.mjs --manifest <external.json> --m1 <predictions.json> --m2 <predictions.json> [--labels <external.json>] [--format json]",
  }, null, 2)}\n`);
  process.exitCode = 2;
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) throw new Error("unexpected_argument");
    const [name, inline] = argument.slice(2).split("=", 2);
    if (inline !== undefined) values[name] = inline;
    else {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`missing_${name}`);
      values[name] = value;
      index += 1;
    }
  }
  return values;
}

function readJson(path) {
  if (!path) return { value: undefined, raw: undefined };
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new InputError("input_io_error", `input_io_error: cannot read ${path}`);
  }
  try {
    return { value: JSON.parse(raw), raw };
  } catch {
    throw new InputError("invalid_json", `invalid_json: ${path}`);
  }
}

let values;
try {
  values = parseArgs(process.argv.slice(2));
} catch (error) {
  usage(error.message);
  process.exit();
}
if (!values.manifest || !values.m1 || !values.m2 || (values.format ?? "json") !== "json") {
  usage(!values.manifest || !values.m1 || !values.m2 ? "missing_required_argument" : "unsupported_format");
  process.exit();
}

try {
  const manifest = readJson(values.manifest);
  const labels = readJson(values.labels);
  const m1 = readJson(values.m1);
  const m2 = readJson(values.m2);
  const report = evaluateBenchmark({
    manifest: manifest.value,
    manifestRaw: manifest.raw,
    labels: labels.value,
    labelsRaw: labels.raw,
    m1: m1.value,
    m2: m2.value,
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  const reason = error instanceof InputError ? error.code : "evaluation_input_error";
  const blocked = reason === "external_labels_required" || reason === "independent_holdout_required";
  process.stdout.write(`${JSON.stringify({
    status: blocked ? "blocked" : "input_error",
    reason,
    promotion_eligible: false,
    external_evidence_status: "blocked",
  }, null, 2)}\n`);
  process.exitCode = blocked ? 0 : 1;
}
