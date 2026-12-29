import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as app from "@seg/app";
import { createTreeSitterAstOracle } from "@seg/infra";
import { projectRoot } from "../../integration/git/helpers.js";

interface LevelBTarget {
  symbol: string;
  path?: string;
}

interface ExpectedReference {
  path: string;
  line?: number;
  resolved_target: string;
}

interface LevelBCase {
  id: string;
  files: Record<string, string>;
  targets: LevelBTarget[];
  expected: ExpectedReference[];
  unresolved?: boolean;
}

interface LevelBReference extends ExpectedReference {
  line: number;
  symbol: string;
}

interface LevelBResult {
  references: LevelBReference[];
  unresolved: Array<{ path: string; code: string }>;
}

type AnalyzeLevelB = (input: {
  sources: Array<{ path: string; source: string }>;
  targets: LevelBTarget[];
  oracle: ReturnType<typeof createTreeSitterAstOracle>;
}) => Promise<LevelBResult>;

const fixture = JSON.parse(readFileSync(
  resolve(projectRoot, "tests/fixtures/level-b-cases.json"),
  "utf8",
)) as { schema_version: string; cases: LevelBCase[] };

describe("language-independent Level-B reference cases", () => {
  it("exposes the source-tree analyzer before behavior is implemented", () => {
    expect(fixture.schema_version).toBe("seg_level_b_case_table_v1");
    expect(new Set(fixture.cases.map((item) => item.id)).size).toBe(fixture.cases.length);
    expect((app as Record<string, unknown>).analyzeLevelBSourceTree).toBeTypeOf("function");
  });

  it.each(fixture.cases)("$id", async (testCase) => {
    const analyze = (app as Record<string, unknown>).analyzeLevelBSourceTree as AnalyzeLevelB;
    const result = await analyze({
      sources: Object.entries(testCase.files).map(([path, source]) => ({ path, source })),
      targets: testCase.targets,
      oracle: createTreeSitterAstOracle(),
    });
    const actual = result.references.map((reference) => ({
      path: reference.path,
      line: reference.line,
      resolved_target: reference.resolved_target,
    }));
    const expected = testCase.expected.map((reference) => ({
      path: reference.path,
      ...(reference.line ? { line: reference.line } : {}),
      resolved_target: reference.resolved_target,
    }));
    if (testCase.expected.every((reference) => reference.line === undefined)) {
      expect(actual.map(({ path, resolved_target }) => ({ path, resolved_target })))
        .toEqual(expected.map(({ path, resolved_target }) => ({ path, resolved_target })));
    } else {
      expect(actual).toEqual(expected);
    }
    expect(result.unresolved.length > 0).toBe(testCase.unresolved === true);
  });
});
