import type { EvaluationReport } from "@seg/core";
import { validateDigestReport } from "./digest-report-validator.js";
import { compareText, digestHash } from "./digest-stable.js";
import { rfc3339Millis } from "./digest-time.js";
import type { DigestExclusion, EligibleDigestEntry } from "./digest-types.js";

interface TimeRange {
  asOfMs: number;
  sinceMs?: number;
}

export function selectEligibleEntries(
  rawEntries: unknown[],
  range: TimeRange,
): { selected: EligibleDigestEntry[]; exclusions: DigestExclusion[] } {
  const exclusions: DigestExclusion[] = [];
  const eligible: EligibleDigestEntry[] = [];

  for (const raw of rawEntries) {
    const entry = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const prNumber = entry.pr_number;
    const base = {
      ...(typeof entry.repository === "string" ? { repository: entry.repository } : {}),
      ...(typeof prNumber === "number" ? { pr_number: prNumber } : {}),
      ...(typeof entry.head_oid === "string" ? { head_oid: entry.head_oid } : {}),
    };
    if (typeof prNumber !== "number" || !Number.isInteger(prNumber) || prNumber < 1) {
      exclusions.push({ ...base, reason: "missing_pr_identity" });
      continue;
    }

    const validation = validateDigestReport(entry.report);
    if (!validation.report) {
      exclusions.push({ ...base, reason: "invalid_report_schema", detail: validation.schemaError });
      continue;
    }
    const report = validation.report;
    const snapshot = report.snapshot;
    const reportBase = {
      ...base,
      repository: typeof entry.repository === "string" ? entry.repository : snapshot.repository,
      target_content_oid: snapshot.target_content_oid ?? undefined,
      captured_at: snapshot.captured_at,
    };
    if (report.analysis_status === "input_error") {
      exclusions.push({ ...reportBase, reason: "input_error_report" });
      continue;
    }
    if (validation.semanticErrors.length > 0) {
      exclusions.push({
        ...reportBase,
        reason: "invalid_report_semantics",
        detail: validation.semanticErrors.slice(0, 3).join("; "),
      });
      continue;
    }
    if (report.data_completeness.git_trees !== "full" || report.data_completeness.formal_graph !== "full") {
      exclusions.push({ ...reportBase, reason: "critical_data_incomplete" });
      continue;
    }
    if (report.root_causes.length === 0) {
      exclusions.push({ ...reportBase, reason: "missing_root_cause_evidence" });
      continue;
    }
    const repository = entry.repository ?? snapshot.repository;
    if (typeof repository !== "string" || repository.length === 0) {
      exclusions.push({ ...reportBase, reason: "missing_repository_identity" });
      continue;
    }
    if (entry.repository !== undefined && entry.repository !== snapshot.repository) {
      exclusions.push({ ...reportBase, reason: "repository_mismatch" });
      continue;
    }
    if (!snapshot.target_content_oid) {
      exclusions.push({ ...reportBase, reason: "missing_target_oid" });
      continue;
    }
    const capturedAtMs = rfc3339Millis(snapshot.captured_at);
    if (capturedAtMs === undefined) {
      exclusions.push({ ...reportBase, reason: "invalid_report_timestamp" });
      continue;
    }
    if (entry.observed_at !== undefined && rfc3339Millis(entry.observed_at) === undefined) {
      exclusions.push({ ...reportBase, reason: "invalid_observed_at" });
      continue;
    }
    if (capturedAtMs > range.asOfMs) {
      exclusions.push({ ...reportBase, reason: "future_snapshot" });
      continue;
    }
    if (range.sinceMs !== undefined && capturedAtMs < range.sinceMs) {
      exclusions.push({ ...reportBase, reason: "outside_since" });
      continue;
    }
    eligible.push({
      repository,
      prNumber,
      ...(typeof entry.head_oid === "string" && entry.head_oid ? { headOid: entry.head_oid } : {}),
      targetOid: snapshot.target_content_oid,
      capturedAt: snapshot.captured_at,
      capturedAtMs,
      report,
    });
  }

  return { selected: currentRevisions(eligible, exclusions), exclusions };
}

function currentRevisions(entries: EligibleDigestEntry[], exclusions: DigestExclusion[]): EligibleDigestEntry[] {
  const byPr = new Map<string, EligibleDigestEntry[]>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.repository, entry.prNumber]);
    const group = byPr.get(key) ?? [];
    group.push(entry);
    byPr.set(key, group);
  }
  const selected: EligibleDigestEntry[] = [];
  for (const group of byPr.values()) {
    group.sort((left, right) =>
      right.capturedAtMs - left.capturedAtMs
      || compareText(revisionKey(right), revisionKey(left))
      || compareText(right.report.snapshot.snapshot_id, left.report.snapshot.snapshot_id)
      || compareText(digestHash(left.report), digestHash(right.report)));
    let currentRevision: string | undefined;
    for (let index = 0; index < group.length; index += 1) {
      const entry = group[index]!;
      const reason = index === 0 ? undefined : revisionKey(entry) === currentRevision
        ? "duplicate_revision" as const
        : "superseded_revision" as const;
      if (!reason) {
        selected.push(entry);
        currentRevision = revisionKey(entry);
      } else {
        exclusions.push(exclusion(entry, reason));
      }
    }
  }
  return selected.sort((left, right) =>
    compareText(left.repository, right.repository)
    || left.prNumber - right.prNumber
    || compareText(left.targetOid, right.targetOid));
}

function revisionKey(entry: EligibleDigestEntry): string {
  return `${entry.headOid ?? ""}:${entry.targetOid}`;
}

function exclusion(entry: EligibleDigestEntry, reason: DigestExclusion["reason"]): DigestExclusion {
  return {
    repository: entry.repository,
    pr_number: entry.prNumber,
    ...(entry.headOid ? { head_oid: entry.headOid } : {}),
    target_content_oid: entry.targetOid,
    captured_at: entry.capturedAt,
    reason,
  };
}
