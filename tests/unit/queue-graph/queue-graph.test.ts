import { describe, expect, it } from "vitest";
import { inspectLocalQueue, type LocalQueueInput, type QueueView } from "@seg/app";

const asOf = "2026-12-29T06:00:00.000Z";

function change(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    source_kind: "remote_pr",
    target_content_oid: `tree-${id}`,
    role: "independent",
    health: "ready",
    ...overrides,
  };
}

function inspect(changes: unknown[], extra: Record<string, unknown> = {}): QueueView {
  return inspectLocalQueue({
    data: { base_oid: "b".repeat(40), as_of: asOf, changes, ...extra } as LocalQueueInput,
  });
}

function pair(view: QueueView, left: string, right: string) {
  const [from, to] = [left, right].sort();
  const relationships = (view as QueueView & { relationships: Array<Record<string, unknown>> }).relationships;
  return relationships.find((item) => item.from === from && item.to === to)!;
}

function edgePairs(view: QueueView, kind: string) {
  return view.edges.filter((edge) => edge.kind === kind).map((edge) => [edge.from, edge.to]);
}

describe("non-transitive queue evidence graph", () => {
  it("emits five direct evidence kinds and keeps A-C reachability out of edges", () => {
    const a = change("synthetic:a", {
      role: "foundation",
      files: ["src/store.ts"],
      symbols: ["src/store.ts#replace"],
      topics: ["atomic replacement"],
    });
    const b = change("synthetic:b", {
      depends_on: ["synthetic:a"],
      files: ["src/store.ts"],
      symbols: ["src/store.ts#replace"],
      topics: ["atomic replacement"],
    });
    const c = change("synthetic:c", { depends_on: ["synthetic:b"], files: ["src/consumer.ts"] });
    const view = inspect([c, a, b], {
      edges: [{ from: "synthetic:a", to: "synthetic:b", kind: "clone_candidate", refs: ["ast:synthetic-0.91"] }],
    });

    expect(edgePairs(view, "depends_on")).toEqual([
      ["synthetic:a", "synthetic:b"],
      ["synthetic:b", "synthetic:c"],
    ]);
    expect(edgePairs(view, "clone_candidate")).toEqual([["synthetic:a", "synthetic:b"]]);
    expect(edgePairs(view, "symbol_collision")).toEqual([["synthetic:a", "synthetic:b"]]);
    expect(edgePairs(view, "topic_overlap")).toEqual([["synthetic:a", "synthetic:b"]]);
    expect(edgePairs(view, "co_touch")).toEqual([["synthetic:a", "synthetic:b"]]);
    expect(view.edges.some((edge) => edge.from === "synthetic:a" && edge.to === "synthetic:c")).toBe(false);
    const closure = (view as QueueView & { transitive_closure: Array<Record<string, unknown>> }).transitive_closure;
    expect(closure).toContainEqual(expect.objectContaining({
      from: "synthetic:a",
      to: "synthetic:c",
      kind: "depends_on",
      path: ["synthetic:a", "synthetic:b", "synthetic:c"],
    }));
    expect(view.edges).toHaveLength(6);
  });

  it("derives depends_on only when an in-flight base equals another known head", () => {
    const baseHead = "1".repeat(40);
    const a = change("synthetic:in-flight-base", { head_oid: baseHead });
    const b = change("synthetic:based-pr", { base_oid: baseHead, head_oid: "2".repeat(40) });
    const unrelated = change("synthetic:branch-base", { base_oid: "3".repeat(40) });
    const view = inspect([b, unrelated, a]);

    expect(edgePairs(view, "depends_on")).toEqual([[a.id, b.id]]);
    expect(view.edges.find((edge) => edge.kind === "depends_on")?.refs)
      .toContain(`in_flight_base:${baseHead}`);
  });

  it("gives an explicit edge a deterministic evidence ref when refs are omitted", () => {
    const a = change("synthetic:explicit-a");
    const b = change("synthetic:explicit-b");
    const view = inspect([a, b], {
      edges: [{ from: a.id, to: b.id, kind: "clone_candidate", refs: [] }],
    });
    expect(view.edges[0]?.refs).toEqual(["explicit:clone_candidate"]);
  });

  it("drops dangling evidence edges and reports an explicit data gap", () => {
    const a = change("synthetic:known");
    const view = inspect([a], {
      edges: [{
        from: a.id,
        to: "synthetic:stale",
        kind: "clone_candidate",
        refs: ["ast:src/a.ts:1-9~src/stale.ts:1-9@1.0000"],
      }],
    });

    expect(view.edges).toEqual([]);
    expect(view.relationships).toEqual([]);
    expect(view.data_gaps).toContain(
      "unknown_edge_endpoint:synthetic:known->synthetic:stale:clone_candidate",
    );
    expect(view.snapshot_id).not.toBe(inspect([a]).snapshot_id);
  });

  it("binds caller-supplied and sequence gaps to the queue snapshot identity", () => {
    const a = change("synthetic:external-gap");
    const first = inspect([a], { data_gaps: ["external:one"] });
    const second = inspect([a], { data_gaps: ["external:two"] });

    expect(first.snapshot_id).not.toBe(second.snapshot_id);
    expect(first.data_gaps).toContain("external:one");
    expect(second.data_gaps).toContain("external:two");
  });

  it("does not call hunks with unresolved hunk-level dependencies provably orthogonal", () => {
    const a = change("synthetic:hunk-dep-a", {
      hunks: [{ path: "src/locator.ts", start: 10, end: 20, depends_on: ["synthetic:other-hunk"] }],
    });
    const b = change("synthetic:hunk-dep-b", {
      hunks: [{ path: "src/locator.ts", start: 80, end: 90 }],
    });
    const view = inspect([a, b]);

    expect(pair(view, a.id, b.id)).toMatchObject({ relationship: "unknown", conflict: "unknown" });
    expect(view.preserve).toEqual([]);
  });

  it("preserves both sides of same-file orthogonal hunks and proves no symbol/hunk conflict", () => {
    // Synthetic atomic-replacement + typed-retry scenario, not a replay of a missing original PR snapshot.
    const a = change("synthetic:atomic", {
      files: ["src/locator.ts"],
      hunks: [{ path: "src/locator.ts", start: 10, end: 20, symbols: ["src/locator.ts#replace"] }],
    });
    const b = change("synthetic:retry", {
      files: ["src/locator.ts"],
      hunks: [{ path: "src/locator.ts", start: 80, end: 100, symbols: ["src/locator.ts#retry"] }],
    });
    const view = inspect([a, b]);

    expect(pair(view, a.id, b.id)).toMatchObject({ relationship: "orthogonal", conflict: "none" });
    expect(view.preserve).toEqual([
      "synthetic:atomic/src/locator.ts:10-20#orthogonal",
      "synthetic:retry/src/locator.ts:80-100#orthogonal",
    ]);
    expect(edgePairs(view, "symbol_collision")).toEqual([]);
    expect(view.edges.some((edge) => edge.kind === "co_touch")).toBe(true);
    expect((view as QueueView & { data_gaps: string[] }).data_gaps).toEqual([]);
  });

  it("reports same-file conflict and relationship unknown when hunk evidence is insufficient", () => {
    const a = change("synthetic:a", { files: ["src/shared.ts"] });
    const b = change("synthetic:b", { files: ["src/shared.ts"] });
    const view = inspect([a, b]);

    expect(pair(view, a.id, b.id)).toMatchObject({ relationship: "unknown", conflict: "unknown" });
    expect(view.preserve).toEqual([]);
    expect((view as QueueView & { data_gaps: string[] }).data_gaps)
      .toContain("relationship_evidence:synthetic:a:synthetic:b");
  });

  it("distinguishes a real symbol collision from overlapping hunks with distinct symbols", () => {
    const a = change("synthetic:symbol-a", {
      hunks: [{ path: "src/store.ts", start: 10, end: 30, symbols: ["src/store.ts#replace"] }],
    });
    const b = change("synthetic:symbol-b", {
      hunks: [{ path: "src/store.ts", start: 80, end: 90, symbols: ["src/store.ts#replace"] }],
    });
    const c = change("synthetic:hunk-a", {
      hunks: [{ path: "src/retry.ts", start: 10, end: 30, symbols: ["src/retry.ts#wait"] }],
    });
    const d = change("synthetic:hunk-b", {
      hunks: [{ path: "src/retry.ts", start: 25, end: 45, symbols: ["src/retry.ts#retry"] }],
    });
    const view = inspect([a, b, c, d]);

    expect(pair(view, a.id, b.id)).toMatchObject({ relationship: "conflict", conflict: "symbol_collision" });
    expect(pair(view, c.id, d.id)).toMatchObject({ relationship: "conflict", conflict: "hunk_overlap" });
    expect(view.edges.find((edge) => edge.kind === "symbol_collision" && edge.from === a.id)?.refs)
      .toContain("symbol:src/store.ts#replace");
  });

  it("requires a normalized multi-term topic match instead of one common word", () => {
    const a = change("synthetic:topic-a", { topics: ["Typed_Retry"] });
    const b = change("synthetic:topic-b", { topics: ["typed retry"] });
    const c = change("synthetic:common-a", { topics: ["retry"] });
    const d = change("synthetic:common-b", { topics: ["retry"] });
    const view = inspect([a, b, c, d]);

    expect(edgePairs(view, "topic_overlap")).toEqual([["synthetic:topic-a", "synthetic:topic-b"]]);
    expect(view.edges.find((edge) => edge.kind === "topic_overlap")?.refs).toContain("topic:typed retry");
  });
});

