import { describe, expect, it } from "vitest";
import {
  extractSourceFacts,
  matchArchitectureGlob,
  normalizeTreePath,
  parseContractValue,
  resolveTreeImport,
} from "@seg/core";

const treePaths = [
  "src/a.ts",
  "src/b.ts",
  "src/c/index.ts",
  "src/d.ts",
  "packages/core/src/index.ts",
  "pkg/__init__.py",
  "pkg/b.py",
  "pkg/c/__init__.py",
  "pkg/c/mod.py",
];

function facts(path: string, source: string, paths = treePaths, pathAliases?: Record<string, readonly string[]>) {
  return extractSourceFacts(path, source, { treePaths: paths, pathAliases });
}

describe("tree path and glob normalization", () => {
  it.each([
    ["./src/./a.ts", "src/a.ts"],
    ["src/nested/../a.ts", "src/a.ts"],
    ["/src/a.ts", "src/a.ts"],
    ["src//a.ts", "src/a.ts"],
  ])("normalizes %s to %s", (input, expected) => {
    expect(normalizeTreePath(input)).toBe(expected);
  });

  it.each([
    ["packages/core/src/a.ts", "packages/core/**", true],
    ["bin/review.mjs", "bin/**/*.{mjs,js,ts,py}", true],
    ["src/a.ts", "bin/**", false],
  ])("matches brace glob %s against %s", (path, glob, expected) => {
    expect(matchArchitectureGlob(path, glob)).toBe(expected);
  });

  it("resolves relative TypeScript files, directory indexes and explicit aliases", () => {
    expect(resolveTreeImport("src/a.ts", "./b", "typescript", treePaths)).toBe("src/b.ts");
    expect(resolveTreeImport("src/a.ts", "./c", "typescript", treePaths)).toBe("src/c/index.ts");
    expect(resolveTreeImport("src/a.ts", "./missing", "typescript", treePaths)).toBeNull();
    expect(resolveTreeImport(
      "src/a.ts",
      "@core/index",
      "typescript",
      treePaths,
      { "@core/*": ["packages/core/src/*"] },
    )).toBe("packages/core/src/index.ts");
  });
});

describe("multi-language dependency extraction", () => {
  it("handles ESM import/export-from, CommonJS require and type-only imports", () => {
    const result = facts("src/a.ts", `
      import { value } from "./b";
      export { other } from "./c";
      const d = require("./d");
      import type { Stats } from "node:fs";
      import "node:path";
      import external from "left-pad";
      const dynamic = import(variableName);
      import "./missing-file";
    `);

    expect(result.dependencies.map((dependency) => ({
      specifier: dependency.specifier,
      resolvedPath: dependency.resolvedPath,
      kind: dependency.kind,
      external: dependency.external,
    }))).toEqual(expect.arrayContaining([
      { specifier: "./b", resolvedPath: "src/b.ts", kind: "esm", external: false },
      { specifier: "./c", resolvedPath: "src/c/index.ts", kind: "export", external: false },
      { specifier: "./d", resolvedPath: "src/d.ts", kind: "cjs", external: false },
      { specifier: "node:fs", resolvedPath: undefined, kind: "type", external: true },
      { specifier: "node:path", resolvedPath: undefined, kind: "esm", external: true },
      { specifier: "left-pad", resolvedPath: undefined, kind: "esm", external: true },
    ]));
    expect(result.issues).toContain("unresolved_relative_import:src/a.ts:./missing-file");
    expect(result.issues.some((issue) => issue.startsWith("dynamic_import:"))).toBe(true);
  });

  it("reports an unresolved relative import instead of treating it as no dependency", () => {
    const result = facts("src/a.ts", `import "./missing-file";`);
    expect(result.dependencies[0]).toMatchObject({ specifier: "./missing-file", resolvedPath: undefined });
    expect(result.issues).toEqual(["unresolved_relative_import:src/a.ts:./missing-file"]);
  });

  it("handles Python import/from and relative package resolution", () => {
    const result = facts("pkg/a.py", `
import os
from .b import value
from .c import mod
from .c.mod import value
import pkg.b
`);

    expect(result.dependencies.map((dependency) => [dependency.specifier, dependency.resolvedPath])).toEqual([
      ["os", undefined],
      [".b", "pkg/b.py"],
      [".c", "pkg/c/__init__.py"],
      [".c.mod", "pkg/c/mod.py"],
      ["pkg.b", undefined],
    ]);
    expect(result.dependencies[0]?.external).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it.each([
    ["typescript", `
      // import x from "./b";
      /* export * from "./c"; */
      const text = 'require("./d")';
      const template = \`import "./missing-file"\`;
    `],
    ["python", `
      # from .b import value
      text = "from .c import mod"
      doc = '''import pkg.b'''
    `],
  ])("ignores comments and string examples in %s", (language, source) => {
    const path = language === "python" ? "pkg/a.py" : "src/a.ts";
    expect(facts(path, source).dependencies).toEqual([]);
    expect(facts(path, source).issues).toEqual([]);
  });

  it("does not guess unresolved aliases without explicit configuration", () => {
    const result = facts("src/a.ts", `import { x } from "@/b";`);
    expect(result.dependencies[0]?.resolvedPath).toBeUndefined();
    expect(result.issues).toContain("unresolved_alias:src/a.ts:@/b");
  });
});

describe("sink call extraction", () => {
  it("keeps real calls but ignores comments and string examples", () => {
    const result = facts("src/a.ts", `
      // sh('gh', ['status'])
      const example = "sh('gh', ['status'])";
      sh('gh', ['pr', 'list']);
    `);
    expect(result.sinks).toHaveLength(1);
    expect(result.sinks[0]?.text).toContain("sh('gh'");
    expect(result.sinks[0]?.line).toBe(4);
  });

  it("extracts Python subprocess calls without treating documentation strings as calls", () => {
    const result = facts("pkg/a.py", `
# subprocess.run(["gh", "pr", "list"])
example = 'subprocess.run(["gh"])'
subprocess.run(["gh", "pr", "list"], check=True)
`);
    expect(result.sinks).toHaveLength(1);
    expect(result.sinks[0]?.text).toContain("subprocess.run");
  });
});

describe("explicit contract constant extraction", () => {
  it.each([
    ["typescript", "export const MAX_WRITE_BYTES = 262145;", { kind: "number", value: 262145 }],
    ["python", "MAX_WRITE_BYTES = 262145", { kind: "number", value: 262145 }],
    [
      "typescript",
      `export enum Direction { Up = "up", Down = "down" }`,
      { kind: "string_set", values: ["down", "up"] },
    ],
    [
      "typescript",
      `export type Direction = "up" | "down";`,
      { kind: "string_set", values: ["down", "up"] },
    ],
    [
      "python",
      `class Direction(str, Enum):\n    UP = "up"\n    DOWN = "down"`,
      { kind: "string_set", values: ["down", "up"] },
    ],
  ])("parses %s %s", (language, source, expected) => {
    const symbol = source.includes("MAX_WRITE") ? "MAX_WRITE_BYTES" : "Direction";
    expect(parseContractValue(symbol, source, language)).toEqual(expected);
  });

  it.each([
    ["typescript", `const unrelated = "up";`, "Direction"],
    ["typescript", `export const Direction = condition ? "up" : "down";`, "Direction"],
    ["python", `Direction = unknown_function()`, "Direction"],
  ])("returns null rather than scraping arbitrary strings", (language, source, symbol) => {
    expect(parseContractValue(symbol, source, language)).toBeNull();
  });
});
