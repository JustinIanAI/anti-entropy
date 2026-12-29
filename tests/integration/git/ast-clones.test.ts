import { afterAll, describe, expect, it } from "vitest";
import { analyzeAstQuality, type AnalyzeAstQualityRequest } from "@seg/app";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";
import { evidencePath, expectValidFinding } from "./report-contract.js";

afterAll(cleanupSandboxes);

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

function cloneSource(index: number): string {
  const names = [
    ["trimmed", "ready", "mapped", "entry"],
    ["cleaned", "eligible", "converted", "item"],
    ["stripped", "filtered", "transformed", "value"],
    ["normalized", "accepted", "formatted", "record"],
    ["parsed", "matched", "rendered", "element"],
    ["sanitized", "selected", "encoded", "candidate"],
    ["validated", "allowed", "produced", "part"],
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

describe("AST clone candidates", () => {
  it("reports a seven-file isomorphic wave with immutable function and candidate anchors", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    const paths = Array.from({ length: 7 }, (_, index) => `src/clone${index}.ts`);
    paths.forEach((path, index) => sandbox.write(path, cloneSource(index)));
    const target = sandbox.commitAll("clones");

    const result = await analyzeAstQuality(request(sandbox, base, target, paths));
    const clones = result.findings.filter((finding) => finding.rule_id === "cluster.boilerplate-clone-wave");

    expect(result.not_measured).toEqual([]);
    expect(clones).toHaveLength(7);
    expect(new Set(clones.map(evidencePath))).toEqual(new Set(paths));
    for (const finding of clones) {
      expectValidFinding(finding);
      expect(finding.title).toMatch(/candidate/i);
      expect(finding.analysis_method).toBe("deterministic_la");
      expect(finding.basis).toBe("structural_candidate");
      const primary = finding.evidence[0]!;
      expect(primary.revision).toBe(target);
      expect(primary.blob_oid).toMatch(/^[0-9a-f]{40,64}$/);
      expect(primary.locator).toMatch(/:\d+-\d+$/);
      expect(finding.evidence.length).toBeGreaterThanOrEqual(3);
      expect(finding.evidence.some((evidence) => (evidence.ast_jaccard ?? 0) >= 0.55)).toBe(true);
      expect(finding.evidence.some((evidence) => evidence.locator.includes("clone"))).toBe(true);
    }
  });

  it("does not turn a small two-function similarity into a wave", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    const paths = ["src/small-a.ts", "src/small-b.ts"];
    sandbox.write(paths[0]!, cloneSource(0));
    sandbox.write(paths[1]!, cloneSource(1));
    const target = sandbox.commitAll("two clones");

    const result = await analyzeAstQuality(request(sandbox, base, target, paths));
    expect(result.findings.some((finding) => finding.rule_id === "cluster.boilerplate-clone-wave")).toBe(false);
  });

  it("does not flag legitimate platform and serialization variants as a clone wave", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    const sources = [
      `export function platformPath(input: string): string {
        const drive = input.slice(0, 2);
        if (drive === "C:") { return input.replaceAll("/", "\\\\"); }
        return "C:\\\\" + input;
      }`,
      `export function platformPath(input: string): string {
        if (input.startsWith("/")) { return input; }
        const home = process.env.HOME ?? "/tmp";
        return home + "/" + input;
      }`,
      `export function formatPayload(input: unknown): string {
        const envelope = { version: 1, payload: input, generated: false };
        return JSON.stringify(envelope, null, 2);
      }`,
    ];
    const paths = ["src/win32.ts", "src/posix.ts", "src/json-format.ts"];
    sources.forEach((source, index) => sandbox.write(paths[index]!, source));
    const target = sandbox.commitAll("platform variants");

    const result = await analyzeAstQuality(request(sandbox, base, target, paths));
    expect(result.findings.filter((finding) => finding.rule_id === "cluster.boilerplate-clone-wave")).toEqual([]);
  });
});
