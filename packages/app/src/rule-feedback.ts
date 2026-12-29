import { RULES, stableStringify } from "@seg/core";
import { InputError } from "./errors.js";

export const FEEDBACK_RETREAT_THRESHOLD = 0.15;
const DEFAULT_WINDOW_DAYS = 30;
const ENTRY_FIELDS = new Set([
  "event_id", "repository", "pr_number", "root_cause_id", "rule_id", "verdict", "observed_at",
]);
const INPUT_FIELDS = new Set(["schema_version", "window", "as_of", "window_days", "entries"]);

type Verdict = "upheld" | "overturned" | "accepted" | "rejected";
interface FeedbackEntry {
  eventId: string;
  repository: string;
  prNumber: number;
  rootCauseId: string;
  ruleId: string;
  verdict: Verdict;
  observedAt: string;
  observedMs: number;
}

export interface FeedbackWindow {
  start: string;
  end: string;
  days: number;
}

export interface RuleFeedbackSummary {
  rule_id: string;
  raw_events: number;
  unique_event_ids: number;
  dedup_total: number;
  overturned: number;
  upheld: number;
  rate: number | null;
  threshold: number;
  would_demote: boolean;
}

export interface RuleFeedbackReport {
  schema_version: "seg_rule_feedback_report_v1";
  repository: string | null;
  window: FeedbackWindow;
  counts: {
    input_events: number;
    duplicate_event_ids: number;
    outside_window: number;
    future_events: number;
    superseded_feedback: number;
  };
  rules: RuleFeedbackSummary[];
}

export interface FeedbackOptions {
  asOf?: string;
  windowDays?: number;
  window?: { start: string; end: string };
  knownRootCauseIds?: Iterable<string>;
}

function fail(code: string): never {
  throw new InputError(code, code);
}

function record(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
  return value as Record<string, unknown>;
}

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || value.length === 0) fail(code);
  return value;
}

function parseTime(value: unknown, code: string): { iso: string; ms: number } {
  const iso = text(value, code);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(iso)) fail(code);
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) fail(code);
  return { iso: new Date(ms).toISOString().replace(/\.000Z$/, "Z"), ms };
}

function integer(value: unknown, code: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) fail(code);
  return value as number;
}

function resolveWindow(input: Record<string, unknown>, options: FeedbackOptions): FeedbackWindow & { startMs: number; endMs: number } {
  const explicit = options.window ?? (input.window === undefined ? undefined : record(input.window, "invalid_window"));
  if (explicit) {
    const value = explicit as Record<string, unknown>;
    const start = parseTime(value.start, "invalid_window_start");
    const end = parseTime(value.end, "invalid_window_end");
    if (start.ms > end.ms) fail("invalid_window_range");
    return { start: start.iso, end: end.iso, days: Math.max(1, Math.round((end.ms - start.ms) / 86_400_000)), startMs: start.ms, endMs: end.ms };
  }
  const days = options.windowDays ?? input.window_days ?? DEFAULT_WINDOW_DAYS;
  if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 3650) fail("invalid_window_days");
  const asOf = options.asOf ?? (input.as_of === undefined ? undefined : text(input.as_of, "invalid_as_of"));
  const end = parseTime(asOf ?? new Date().toISOString(), "invalid_as_of");
  const startMs = end.ms - (days as number) * 86_400_000;
  return {
    start: new Date(startMs).toISOString().replace(/\.000Z$/, "Z"),
    end: end.iso, days: days as number, startMs, endMs: end.ms,
  };
}

function validateEntry(raw: unknown, knownRoots?: Set<string>): FeedbackEntry {
  const entry = record(raw, "invalid_feedback_entry");
  for (const key of Object.keys(entry)) if (!ENTRY_FIELDS.has(key)) fail("feedback_field_not_allowed");
  const ruleId = text(entry.rule_id, "invalid_rule_id");
  if (!RULES.some((rule) => rule.id === ruleId)) fail(`unknown_rule:${ruleId}`);
  const observed = parseTime(entry.observed_at, "invalid_observed_at");
  const rootCauseId = text(entry.root_cause_id, "invalid_root_cause_id");
  if (knownRoots && !knownRoots.has(rootCauseId)) fail(`dangling_root_cause:${rootCauseId}`);
  const verdict = text(entry.verdict, "invalid_verdict");
  if (!["upheld", "overturned", "accepted", "rejected"].includes(verdict)) fail("invalid_verdict");
  return {
    eventId: text(entry.event_id, "invalid_event_id"),
    repository: text(entry.repository, "invalid_repository"),
    prNumber: integer(entry.pr_number, "invalid_pr_number"),
    rootCauseId, ruleId, verdict: verdict as Verdict,
    observedAt: observed.iso, observedMs: observed.ms,
  };
}

