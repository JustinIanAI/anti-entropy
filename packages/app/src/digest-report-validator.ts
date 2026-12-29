import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import formatsPlugin from "ajv-formats";
import { validateReportSemantics, type EvaluationReport } from "@seg/core";
import type { ValidateFunction } from "ajv";

const addFormats = formatsPlugin as unknown as (ajv: Ajv2020) => void;
let validator: ValidateFunction | undefined;

export interface DigestReportValidation {
  report?: EvaluationReport;
  schemaError?: string;
  semanticErrors: string[];
}

export function validateDigestReport(value: unknown): DigestReportValidation {
  const validate = reportValidator();
  if (!validate(value)) {
    const first = validate.errors?.slice(0, 2).map((error) =>
      `${error.instancePath || "/"} ${error.message ?? "invalid"}`.trim(),
    ).join("; ");
    return { schemaError: first ?? "report does not match seg_evaluation_report_v1", semanticErrors: [] };
  }
  const report = value as EvaluationReport;
  return { report, semanticErrors: validateReportSemantics(report) };
}

function reportValidator(): ValidateFunction {
  if (validator) return validator;
  const root = readSchema();
  const definition = root.$defs?.seg_evaluation_report_v1 as object | undefined;
  if (!definition) throw new Error("evaluation report schema definition unavailable");
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  validator = ajv.compile({ ...definition, $defs: root.$defs });
  return validator;
}

function readSchema(): { $defs?: Record<string, unknown> } {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const path = resolve(directory, "schemas/seg-protocols-v1.schema.json");
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as { $defs?: Record<string, unknown> };
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error("seg-protocols-v1.schema.json unavailable");
}
