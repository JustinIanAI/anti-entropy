import type { EvaluationReport } from "@seg/core";
import type { ReportCompleteness } from "./report-assembler.js";

function volatileNotMeasured(value: string): boolean {
  return value === "open_pr_queue"
    || value === "native_receipts"
    || value.startsWith("open_pr_page_")
    || value.startsWith("open_pr_queue:")
    || value.startsWith("native_receipt:");
}

export function cacheSafeReport(report: EvaluationReport): EvaluationReport {
  return {
    ...report,
    data_completeness: {
      ...report.data_completeness,
      open_pr_queue: "unavailable",
      native_receipts: "off",
      not_measured: report.data_completeness.not_measured.filter((item) => !volatileNotMeasured(item)),
    },
  };
}

export function withLiveCompleteness(
  report: EvaluationReport,
  live: ReportCompleteness | undefined,
): EvaluationReport {
  if (!live) return report;
  const retained = report.data_completeness.not_measured.filter((item) => !volatileNotMeasured(item));
  const volatile = (live.not_measured ?? []).filter(volatileNotMeasured);
  return {
    ...report,
    data_completeness: {
      ...report.data_completeness,
      ...(live.open_pr_queue ? { open_pr_queue: live.open_pr_queue } : {}),
      ...(live.native_receipts ? { native_receipts: live.native_receipts } : {}),
      not_measured: [...new Set([...retained, ...volatile])],
    },
  };
}