export function aggregateRuleFeedback(rawInput: unknown, options: FeedbackOptions = {}): RuleFeedbackReport {
  const input = record(rawInput, "invalid_feedback_input");
  if (input.schema_version !== "seg_rule_feedback_v1") fail("unsupported_feedback_schema");
  for (const key of Object.keys(input)) if (!INPUT_FIELDS.has(key)) fail("feedback_field_not_allowed");
  if (!Array.isArray(input.entries)) fail("invalid_feedback_entries");
  const window = resolveWindow(input, options);
  const knownRoots = options.knownRootCauseIds ? new Set(options.knownRootCauseIds) : undefined;
  const all = input.entries.map((entry) => validateEntry(entry, knownRoots));
  const repositories = new Set(all.map((entry) => entry.repository));
  if (repositories.size > 1) fail("mixed_repositories");

  const byEventId = new Map<string, FeedbackEntry>();
  let duplicateEventIds = 0;
  for (const entry of all) {
    const previous = byEventId.get(entry.eventId);
    if (previous) {
      duplicateEventIds += 1;
      if (stableStringify(previous) !== stableStringify(entry)) fail(`conflicting_event_id:${entry.eventId}`);
      continue;
    }
    byEventId.set(entry.eventId, entry);
  }

  let outsideWindow = 0;
  let futureEvents = 0;
  const inWindow: FeedbackEntry[] = [];
  for (const entry of byEventId.values()) {
    if (entry.observedMs < window.startMs || entry.observedMs > window.endMs) {
      outsideWindow += 1;
      if (entry.observedMs > window.endMs) futureEvents += 1;
      continue;
    }
    inWindow.push(entry);
  }

  const groups = new Map<string, FeedbackEntry[]>();
  for (const entry of inWindow) {
    const key = `${entry.prNumber}\0${entry.rootCauseId}\0${entry.ruleId}`;
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const latest = new Map<string, FeedbackEntry>();
  let superseded = 0;
  for (const [key, group] of groups) {
    group.sort((a, b) => a.observedMs - b.observedMs || a.eventId.localeCompare(b.eventId));
    const selected = group[group.length - 1]!;
    for (const entry of group.slice(0, -1)) {
      if (entry.observedMs === selected.observedMs && entry.verdict !== selected.verdict) {
        fail(`conflicting_feedback_tie:${key.replaceAll("\0", ":")}`);
      }
      superseded += 1;
    }
    latest.set(key, selected);
  }

  const rules = new Map<string, RuleFeedbackSummary>();
  const ensure = (ruleId: string): RuleFeedbackSummary => {
    let summary = rules.get(ruleId);
    if (!summary) {
      summary = {
        rule_id: ruleId, raw_events: 0, unique_event_ids: 0, dedup_total: 0,
        overturned: 0, upheld: 0, rate: null, threshold: FEEDBACK_RETREAT_THRESHOLD,
        would_demote: false,
      };
      rules.set(ruleId, summary);
    }
    return summary;
  };
  for (const entry of all) ensure(entry.ruleId).raw_events += 1;
  for (const entry of byEventId.values()) ensure(entry.ruleId).unique_event_ids += 1;
  for (const entry of latest.values()) {
    const summary = ensure(entry.ruleId);
    summary.dedup_total += 1;
    if (entry.verdict === "overturned" || entry.verdict === "rejected") summary.overturned += 1;
    else summary.upheld += 1;
  }
  for (const summary of rules.values()) {
    summary.rate = summary.dedup_total === 0 ? null : summary.overturned / summary.dedup_total;
    summary.would_demote = summary.rate !== null && summary.rate > FEEDBACK_RETREAT_THRESHOLD;
  }
  return {
    schema_version: "seg_rule_feedback_report_v1",
    repository: all[0]?.repository ?? null,
    window: { start: window.start, end: window.end, days: window.days },
    counts: {
      input_events: all.length, duplicate_event_ids: duplicateEventIds,
      outside_window: outsideWindow, future_events: futureEvents, superseded_feedback: superseded,
    },
    rules: [...rules.values()].sort((a, b) => a.rule_id.localeCompare(b.rule_id)),
  };
}
