import { describe, expect, it } from "vitest";
import { createTreeSitterAstOracle } from "@seg/infra";

describe("Level-B AST OID reuse", () => {
  it("reuses an immutable parsed tree for the same language and blob OID", async () => {
    const oracle = createTreeSitterAstOracle();
    const request = {
      path: "src/old.ts",
      source: "export function old() { return 1; }\n",
      oid: "a".repeat(40),
    };
    const first = await oracle.parse(request);
    const second = await oracle.parse(request);
    expect(second.root).toBe(first.root);
    expect(second.functions).toBe(first.functions);
  });
});