describe("deterministic queue sequence and fold semantics", () => {
  it("uses foundation/dependency waves and remains byte-stable under input reordering", () => {
    const f = change("synthetic:foundation", { role: "foundation" });
    const a = change("synthetic:independent-a");
    const z = change("synthetic:independent-z");
    const d = change("synthetic:dependent", { role: "consumer", depends_on: [f.id] });
    const first = inspect([d, z, a, f]);
    const reordered = inspect([
      { ...a, topics: ["z topic", "a topic"] },
      { ...f, refs: ["z", "a"] },
      { ...d, depends_on: [f.id] },
      { ...z, topics: ["a topic", "z topic"] },
    ]);
    const second = inspect([
      { ...z, topics: ["a topic", "z topic"] },
      { ...d, depends_on: [f.id] },
      { ...f, refs: ["a", "z"] },
      { ...a, topics: ["a topic", "z topic"] },
    ]);

    expect(first.sequence).toEqual([f.id, a.id, z.id, d.id]);
    expect((first as QueueView & { parallel_groups: string[][] }).parallel_groups)
      .toEqual([[f.id], [a.id, z.id], [d.id]]);
    expect(findIndex(first.sequence, f.id)).toBeLessThan(findIndex(first.sequence, d.id));
    expect(JSON.stringify(second)).toBe(JSON.stringify(reordered));
  });

  it("marks unknown health, missing dependencies and cycles instead of guessing ready", () => {
    const a = change("synthetic:unknown", { health: "unknown" });
    const b = change("synthetic:downstream", { depends_on: [a.id] });
    const c = change("synthetic:missing", { depends_on: ["synthetic:absent"] });
    const d = change("synthetic:cycle-d", { depends_on: ["synthetic:cycle-e"] });
    const e = change("synthetic:cycle-e", { depends_on: [d.id] });
    const view = inspect([a, b, c, d, e]);
    const readiness = Object.fromEntries(
      (view as QueueView & { readiness: Array<{ id: string; status: string; reason: string }> })
        .readiness.map((item) => [item.id, item]),
    );

    expect(readiness[a.id]).toMatchObject({ status: "unknown", reason: "health_unknown" });
    expect(readiness[b.id]).toMatchObject({ status: "unknown", reason: `dependency_unknown:${a.id}` });
    expect(readiness[c.id]).toMatchObject({ status: "unknown", reason: "missing_dependency:synthetic:absent" });
    expect(readiness[d.id]).toMatchObject({ status: "blocked", reason: "dependency_cycle" });
    expect(readiness[e.id]).toMatchObject({ status: "blocked", reason: "dependency_cycle" });
    expect((view as QueueView & { data_gaps: string[] }).data_gaps)
      .toContain("missing_dependency:synthetic:missing->synthetic:absent");
  });

  it("treats omitted health evidence as unknown instead of ready", () => {
    const a = change("synthetic:missing-health");
    delete (a as Record<string, unknown>).health;
    const view = inspect([a]);
    const readiness = view.readiness?.[0];
    expect(readiness).toMatchObject({ id: a.id, status: "unknown", reason: "health_unknown" });
    expect(view.parallel_groups).toEqual([]);
  });

  it("separates shared-root fold baselines and mixed PRs from direct dependencies", () => {
    const a = change("synthetic:fold-a", { root_id: "root:shared" });
    const b = change("synthetic:fold-b", { root_id: "root:shared" });
    const mixed = change("synthetic:mixed", { mixed: true });
    const view = inspect([a, b, mixed]);
    const folded = (view as QueueView & { fold_groups: Array<Record<string, unknown>> }).fold_groups;

    expect(folded).toContainEqual({
      kind: "shared_root",
      key: "root:shared",
      change_ids: [a.id, b.id],
    });
    expect((view as QueueView & { mixed_changes: string[] }).mixed_changes).toEqual([mixed.id]);
    expect(view.mixed_status).toBe("partial");
    expect(view.mixed_unknown_changes).toEqual([a.id, b.id]);
    expect(edgePairs(view, "depends_on")).toEqual([]);
  });

  it("distinguishes fully labeled, partially labeled and unknown mixed-PR evidence", () => {
    const unknown = change("synthetic:mixed-unknown");
    expect(inspect([unknown])).toMatchObject({
      mixed_status: "unknown",
      mixed_changes: [],
      mixed_unknown_changes: [unknown.id],
    });

    const no = change("synthetic:mixed-no", { mixed: false });
    const yes = change("synthetic:mixed-yes", { mixed: true });
    expect(inspect([no, yes])).toMatchObject({
      mixed_status: "full",
      mixed_changes: [yes.id],
      mixed_unknown_changes: [],
    });
  });
});

function findIndex(values: string[], value: string): number {
  const index = values.indexOf(value);
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}
