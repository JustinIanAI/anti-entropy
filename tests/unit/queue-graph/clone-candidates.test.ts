import { describe, expect, it } from "vitest";
import {
  detectCloneCandidates,
  inspectLocalQueue,
  type CloneFunctionEvidence,
  type QueueChange,
} from "@seg/app";

const tokens = Array.from({ length: 32 }, (_, index) => `k:token-${index}`);

function fn(
  changeId: string,
  path: string,
  startLine: number,
  overrides: Partial<CloneFunctionEvidence> = {},
): CloneFunctionEvidence {
  return {
    change_id: changeId,
    path,
    start_line: startLine,
    end_line: startLine + 12,
    tokens,
    ...overrides,
  };
}

function change(id: string): QueueChange {
  return {
    id,
    source_kind: "remote_pr",
    target_content_oid: `${id}-head`,
    role: "point_fix",
    health: "unknown",
  };
}

describe("cross-change AST clone candidate detection", () => {
  it("emits deterministic pairwise edges with physical anchors and no source tokens", () => {
    const evidence = [
      fn("pr-a", "src/a.ts", 10),
      fn("pr-b", "src/b.ts", 20),
      fn("pr-c", "src/c.ts", 30),
    ];

    const edges = detectCloneCandidates(evidence);
    expect(edges.map((edge) => [edge.from, edge.to])).toEqual([
      ["pr-a", "pr-b"],
      ["pr-a", "pr-c"],
      ["pr-b", "pr-c"],
    ]);
    for (const edge of edges) {
      expect(edge.kind).toBe("clone_candidate");
      expect(edge.refs.length).toBeGreaterThan(0);
      expect(edge.refs[0]).toMatch(/^ast:src\/[abc]\.ts:\d+-\d+~src\/[abc]\.ts:\d+-\d+@1\.0000$/);
    }
    expect(JSON.stringify(edges)).not.toContain("k:token-");
    expect(detectCloneCandidates([...evidence].reverse())).toEqual(edges);
  });

  it("ignores within-change duplicates and insufficient or dissimilar functions", () => {
    const evidence = [
      fn("pr-a", "src/a.ts", 10),
      fn("pr-a", "src/a-copy.ts", 10),
      fn("pr-b", "src/short.ts", 1, { tokens: ["k:one", "k:two"] }),
      fn("pr-c", "src/different.ts", 1, {
        tokens: Array.from({ length: 32 }, (_, index) => `k:other-${index}`),
      }),
    ];

    expect(detectCloneCandidates(evidence)).toEqual([]);
  });

  it("feeds clone evidence through queue analysis without changing preserve semantics", () => {
    const changes = [
      change("pr-a"),
      change("pr-b"),
    ];
    const cloneFunctions = [fn("pr-a", "src/a.ts", 10), fn("pr-b", "src/b.ts", 20)];
    const asOf = "2026-12-29T00:00:00.000Z";
    const view = inspectLocalQueue({
      data: { as_of: asOf, changes, clone_functions: cloneFunctions },
    });

    expect(view.edges).toContainEqual(expect.objectContaining({
      from: "pr-a",
      to: "pr-b",
      kind: "clone_candidate",
    }));
    expect(view.preserve).toEqual([]);
    const reordered = inspectLocalQueue({
      data: { as_of: asOf, changes: [...changes].reverse(), clone_functions: [...cloneFunctions].reverse() },
    });
    expect(reordered.snapshot_id).toBe(view.snapshot_id);
    expect(reordered.edges).toEqual(view.edges);
  });
});
