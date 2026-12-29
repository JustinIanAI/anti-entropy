import { describe, expect, it } from "vitest";
import { measureFormalSolve } from "@seg/app";
import {
  findEntrypointCoverageGaps,
  findEnumMismatch,
  findGatewayBypass,
  findLayerViolation,
  findNewViolations,
  findNumericLeViolation,
  isReachable,
  isSubset,
  setDifference,
  setEqual,
  shortestCounterexamplePath,
  transitiveClosure,
  type DirectedGraph,
  type GraphEdge,
} from "@seg/core";

function edge(from: string, to: string, id?: string): GraphEdge {
  return id === undefined ? { from, to } : { from, to, id };
}

function graph(edges: GraphEdge[], nodes: string[] = []): DirectedGraph {
  return { nodes, edges };
}

describe("transitive closure", () => {
  it.each([
    ["empty graph", graph([]), []],
    [
      "shared DAG",
      graph(
        [edge("a", "b"), edge("b", "d"), edge("a", "c"), edge("c", "d")],
        ["a", "b", "c", "d", "isolated"],
      ),
      [
        ["a", "b"],
        ["a", "c"],
        ["a", "d"],
        ["b", "d"],
        ["c", "d"],
      ],
    ],
    ["self loop only reaches itself through a non-empty path", graph([edge("loop", "loop")]), [["loop", "loop"]]],
  ])("computes a deterministic positive closure for %s", (_name, input, expected) => {
    expect(transitiveClosure(input)).toEqual(expected);
  });
});

describe("shortest deterministic counterexample paths", () => {
  it("prefers fewer edges over lexicographic node order", () => {
    const input = graph([
      edge("entry", "z"),
      edge("z", "sink"),
      edge("entry", "a"),
      edge("a", "long"),
      edge("long", "sink"),
    ]);

    expect(shortestCounterexamplePath(input, ["entry"], ["sink"])?.nodes).toEqual(["entry", "z", "sink"]);
  });

  it.each([
    ["node path", [edge("entry", "z"), edge("z", "sink"), edge("entry", "a"), edge("a", "sink")], ["entry", "a", "sink"], ["entry->a", "a->sink"]],
    [
      "edge id when node paths tie",
      [edge("a", "b", "z-edge"), edge("a", "b", "a-edge"), edge("b", "sink")],
      ["a", "b", "sink"],
      ["a-edge", "b->sink"],
    ],
  ])("breaks equal-length ties by %s", (_name, edges, nodes, edgeIds) => {
    const result = shortestCounterexamplePath(graph(edges), [nodes[0]!], ["sink"]);
    expect(result?.nodes).toEqual(nodes);
    expect(result?.edges).toEqual(edgeIds);
  });

  it("supports multiple sources and sinks and returns null for an empty graph", () => {
    const input = graph([edge("z-source", "sink-b"), edge("a-source", "sink-a")]);
    expect(shortestCounterexamplePath(input, ["z-source", "a-source"], ["sink-b", "sink-a"])?.nodes).toEqual([
      "a-source",
      "sink-a",
    ]);
    expect(shortestCounterexamplePath(graph([]), ["entry"], ["sink"])).toBeNull();
  });

  it("removes authorized nodes from reachability", () => {
    const input = graph([edge("entry", "adapter"), edge("adapter", "sink")]);
    expect(isReachable(input, "entry", "sink")).toBe(true);
    expect(isReachable(input, "entry", "sink", { removedNodes: ["adapter"] })).toBe(false);
    expect(
      shortestCounterexamplePath(input, ["entry"], ["sink"], { removedNodes: ["adapter"] }),
    ).toBeNull();
  });
});

describe("layer dependency invariant", () => {
  const policy = {
    nodeLayers: {
      "l0/a": "L0",
      "l0/same": "L0",
      "l1/b": "L1",
      "l1/other": "L1",
      "l2/c": "L2",
    },
    allowedDependencies: { L0: ["L1"], L1: ["L2"], L2: [] },
  };

  it("returns the shortest full cross-layer chain for forbidden transitive reachability", () => {
    const input = graph([
      edge("l0/a", "l1/b"),
      edge("l1/b", "l2/c"),
      edge("l0/a", "l0/same"),
    ]);

    const violation = findLayerViolation(input, policy);
    expect(violation).toMatchObject({
      code: "layer_dependency",
      path: ["l0/a", "l1/b", "l2/c"],
      fromLayer: "L0",
      toLayer: "L2",
    });
  });

  it.each([
    ["empty graph", graph([])],
    [
      "same-layer and explicitly allowed dependencies",
      graph([edge("l0/a", "l0/same"), edge("l0/a", "l1/b"), edge("l1/other", "l2/c")]),
    ],
  ])("does not report %s", (_name, input) => {
    expect(findLayerViolation(input, policy)).toBeNull();
  });

  it("accepts a directly declared L0 to L2 dependency when configured", () => {
    const input = graph([edge("l0/a", "l1/b"), edge("l1/b", "l2/c")]);
    expect(
      findLayerViolation(input, { ...policy, allowedDependencies: { L0: ["L1", "L2"], L1: ["L2"], L2: [] } }),
    ).toBeNull();
  });
});

