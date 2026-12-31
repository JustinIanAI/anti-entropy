import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { analyzeAstQuality, type AnalyzeAstQualityRequest } from "@seg/app";
import { astBlobIndexPath, createTreeSitterAstOracle } from "@seg/infra";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";

afterAll(cleanupSandboxes);

function cloneSource(index: number): string {
  const names = [
    ["trimmed", "ready", "mapped", "entry"],
    ["cleaned", "eligible", "converted", "item"],
    ["stripped", "filtered", "transformed", "value"],
    ["normalized", "accepted", "formatted", "record"],
  ][index]!;
  return `export function repair${index}(input: string, values: string[]): string {
  const ${names[0]} = input.trim();
  if (${names[0]}.length === 0) {
    throw new Error("empty-${index}");
  }
  const ${names[1]} = values.filter((${names[3]}) => ${names[3]}.length > 0);
  const ${names[2]} = ${names[1]}.map((${names[3]}) => ${names[3]}.toLowerCase());
  return ${names[2]}.join("|");
}
`;
}

function unrelatedSource(index: number): string {
  return `export function computeMetric${index}(a: number, b: number, c: number): number {
  let acc = a * ${index + 3} + b;
  for (let i = 0; i < c; i += 1) {
    acc = (acc ^ (i * 17)) + (b % 5);
  }
  return acc > 100 ? acc - 50 : acc + 10;
}
`;
}

function request(
  sandbox: GitSandbox,
  base: string,
  target: string,
  changedPaths: readonly string[],
): AnalyzeAstQualityRequest {
  return {
    cwd: sandbox.cwd,
    targetOid: target,
    diffBaseOid: base,
    config: configAt(sandbox, base),
    changedPaths,
  };
}

describe("persistent blob_oid SQLite AST index", () => {
  it("produces identical results on warm run while skipping unrelated indexed blobs", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    sandbox.write("src/clone0.ts", cloneSource(0));
    sandbox.write("src/clone1.ts", cloneSource(1));
    sandbox.write("src/clone2.ts", cloneSource(2));
    sandbox.write("src/unrelated0.ts", unrelatedSource(0));
    sandbox.write("src/unrelated1.ts", unrelatedSource(1));
    const base = sandbox.commitAll("corpus");

    sandbox.write("src/new-clone.ts", cloneSource(3));
    const target = sandbox.commitAll("add clone");

    const cold = await analyzeAstQuality({
      ...request(sandbox, base, target, ["src/new-clone.ts"]),
      useBlobIndex: true,
    });
    expect(existsSync(astBlobIndexPath(sandbox.cwd))).toBe(true);
    expect(cold.findings).toHaveLength(1);
    expect(cold.stats.target_files).toBe(6);

    const parsedOnWarm: string[] = [];
    const inner = createTreeSitterAstOracle();
    const warm = await analyzeAstQuality({
      ...request(sandbox, base, target, ["src/new-clone.ts"]),
      useBlobIndex: true,
      oracle: {
        parse: async (req) => {
          parsedOnWarm.push(req.path);
          return inner.parse(req);
        },
      },
    });

    expect(warm.findings).toEqual(cold.findings);
    expect(warm.stats).toEqual(cold.stats);
    expect(warm.not_measured).toEqual(cold.not_measured);
    expect(parsedOnWarm).toEqual(["src/new-clone.ts"]);
  });

  it("recovers cleanly from a corrupt index file and fails open on symlinked index paths", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    sandbox.write("src/clone0.ts", cloneSource(0));
    sandbox.write("src/clone1.ts", cloneSource(1));
    const base = sandbox.commitAll("corpus");

    sandbox.write("src/new-clone.ts", cloneSource(2));
    const target = sandbox.commitAll("add clone");

    const dbPath = astBlobIndexPath(sandbox.cwd);
    mkdirSync(dirname(dbPath), { recursive: true });
    writeFileSync(dbPath, "not-a-valid-sqlite-database");

    const recovered = await analyzeAstQuality({
      ...request(sandbox, base, target, ["src/new-clone.ts"]),
      useBlobIndex: true,
    });
    expect(recovered.findings).toHaveLength(1);
    expect(recovered.detector_errors).toEqual([]);

    const symlinkSandbox = new GitSandbox(false);
    writeSegConfig(symlinkSandbox);
    symlinkSandbox.write("src/clone0.ts", cloneSource(0));
    symlinkSandbox.write("src/clone1.ts", cloneSource(1));
    const symBase = symlinkSandbox.commitAll("corpus");
    symlinkSandbox.write("src/new-clone.ts", cloneSource(2));
    const symTarget = symlinkSandbox.commitAll("add clone");

    const symDbPath = astBlobIndexPath(symlinkSandbox.cwd);
    mkdirSync(dirname(symDbPath), { recursive: true });
    symlinkSync("/tmp/nonexistent-ast-index.db", symDbPath);

    const fallback = await analyzeAstQuality({
      ...request(symlinkSandbox, symBase, symTarget, ["src/new-clone.ts"]),
      useBlobIndex: true,
    });
    expect(fallback.findings).toHaveLength(1);
    expect(fallback.detector_errors).toEqual([]);
  });
});
