import type { EvaluationReport } from "./types.js";

function sortObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObject);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, sortObject(record[key])]),
    );
  }
  return value;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(sortObject(value));
}

export function withoutTelemetry(report: EvaluationReport): Omit<EvaluationReport, "telemetry"> {
  const { telemetry: _telemetry, ...stable } = report;
  return stable;
}
