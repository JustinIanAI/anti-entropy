import { validateReportSemantics, type EvaluationReport } from "@seg/core";
import { InputError } from "@seg/app/errors";

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseLocalReviewInput(text: string): EvaluationReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new InputError(
      "invalid_json",
      error instanceof Error ? error.message : "local review input is not JSON",
    );
  }
  const report = isObject(parsed) && "report" in parsed ? parsed.report : parsed;
  if (!isObject(report)
    || report.schema_version !== "seg_evaluation_report_v1"
    || !isObject(report.snapshot)
    || !Array.isArray(report.findings)
    || !Array.isArray(report.root_causes)
    || !Array.isArray(report.ambiguous_obligations)
    || !Array.isArray(report.detector_errors)
    || !isObject(report.data_completeness)) {
    throw new InputError("invalid_report_schema", "local review input is not an evaluation report");
  }
  const errors = validateReportSemantics(report as unknown as EvaluationReport);
  if (errors.length > 0) {
    throw new InputError("invalid_report_reference", errors.join("; "));
  }
  return report as unknown as EvaluationReport;
}
