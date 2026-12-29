import { afterEach, describe, expect, it, vi } from "vitest";
import { buildConvergenceDigest } from "@seg/app";
import { digestEntry, makeDigestReport, oid } from "../../fixtures/digest-report.js";

const AS_OF = "2026-12-29T12:00:00.000Z";

function build(entries: unknown[], options: {
  asOf?: string;
  since?: string;
  minOccurrences?: number;
} = {}) {
  return buildConvergenceDigest({ entries }, { asOf: AS_OF, ...options });
}

afterEach(() => vi.unstubAllGlobals());

describe("convergence digest aggregation", () => {
  it("uses distinct PR count and creates a candidate exactly at the threshold", () => {
    const one = build([digestEntry(1)]);
    expect(one.groups[0]).toMatchObject({ status: "below_threshold", distinct_pr_count: 1 });
    expect(one.groups[0]!.blueprint).toBeUndefined();

    const two = build([digestEntry(1), digestEntry(2)]);
    expect(two.groups).toHaveLength(1);
    expect(two.groups[0]).toMatchObject({ status: "convergence_candidate", distinct_pr_count: 2 });
    expect(two.groups[0]!.evidence_ids).toHaveLength(2);
    expect(two.groups[0]!.blueprint.canonical_target).toBe("src/runtime/safe_io.ts");
    expect(two.evidence).toHaveLength(2);
  });

  it("counts three repeated copies of one PR revision only once", () => {
    const entry = digestEntry(7);
    const result = build([entry, structuredClone(entry), structuredClone(entry)]);
    expect(result.groups[0]!.distinct_pr_count).toBe(1);
    expect(result.evidence).toHaveLength(1);
    expect(result.exclusions.filter((item) => item.reason === "duplicate_revision")).toHaveLength(2);
  });

  it("keeps only the newest eligible revision and marks older revisions superseded", () => {
    const old = digestEntry(9, { capturedAt: "2026-12-18T00:00:00.000Z", targetOid: oid("old") });
    const current = digestEntry(9, { capturedAt: "2026-12-24T00:00:00.000Z", targetOid: oid("new") });
    const result = build([old, current]);
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]).toMatchObject({ pr_number: 9, target_content_oid: oid("new") });
    expect(result.exclusions).toContainEqual(expect.objectContaining({
      pr_number: 9, reason: "superseded_revision", target_content_oid: oid("old"),
    }));
  });

  it("filters by report captured_at for since and as_of without accepting observed_at as snapshot time", () => {
    const expired = digestEntry(1, { capturedAt: "2026-12-01T00:00:00.000Z" });
    const future = digestEntry(2, { capturedAt: "2026-12-30T00:00:00.000Z" });
    const current = {
      ...digestEntry(3, { capturedAt: "2026-12-20T00:00:00.000Z" }),
      observed_at: "2026-12-28T00:00:00.000Z",
    };
    const staleWithFreshObservation = {
      ...expired,
      observed_at: "2026-12-28T00:00:00.000Z",
    };
    const result = build([expired, future, current, staleWithFreshObservation], { since: "14d" });
    expect(result.evidence.map((item) => item.pr_number)).toEqual([3]);
    expect(result.exclusions).toEqual(expect.arrayContaining([
      expect.objectContaining({ pr_number: 1, reason: "outside_since" }),
      expect.objectContaining({ pr_number: 2, reason: "future_snapshot" }),
    ]));
    expect(result.exclusions.filter((item) => item.pr_number === 1)).toHaveLength(2);
  });

  it("fails closed for invalid since/as-of and non-positive thresholds", () => {
    expect(() => build([], { since: "forever" })).toThrow("invalid_time_range");
    expect(() => build([], { asOf: "not-a-time" })).toThrow("invalid_time_range");
    expect(() => build([], { minOccurrences: 0 })).toThrow("invalid_min_occurrences");
    expect(() => build([], { since: "9007199254740991d" })).toThrow("invalid_time_range");
    expect(() => buildConvergenceDigest({ as_of: null, entries: [] })).toThrow("invalid_time_range");
    expect(() => buildConvergenceDigest({ since: null, entries: [] })).toThrow("invalid_time_range");
    expect(() => buildConvergenceDigest({ entries: [], min_occurrences_across_prs: null }))
      .toThrow("invalid_min_occurrences");
  });

  it("uses input time range and threshold, fixed now and inclusive 24h cutoff", () => {
    const entries = [
      digestEntry(1, { capturedAt: "2026-12-28T12:00:00.000Z" }),
      digestEntry(2, { capturedAt: "2026-12-28T11:59:59.000Z" }),
    ];
    const input = {
      as_of: AS_OF,
      since: "24h",
      min_occurrences_across_prs: 1,
      entries,
    };
    const result = buildConvergenceDigest(input, { now: "2000-01-01T00:00:00.000Z" });
    expect(result.since_cutoff).toBe("2026-12-28T12:00:00.000Z");
    expect(result.groups[0]).toMatchObject({ status: "convergence_candidate", distinct_pr_count: 1 });
    expect(result.evidence.map((item) => item.pr_number)).toEqual([1]);
    expect(result.exclusions).toEqual([expect.objectContaining({ pr_number: 2, reason: "outside_since" })]);

    const fixedNow = buildConvergenceDigest({ entries: [digestEntry(1)] }, { now: AS_OF });
    expect(fixedNow.as_of).toBe(AS_OF);
  });

  it("excludes schema-invalid, semantically dangling and critically partial reports", () => {
    const dangling = digestEntry(1);
    dangling.report.root_causes[0]!.symptom_finding_ids = ["MISSING"];
    const duplicate = digestEntry(2);
    duplicate.report.findings.push(structuredClone(duplicate.report.findings[0]!));
    const partial = digestEntry(3);
    partial.report.data_completeness.git_trees = "partial";
    const inputError = digestEntry(4);
    inputError.report.analysis_status = "input_error";
    const invalid = digestEntry(5);
    (invalid.report as unknown as { snapshot: unknown }).snapshot = null;

    const result = build([dangling, duplicate, partial, inputError, invalid]);
    expect(result.evidence).toEqual([]);
    expect(result.exclusions.map((item) => item.reason)).toEqual(expect.arrayContaining([
      "invalid_report_semantics",
      "invalid_report_semantics",
      "critical_data_incomplete",
      "input_error_report",
      "invalid_report_schema",
    ]));
  });

  it("preserves below-threshold groups and does not count multiple causes in one PR as extra PRs", () => {
    const first = digestEntry(1);
    first.report.root_causes.push(structuredClone(first.report.root_causes[0]!));
    first.report.root_causes[1]!.root_cause_id = "RC-SECOND";
    const result = build([first]);
    expect(result.evidence).toHaveLength(2);
    expect(result.groups[0]).toMatchObject({ distinct_pr_count: 1, status: "below_threshold" });
  });

  it("keeps aggregation and digest ids byte-stable under input reordering", () => {
    const entries = [
      digestEntry(1, { rootCauseId: "RC-RANDOM-A" }),
      digestEntry(2, { rootCauseId: "RC-RANDOM-B" }),
      digestEntry(3, { capturedAt: "2026-12-01T00:00:00.000Z" }),
    ];
    const first = build(entries, { since: "14d" });
    const second = build([...entries].reverse(), { since: "14d" });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.digest_id).not.toContain("2026-12-20");
    expect(first.groups[0]!.digest_id).toMatch(/^[0-9a-f]{20}$/);
  });

  it("makes duplicate-revision winner deterministic even when conflicting reports share a snapshot id", () => {
    const first = digestEntry(4, { phenomenon: "phenomenon-a" });
    const second = digestEntry(4, { phenomenon: "phenomenon-b" });
    const forward = build([first, second]);
    const reversed = build([second, first]);
    expect(forward.evidence).toHaveLength(1);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it("does not infer PR identity from root cause ids or array position", () => {
    const missing = digestEntry(1);
    delete (missing as Partial<typeof missing>).pr_number;
    const result = build([missing]);
    expect(result.evidence).toEqual([]);
    expect(result.exclusions[0]).toMatchObject({ reason: "missing_pr_identity" });
  });

  it("returns explicit no_data for empty direct entries and performs no network access", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = build([]);
    expect(result).toMatchObject({ status: "unavailable", reason: "no_data", groups: [], evidence: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a direct entry array and report-level repository binding", () => {
    const entry = digestEntry(1);
    delete (entry as Partial<typeof entry>).repository;
    const result = buildConvergenceDigest([entry, digestEntry(2)], { asOf: AS_OF });
    expect(result.groups[0]!.distinct_pr_count).toBe(2);
  });

  it("uses the required evidence locator for impact paths when optional path is absent", () => {
    const first = digestEntry(1);
    const second = digestEntry(2);
    for (const entry of [first, second]) delete entry.report.findings[0]!.evidence[0]!.path;
    const result = build([first, second]);
    expect(result.groups[0]!.impact.paths).toContain("src/feature/store.ts");
  });

  it("normalizes canonical identity without using random root cause ids", () => {
    const one = digestEntry(1, { canonicalTarget: "./src/runtime/../runtime/safe_io.ts" });
    const two = digestEntry(2, { rootCauseId: "RC-OTHER", playbookId: "seg-pro.converge-io-primitive" });
    const result = build([one, two]);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]!.distinct_pr_count).toBe(2);
  });
});
