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

  it("streams unchanged corpus files against changed query functions without flagging unchanged files", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    sandbox.write("src/existing0.ts", cloneSource(0));
    sandbox.write("src/existing1.ts", cloneSource(1));
    sandbox.write("src/existing2.ts", cloneSource(2));
    const base = sandbox.commitAll("existing corpus");

    sandbox.write("src/new-clone.ts", cloneSource(3));
    const target = sandbox.commitAll("add one matching file");

    const result = await analyzeAstQuality(request(sandbox, base, target, ["src/new-clone.ts"]));
    const clones = result.findings.filter((finding) => finding.rule_id === "cluster.boilerplate-clone-wave");

    expect(clones).toHaveLength(1);
    expect(evidencePath(clones[0]!)).toBe("src/new-clone.ts");
    expect(clones[0]!.evidence.slice(1).map((item) => item.locator)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("src/existing0.ts:"),
        expect.stringContaining("src/existing1.ts:"),
        expect.stringContaining("src/existing2.ts:"),
      ]),
    );
    expect(result.stats.target_files).toBe(4);
    expect(result.stats.eligible_functions).toBe(1);
  });

  it("skips parsing unchanged corpus files when no changed AST functions are eligible", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    sandbox.write("src/existing0.ts", cloneSource(0));
    sandbox.write("src/existing1.ts", cloneSource(1));
    const base = sandbox.commitAll("existing corpus");

    sandbox.write("docs/notes.md", "# Docs only change\n");
    const target = sandbox.commitAll("docs only");

    let parseCalls = 0;
    const result = await analyzeAstQuality({
      ...request(sandbox, base, target, ["docs/notes.md"]),
      oracle: {
        parse: async () => {
          parseCalls += 1;
          throw new Error("should not parse unchanged files when no AST query functions exist");
        },
      },
    });

    expect(parseCalls).toBe(0);
    expect(result.findings).toEqual([]);
    expect(result.stats.eligible_functions).toBe(0);
  });

  it("marks oversized generated files as not_measured instead of parsing them", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");

    const hugeGenerated = `export const table = [${Array.from({ length: 60000 }, () => "123456789").join(",")}];\n`;
    sandbox.write("src/generated-huge.js", hugeGenerated);
    const target = sandbox.commitAll("add huge generated file");

    let parseCalls = 0;
    const result = await analyzeAstQuality({
      ...request(sandbox, base, target, ["src/generated-huge.js"]),
      oracle: {
        parse: async () => {
          parseCalls += 1;
          throw new Error("should not parse oversized blobs");
        },
      },
    });

    expect(parseCalls).toBe(0);
    expect(result.not_measured).toContain("ast_not_measured:src/generated-huge.js:file_too_large");
  });

  it("only streams unchanged corpus files matching active query language families", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    sandbox.write("src/unrelated.ts", cloneSource(0));
    sandbox.write("src/unrelated.js", "export function noop(x) { return x + 1; }\n");
    sandbox.write("src/existing.py", "def helper(items):\n    out = [x.strip() for x in items if x]\n    return '|'.join(out)\n");
    const base = sandbox.commitAll("mixed languages");

    sandbox.write(
      "src/changed.py",
      "def repair(values):\n    cleaned = [v.strip() for v in values if v]\n    if not cleaned:\n        raise ValueError('empty')\n    return '|'.join(cleaned)\n",
    );
    const target = sandbox.commitAll("python only change");

    const parsedPaths: string[] = [];
    const { createTreeSitterAstOracle } = await import("@seg/infra");
    const inner = createTreeSitterAstOracle();
    await analyzeAstQuality({
      ...request(sandbox, base, target, ["src/changed.py"]),
      oracle: {
        parse: async (req) => {
          parsedPaths.push(req.path);
          return inner.parse(req);
        },
      },
    });

    expect(parsedPaths).toContain("src/changed.py");
    expect(parsedPaths).toContain("src/existing.py");
    expect(parsedPaths).not.toContain("src/unrelated.ts");
    expect(parsedPaths).not.toContain("src/unrelated.js");
  });

  it("does not emit boilerplate-clone-wave for test helpers or use test files as clone corpus", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    sandbox.write("tests/helper-a.test.ts", cloneSource(0));
    sandbox.write("tests/helper-b.test.ts", cloneSource(1));
    sandbox.write("tests/helper-c.test.ts", cloneSource(2));
    const base = sandbox.commitAll("test helpers");

    sandbox.write("tests/helper-d.test.ts", cloneSource(3));
    sandbox.write("src/prod-only.ts", cloneSource(4));
    const target = sandbox.commitAll("add test and single prod file");

    const result = await analyzeAstQuality(request(sandbox, base, target, ["tests/helper-d.test.ts", "src/prod-only.ts"]));
    expect(result.findings.filter((finding) => finding.rule_id === "cluster.boilerplate-clone-wave")).toEqual([]);
  });

  it("collapses multi-line Python concatenated string constant getters instead of flagging them as clone waves", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const makePrompt = (tag: string) =>
      `def prompt_${tag}() -> str:\n    return (\n        "Line one for ${tag} "\n        "line two for ${tag} "\n        "line three for ${tag} "\n        "line four for ${tag} "\n        "line five for ${tag} "\n        "line six for ${tag} "\n        "line seven for ${tag}"\n    )\n`;
    sandbox.write("src/prompt_a.py", makePrompt("a"));
    sandbox.write("src/prompt_b.py", makePrompt("b"));
    sandbox.write("src/prompt_c.py", makePrompt("c"));
    const base = sandbox.commitAll("string prompt getters");

    sandbox.write("src/prompt_d.py", makePrompt("d"));
    const target = sandbox.commitAll("add fourth prompt getter");

    const result = await analyzeAstQuality(request(sandbox, base, target, ["src/prompt_d.py"]));
    expect(result.findings.filter((finding) => finding.rule_id === "cluster.boilerplate-clone-wave")).toEqual([]);
  });
});
