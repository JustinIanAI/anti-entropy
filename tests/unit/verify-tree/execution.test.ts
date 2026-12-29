import { describe, expect, it, vi } from "vitest";
import {
  executeVerifyTree,
  selectVerifyTreeNodes,
  validateVerifyTree,
  type VerifyTreeNode,
} from "@seg/core";

function node(
  id: string,
  level: VerifyTreeNode["level"] = "L0",
  dependsOn: string[] = [],
  extra: Partial<VerifyTreeNode> = {},
): VerifyTreeNode {
  return { id, level, depends_on: dependsOn, ...extra };
}

describe("VerifyTree DAG validation", () => {
  it("accepts a diamond with a shared dependency and rejects an unreachable component", () => {
    const diamond = [
      node("input"),
      node("left", "L1", ["input"]),
      node("right", "L1", ["input"]),
      node("shared", "L2", ["left", "right"]),
    ];
    expect(validateVerifyTree(diamond, ["input"])).toEqual([]);

    const orphan = node("orphan", "L1", []);
    expect(validateVerifyTree([...diamond, orphan], ["input"]).join("\n")).toContain("not reachable from root");
  });

  it("rejects duplicate ids, missing dependencies and cycles before execution", async () => {
    const invalid = [node("input"), node("input", "L1", ["missing"])];
    const detector = vi.fn(async () => ({ outcome: "fact" as const, findings: [] }));
    await expect(executeVerifyTree(invalid, { changedPaths: [] }, detector)).rejects.toThrow(/duplicate|unknown/);
    expect(detector).not.toHaveBeenCalled();

    const cyclic = [node("a", "L0", ["b"]), node("b", "L1", ["a"])];
    expect(validateVerifyTree(cyclic).join("\n")).toContain("cycle");
  });
});

describe("VerifyTree candidate selection and execution states", () => {
  const nodes = [
    node("input", "L0", [], { required: true }),
    node("core", "L1", ["input"], { scopes: ["src/core/**"] }),
    node("infra", "L1", ["input"], { scopes: ["src/infra/**"] }),
    node("global", "L0", ["input"], { required: true }),
  ];

  it("prunes only nodes outside the diff intersection while retaining required global checks", () => {
    expect([...selectVerifyTreeNodes(nodes, ["src/core/a.ts"])].sort()).toEqual(["core", "global", "input"]);
    expect([...selectVerifyTreeNodes(nodes, [])].sort()).toEqual(["global", "input"]);
    expect(selectVerifyTreeNodes(nodes, ["src/core/a.ts"]).has("infra")).toBe(false);

    const chain = [
      node("input", "L0", [], { required: true }),
      node("parent", "L1", ["input"], { scopes: ["src/shared/**"] }),
      node("child", "L2", ["parent"], { scopes: ["src/child/**"] }),
    ];
    expect([...selectVerifyTreeNodes(chain, ["src/child/a.ts"])].sort())
      .toEqual(["child", "input", "parent"]);
  });

  it("executes shared nodes once in level order and preserves a fixed external input digest", async () => {
    const diamond = [
      node("input", "L0", [], { required: true }),
      node("left", "L1", ["input"], { required: true }),
      node("right", "L1", ["input"], { required: true }),
      node("shared", "L2", ["left", "right"], { required: true }),
    ];
    const calls: string[] = [];
    const detector = vi.fn(async (current: VerifyTreeNode, context: { externalInputDigest?: string }) => {
      calls.push(`${current.id}:${context.externalInputDigest}`);
      return { outcome: "fact" as const, findings: [] };
    });

    const result = await executeVerifyTree(diamond, {
      changedPaths: [],
      externalInputDigest: "external-input-v1",
    }, detector);

    expect(calls).toEqual([
      "input:external-input-v1",
      "left:external-input-v1",
      "right:external-input-v1",
      "shared:external-input-v1",
    ]);
    expect(detector).toHaveBeenCalledTimes(4);
    expect(result.external_input_digest).toBe("external-input-v1");
    expect(result.summary).toEqual({
      total_nodes: 4,
      pruned_clean_nodes: 0,
      verified_fact_nodes: 4,
      ambiguous_slice_nodes: 0,
    });
  });

  it("isolates a throwing detector, keeps independent nodes verified and never maps errors to CLEAN", async () => {
    const independent = [
      node("input", "L0", [], { required: true }),
      node("broken", "L1", ["input"], { required: true }),
      node("healthy", "L1", ["input"], { required: true }),
    ];
    const result = await executeVerifyTree(independent, { changedPaths: [] }, async (current) => {
      if (current.id === "broken") throw new Error("detector exploded");
      return current.id === "healthy"
        ? { outcome: "fact" as const, findings: [] }
        : { outcome: "fact" as const, findings: [] };
    });

    expect(result.records.find((record) => record.node_id === "broken")).toMatchObject({
      state: "AMBIGUOUS_SLICE",
      outcome: "error",
      error: "detector exploded",
    });
    expect(result.records.find((record) => record.node_id === "healthy")).toMatchObject({
      state: "VERIFIED_FACT",
      outcome: "fact",
    });
    expect(result.records.find((record) => record.state === "CLEAN")).toBeUndefined();
    expect(result.detector_errors).toEqual([{ detector_id: "broken", message: "detector exploded" }]);
    expect(result.not_measured).toContain("detector_error:broken");
    expect(result.summary).toEqual({
      total_nodes: 3,
      pruned_clean_nodes: 0,
      verified_fact_nodes: 2,
      ambiguous_slice_nodes: 1,
    });
    expect(result.summary.total_nodes).toBe(
      result.summary.pruned_clean_nodes
      + result.summary.verified_fact_nodes
      + result.summary.ambiguous_slice_nodes,
    );
  });

  it("marks insufficient evidence ambiguous and pruned nodes CLEAN", async () => {
    const result = await executeVerifyTree(nodes, { changedPaths: ["src/core/a.ts"] }, async (current) => {
      if (current.id === "core") {
        return { outcome: "insufficient" as const, findings: [], not_measured: ["ast_unavailable"] };
      }
      return { outcome: "fact" as const, findings: [] };
    });

    expect(result.records.find((record) => record.node_id === "infra")).toMatchObject({
      state: "CLEAN",
      outcome: "pruned",
    });
    expect(result.records.find((record) => record.node_id === "core")).toMatchObject({
      state: "AMBIGUOUS_SLICE",
      outcome: "insufficient",
    });
    expect(result.not_measured).toContain("ast_unavailable");
    expect(result.summary).toEqual({
      total_nodes: 4,
      pruned_clean_nodes: 1,
      verified_fact_nodes: 2,
      ambiguous_slice_nodes: 1,
    });
  });
});
