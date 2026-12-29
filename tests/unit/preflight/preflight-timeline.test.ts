import { stableStringify } from "@seg/core";
import { describe, expect, it } from "vitest";
import { PreflightService, type PreflightRequest } from "@seg/app";

// Synthetic four-stage time series for the #12359-class foundation scenario.
// It is not a replay of the missing original PR-to-capability mapping.
const times = {
  before: "2026-12-20T00:00:00.000Z",
  blocked: "2026-12-21T00:00:00.000Z",
  secondWave: "2026-12-22T00:00:00.000Z",
  ready: "2026-12-23T00:00:00.000Z",
  future: "2026-12-24T00:00:00.000Z",
};

function foundation(health: "blocked" | "ready") {
  return {
    id: "synthetic:foundation",
    source_kind: "local_input",
    target_content_oid: "a".repeat(40),
    role: "foundation",
    health,
    files: ["src/runtime/state.ts"],
    symbols: ["src/runtime/state.ts#read_safe_state"],
    topics: ["safe state migration"],
  };
}

function downstream(id: string, start: number, end: number) {
  return {
    id,
    source_kind: "local_input",
    target_content_oid: id.endsWith("a") ? "b".repeat(40) : "c".repeat(40),
    role: "point_fix",
    health: "ready",
    files: ["src/runtime/state.ts"],
    topics: ["safe state migration"],
    hunks: [{ path: "src/runtime/state.ts", start, end, symbols: [`src/runtime/state.ts#${id}`] }],
  };
}

function timeline(): NonNullable<PreflightRequest["events"]> {
  return [
    { event_id: "synthetic:e-blocked", as_of: times.blocked, change: foundation("blocked") },
    { event_id: "synthetic:e-a", as_of: times.secondWave, change: downstream("synthetic:downstream-a", 10, 20) },
    { event_id: "synthetic:e-b", as_of: times.secondWave, change: downstream("synthetic:downstream-b", 80, 90) },
    { event_id: "synthetic:e-ready", as_of: times.ready, change: foundation("ready") },
  ];
}

function inspect(asOf: string, events = timeline()) {
  const service = new PreflightService({ now: () => times.before });
  const request: PreflightRequest = {
    intent: "reuse safe state migration",
    paths: ["src/runtime/state.ts"],
    asOf,
    events,
    capabilities: [{
      id: "synthetic:future-capability",
      status: "in_flight",
      canonical_paths: ["src/runtime/state.ts"],
      as_of: times.future,
      in_flight: {
        change_id: "synthetic:future-catalog-foundation",
        health: "blocked",
        as_of: times.future,
      },
    }],
    queueSnapshots: [
      { as_of: times.before, queue: { coverage: "full", changes: [] } },
      {
        as_of: times.future,
        queue: {
          coverage: "full",
          changes: [{
            ...foundation("blocked"),
            id: "synthetic:future-only",
            files: ["src/runtime/future.ts"],
          }],
        },
      },
    ],
  };
  return service.inspect(request);
}

function kinds(result: ReturnType<typeof inspect>, kind: string) {
  return result.signposts.filter((signpost) => signpost.kind === kind);
}

describe("synthetic as-of foundation timeline", () => {
  it("changes signposts through absent, blocked, second-wave and ready stages without future leakage", () => {
    const before = inspect(times.before);
    expect(kinds(before, "wait")).toEqual([]);
    expect(kinds(before, "overlap")).toEqual([]);
    expect(before.coverage.open_pr_queue).toBe("full");

    const blocked = inspect(times.blocked);
    expect(kinds(blocked, "wait")).toHaveLength(1);
    expect(kinds(blocked, "wait")[0]?.source_as_of).toBe(times.blocked);
    expect(kinds(blocked, "overlap")).toEqual([]);
    expect(JSON.stringify(blocked)).not.toContain("downstream-a");

    const second = inspect(times.secondWave);
    expect(kinds(second, "wait")).toHaveLength(1);
    expect(kinds(second, "overlap")).toHaveLength(1);
    expect(second.preserve).toHaveLength(2);
    expect(second.signposts.find((item) => item.kind === "overlap")?.action).toContain("preserve");

    const ready = inspect(times.ready);
    expect(kinds(ready, "wait")).toEqual([]);
    expect(kinds(ready, "reuse").some((item) => item.subject === "synthetic:foundation")).toBe(true);
    expect(ready.foundations).toEqual(["synthetic:foundation"]);

    for (const result of [before, blocked, second, ready]) {
      expect(JSON.stringify(result)).not.toContain("synthetic:future-only");
      expect(JSON.stringify(result)).not.toContain("synthetic:future-catalog-foundation");
      expect(JSON.stringify(result)).not.toContain(times.future);
    }
  });

  it("orders eligible snapshots by instant rather than timestamp text offsets", () => {
    const base = foundation("blocked");
    const result = new PreflightService({ now: () => times.ready }).inspect({
      intent: "reuse safe state migration",
      paths: ["src/runtime/state.ts"],
      asOf: "2026-12-30T00:00:00.000Z",
      queueSnapshots: [
        {
          as_of: "2026-12-29T12:00:00.000Z",
          queue: { coverage: "full", changes: [{ ...base, health: "blocked" }] },
        },
        {
          as_of: "2026-12-29T08:00:00.000-05:00",
          queue: { coverage: "full", changes: [{ ...base, health: "ready" }] },
        },
      ],
    });

    expect(kinds(result, "wait")).toEqual([]);
    expect(kinds(result, "reuse").some((item) => item.subject === "synthetic:foundation")).toBe(true);
  });

  it("produces identical bytes when event order is reversed and the clock is injected", () => {
    const first = inspect(times.secondWave);
    const second = inspect(times.secondWave, [...timeline()].reverse());
    expect(stableStringify(second)).toBe(stableStringify(first));
  });
});
