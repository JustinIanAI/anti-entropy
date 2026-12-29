import { describe, expect, it } from "vitest";
import {
  createNgrams,
  lshCandidatePairs,
  minHashSignature,
  normalizeFunctionSkeleton,
} from "@seg/app";
import { createTreeSitterAstOracle } from "@seg/infra";

const oracle = createTreeSitterAstOracle();

async function skeleton(path: string, source: string): Promise<string[]> {
  const parsed = await oracle.parse({ path, source });
  expect(parsed.functions).toHaveLength(1);
  return normalizeFunctionSkeleton(parsed.functions[0]!, source);
}

describe("AST function skeleton", () => {
  it("removes local names and literal values while retaining control flow and operators", async () => {
    const left = await skeleton("left.ts", `
      function authorizeUser(user, permission) {
        if (user.role === "admin" && permission !== "deny") {
          return "allowed";
        }
        return "denied";
      }
    `);
    const right = await skeleton("right.ts", `
      function checkAccess(account, scope) {
        if (account.role === "owner" && scope !== "block") {
          return "allowed";
        }
        return "denied";
      }
    `);

    expect(left).toEqual(right);
    expect(left.join(" ")).toContain("if_statement");
    expect(left.join(" ")).toContain("return_statement");
    expect(left).toContain("op:===");
    expect(left).toContain("op:!==");
    expect(left.join(" ")).not.toMatch(/authorizeUser|checkAccess|permission|admin|deny|owner/);
  });

  it("keeps changed operators and control-flow structure distinguishable", async () => {
    const left = await skeleton("left.ts", `function run(value) {
      if (value > 0) { return value; }
      return 0;
    }`);
    const right = await skeleton("right.ts", `function run(value) {
      for (const item of value) { console.log(item); }
      return null;
    }`);

    expect(left).not.toEqual(right);
    expect(createNgrams(left, 3).size).toBeGreaterThan(0);
  });

  it("parses Python function names and normalizes defs and assertions", async () => {
    const source = `def authorize(user, permission):
    if user.role == "admin":
        assert can_access(user, permission)
        return True
    return False
`;
    const parsed = await oracle.parse({ path: "auth.py", source });
    expect(parsed.language).toBe("python");
    expect(parsed.functions[0]?.name).toBe("authorize");
    expect(normalizeFunctionSkeleton(parsed.functions[0]!, source)).toContain("n:assert_statement");
  });
});

describe("deterministic similarity index", () => {
  it("creates 3-grams and stable MinHash signatures", () => {
    const grams = createNgrams(["if", "x", "return", "x"], 3);
    expect(grams.size).toBe(2);
    const signature = minHashSignature(grams);
    expect(signature).toHaveLength(64);
    expect(minHashSignature(new Set(grams))).toEqual(signature);
    expect(minHashSignature(createNgrams(["other", "tokens", "here"], 3))).not.toEqual(signature);
  });

  it("uses LSH bands to return only candidate pairs for exact matching signatures", () => {
    const left = minHashSignature(new Set(["a", "b", "c", "d"]));
    const right = minHashSignature(new Set(["a", "b", "c", "d"]));
    const unrelated = minHashSignature(new Set(["w", "x", "y", "z"]));

    expect(lshCandidatePairs([
      { id: "left", signature: left },
      { id: "right", signature: right },
      { id: "other", signature: unrelated },
    ])).toEqual([["left", "right"]]);
  });
});