describe("non-bypass gateway invariant", () => {
  const policy = {
    entries: ["review.js"],
    sinks: ["gh-call"],
    authorizedNodes: ["github-queue.ts"],
  };

  it("returns the exact bypass chain while excluding the authorized adapter", () => {
    const input = graph([
      edge("review.js", "github-queue.ts"),
      edge("github-queue.ts", "gh-call"),
      edge("review.js", "shared.ts"),
      edge("shared.ts", "gh-call"),
    ]);

    expect(findGatewayBypass(input, policy)).toEqual({
      code: "gateway_bypass",
      path: ["review.js", "shared.ts", "gh-call"],
      edges: ["review.js->shared.ts", "shared.ts->gh-call"],
    });
  });

  it.each([
    [
      "the only path goes through an authorized adapter",
      graph([edge("review.js", "github-queue.ts"), edge("github-queue.ts", "gh-call")]),
    ],
    ["a clean graph", graph([edge("review.js", "tests/review.test.ts")])],
    ["an empty graph", graph([])],
  ])("reports no bypass for %s", (_name, input) => {
    expect(findGatewayBypass(input, policy)).toBeNull();
  });
});

describe("set algebra and entrypoint coverage", () => {
  it.each([
    { left: ["a", "a"], right: ["a", "b"], subset: true, equal: false, difference: [] },
    { left: ["b", "a", "a"], right: ["b"], subset: false, equal: false, difference: ["a"] },
    { left: ["b", "a"], right: ["a", "b"], subset: true, equal: true, difference: [] },
  ])("computes subset, equality and sorted unique difference for $left", ({ left, right, subset, equal, difference }) => {
    expect(isSubset(left, right)).toBe(subset);
    expect(setEqual(left, right)).toBe(equal);
    expect(setDifference(left, right)).toEqual(difference);
  });

  it.each([
    [["bin/cli.js", "scripts/check.ts"], ["scripts/check.ts"], ["bin/cli.js"]],
    [["bin/cli.js", "scripts/check.ts"], ["scripts/check.ts", "bin/cli.js"], null],
    [["bin/cli.js"], ["bin/cli.js", "tests/cli.test.ts"], null],
    [[], [], null],
  ])("finds uncovered entries %#", (entries, scanned, expected) => {
    const violation = findEntrypointCoverageGaps(entries, scanned);
    expect(violation?.missing ?? null).toEqual(expected);
    if (expected !== null) expect(violation?.code).toBe("entrypoint_coverage");
  });
});

describe("differential monotonicity", () => {
  it.each([
    [["E1", "E2"], ["E1", "E2", "E3"], ["E3"]],
    [["E1", "E2"], ["E1", "E2"], null],
    [["E1", "E2"], ["E1"], null],
    [["E2"], ["E3", "E1", "E3", "E2"], ["E1", "E3"]],
  ])("only reports target violations absent from base", (base, target, expected) => {
    const violation = findNewViolations(base, target);
    expect(violation?.newViolations ?? null).toEqual(expected);
    if (expected !== null) expect(violation?.code).toBe("new_violations");
  });
});

describe("contract symmetry and numeric_le", () => {
  it.each([
    [["a", "b", "skip"], ["a", "b"], { producerOnly: ["skip"], consumerOnly: [] }],
    [["a", "b"], ["a", "b", "skip"], { producerOnly: [], consumerOnly: ["skip"] }],
    [["a"], ["b"], { producerOnly: ["a"], consumerOnly: ["b"] }],
    [["b", "a"], ["a", "b"], null],
  ])("compares enum/constant sets %#", (producer, consumer, expected) => {
    const violation = findEnumMismatch(producer, consumer);
    if (expected === null) {
      expect(violation).toBeNull();
    } else {
      expect(violation).toMatchObject({ code: "enum_mismatch", ...expected });
    }
  });

  it.each([
    [262145, 262144, true],
    [262144, 262144, false],
    [131072, 262144, false],
    [0, 0, false],
  ])("compares write_max %i with read_max %i", (writeMax, readMax, violates) => {
    const violation = findNumericLeViolation(writeMax, readMax);
    expect(violation !== null).toBe(violates);
    if (violation) expect(violation).toEqual({ code: "numeric_le", left: writeMax, right: readMax });
  });
});

describe("formal solver timing boundary", () => {
  it("records formal_solver_ms with an injected clock in app, not core", () => {
    const ticks = [100, 105];
    const result = measureFormalSolve(
      () => findNumericLeViolation(2, 1),
      () => ticks.shift()!,
    );

    expect(result).toEqual({
      result: { code: "numeric_le", left: 2, right: 1 },
      formal_solver_ms: 5,
    });
  });
});
