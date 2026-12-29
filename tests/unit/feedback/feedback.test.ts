import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { aggregateRuleFeedback } from "@seg/app";

const RULE = "cluster.boilerplate-clone-wave";
const ROOT = "RC-00000000000000000001";

function event(index: number, overrides: Record<string, unknown> = {}) {
  return {
    event_id: `event-${index}`,
    repository: "acme/widgets",
    pr_number: index,
    root_cause_id: ROOT,
    rule_id: RULE,
    verdict: "upheld",
    observed_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

function input(entries: unknown[]) {
  return { schema_version: "seg_rule_feedback_v1", entries };
}

function aggregate(entries: unknown[], options: Record<string, unknown> = {}) {
  return aggregateRuleFeedback(input(entries), {
    asOf: "2026-12-29T00:00:00Z",
    ...options,
  }) as any;
}

function thresholdEntries(overturned: number, total: number) {
  return Array.from({ length: total }, (_, index) => event(index + 1, {
    pr_number: index + 1,
    root_cause_id: `RC-${String(index + 1).padStart(20, "0")}`,
    verdict: index < overturned ? "overturned" : "upheld",
  }));
}

describe("seg_rule_feedback_v1 schema", () => {
  it("is part of the first protocol oneOf and rejects raw review text or tokens", () => {
    const root = resolve(import.meta.dirname, "../../..");
    const schema = JSON.parse(readFileSync(resolve(root, "schemas/seg-protocols-v1.schema.json"), "utf8"));
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    const validate = ajv.compile(schema);
    expect(validate(input([event(1)])), JSON.stringify(validate.errors)).toBe(true);
    expect(validate(input([event(1, { comment_body: "raw review text" })]))).toBe(false);
    expect(validate(input([event(1, { github_token: "secret" })]))).toBe(false);
    expect(validate({ schema_version: "seg_rule_feedback_v1", entries: [{ event_id: "missing" }] })).toBe(false);
  });
});

describe("feedback windows and deduplication", () => {
  it("defaults to 30 days and uses inclusive start/end with counted exclusions", () => {
    const report = aggregate([
      event(1, { observed_at: "2026-11-29T00:00:00Z" }),
      event(2, { observed_at: "2026-11-28T23:59:59Z" }),
      event(3, { observed_at: "2026-12-29T00:00:00Z" }),
      event(4, { observed_at: "2026-12-30T00:00:00Z" }),
    ]);
    expect(report.window).toMatchObject({
      start: "2026-11-29T00:00:00Z", end: "2026-12-29T00:00:00Z", days: 30,
    });
    expect(report.counts).toMatchObject({ input_events: 4, outside_window: 2, future_events: 1 });
    expect(report.rules[0].dedup_total).toBe(2);
  });

  it("honors an explicit start/end window and window_days", () => {
    const explicit = aggregate([
      event(1, { observed_at: "2026-12-01T00:00:00Z" }),
      event(2, { observed_at: "2026-11-30T23:59:59Z" }),
    ], { window: { start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" } });
    expect(explicit.rules[0].dedup_total).toBe(1);
    expect(explicit.window.start).toBe("2026-12-01T00:00:00Z");

    const days = aggregate([event(1)], { windowDays: 7 });
    expect(days.window).toMatchObject({ days: 7, start: "2026-12-22T00:00:00Z" });
  });

  it("dedupes event ids and keeps only the latest verdict for PR+root+rule", () => {
    const report = aggregate([
      event(1, { pr_number: 7, observed_at: "2026-12-20T00:00:00Z", verdict: "upheld" }),
      event(1, { pr_number: 7, observed_at: "2026-12-20T00:00:00Z", verdict: "upheld" }),
      event(2, { pr_number: 7, observed_at: "2026-12-21T00:00:00Z", verdict: "rejected" }),
      event(3, { pr_number: 7, observed_at: "2026-12-22T00:00:00Z", verdict: "accepted" }),
    ]);
    expect(report.counts).toMatchObject({ duplicate_event_ids: 1, superseded_feedback: 2 });
    expect(report.rules[0]).toMatchObject({
      raw_events: 4, unique_event_ids: 3, dedup_total: 1,
      overturned: 0, upheld: 1, rate: 0,
    });
  });

  it("treats overturned and rejected as negative and fails closed on same-time conflicting verdicts", () => {
    const rejected = aggregate([event(1, { verdict: "rejected" })]);
    expect(rejected.rules[0]).toMatchObject({ overturned: 1, dedup_total: 1, rate: 1 });
    expect(() => aggregate([
      event(1, { pr_number: 7, verdict: "upheld" }),
      event(2, { pr_number: 7, verdict: "overturned" }),
    ])).toThrow("conflicting_feedback_tie");
  });

  it("validates all raw entries before excluding old or future events", () => {
    expect(() => aggregate([event(1, { rule_id: "unknown.rule", observed_at: "2020-01-01T00:00:00Z" })])).toThrow("unknown_rule");
    expect(() => aggregate([event(1, { observed_at: "not-a-time" })])).toThrow("invalid_observed_at");
    expect(() => aggregate([event(1), event(2, { repository: "other/repo" })])).toThrow("mixed_repositories");
    expect(() => aggregate([event(1)], { knownRootCauseIds: ["RC-other"] })).toThrow("dangling_root_cause");
  });
});

describe("strict >15% retreat threshold", () => {
  it("does not demote at exactly 15% or with no samples", () => {
    const exact = aggregate(thresholdEntries(3, 20));
    expect(exact.rules[0]).toMatchObject({ overturned: 3, dedup_total: 20, rate: 0.15, threshold: 0.15, would_demote: false });
    const empty = aggregate([]);
    expect(empty.rules).toEqual([]);
  });

  it("demotes 4/20 and 15.01%", () => {
    const fourOfTwenty = aggregate(thresholdEntries(4, 20));
    expect(fourOfTwenty.rules[0]).toMatchObject({ rate: 0.2, would_demote: true });
    const fifteenPointZeroOne = aggregate(thresholdEntries(1501, 10_000));
    expect(fifteenPointZeroOne.rules[0].rate).toBe(0.1501);
    expect(fifteenPointZeroOne.rules[0].would_demote).toBe(true);
  });
});
