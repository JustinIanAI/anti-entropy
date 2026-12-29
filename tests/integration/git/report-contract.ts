import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect } from "vitest";
import { validateReportSemantics, type EvaluationReport, type Finding } from "@seg/core";
import { projectRoot } from "./helpers.js";

const schema = JSON.parse(readFileSync(resolve(projectRoot, "schemas/seg-protocols-v1.schema.json"), "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validate = ajv.getSchema("https://seg.local/schemas/seg-protocols-v1.0.schema.json") ?? ajv.compile(schema);
const validateFinding = ajv.compile({ $ref: "#/$defs/segFinding", $defs: schema.$defs });

export function evidencePath(finding: Finding): string {
  const evidence = finding.evidence[0]!;
  const prefix = `git:${evidence.revision}:`;
  return evidence.uri.startsWith(prefix)
    ? evidence.uri.slice(prefix.length)
    : evidence.locator.replace(/:\d+(?:-\d+)?$/, "");
}

export function expectValidFinding(finding: Finding): void {
  expect(validateFinding(finding), JSON.stringify(validateFinding.errors?.slice(0, 5))).toBe(true);
}

export function expectValidEvaluationReport(value: unknown): EvaluationReport {
  expect(validate(value), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
  const report = value as EvaluationReport;
  expect(report.schema_version).toBe("seg_evaluation_report_v1");
  expect(validateReportSemantics(report)).toEqual([]);
  expect(report.verify_tree_summary.total_nodes).toBe(
    report.verify_tree_summary.pruned_clean_nodes
    + report.verify_tree_summary.verified_fact_nodes
    + report.verify_tree_summary.ambiguous_slice_nodes,
  );
  return report;
}

export function expectValidInputError(value: unknown): EvaluationReport {
  const report = expectValidEvaluationReport(value);
  expect(report.schema_version).toBe("seg_evaluation_report_v1");
  expect(report.analysis_status).toBe("input_error");
  expect(validateReportSemantics(report)).toEqual([]);
  expect(report.verify_tree_summary.total_nodes).toBeGreaterThanOrEqual(1);
  for (const bucket of Object.values(report.diff_buckets)) {
    expect(bucket).toEqual({ files: 0, additions: 0, deletions: 0, net_additions: 0 });
  }
  expect(report.data_completeness.entrypoint_coverage_ratio).toBe(0);
  expect(report.data_completeness.not_measured.length).toBeGreaterThan(0);
  expect(report.guidance.recommended_route).toBe("fix_input_source");
  return report;
}
