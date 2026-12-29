import { afterAll, describe, expect, it } from "vitest";
import { analyzeL1Governance } from "@seg/app";
import type { TrustedConfig } from "@seg/app";
import { cleanupSandboxes, GitSandbox, git, projectRoot } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";
import { evidencePath, expectValidFinding } from "./report-contract.js";

afterAll(cleanupSandboxes);

describe("surface thickness", () => {
  it("warns for thick or IO-heavy surfaces but not for parsing and pure formatting", () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, {
      layers: [{ id: "surfaces", paths: ["packages/surfaces/**"], file_code_lines_warning: 8 }],
    });
    const base = sandbox.commitAll("config");
    sandbox.write("packages/surfaces/thin.ts", [
      "import { parseArgs } from 'node:util';",
      "export function run(argv: string[]): string {",
      "  const { values } = parseArgs({ args: argv });",
      "  return JSON.stringify(values);",
      "}",
    ].join("\n"));
    sandbox.write("packages/surfaces/thick.ts", [
      "import { readFileSync } from 'node:fs';",
      "export function run(path: string): string {",
      "  const first = readFileSync(path, 'utf8');",
      "  const second = first.trim();",
      "  const third = second.split('\\n');",
      "  const fourth = third.filter(Boolean);",
      "  const fifth = fourth.map((line) => line.trim());",
      "  const sixth = fifth.join('\\n');",
      "  return sixth;",
      "}",
    ].join("\n"));
    const target = sandbox.commitAll("surfaces");

    const result = analyzeL1Governance({
      cwd: sandbox.cwd, targetOid: target, config: configAt(sandbox, base),
    });
    const thickness = result.findings.filter((finding) => finding.rule_id === "arch.surface-thickness-warning");
    const paths = thickness.map(evidencePath);
    expect(paths.some((path) => path === "packages/surfaces/thick.ts")).toBe(true);
    expect(paths.some((path) => path === "packages/surfaces/thin.ts")).toBe(false);
    expect(thickness.some((finding) => finding.title.includes("direct IO"))).toBe(true);
    for (const finding of thickness) expectValidFinding(finding);
  });

  it("does not flag the current seg CLI as a thick or IO-heavy surface", () => {
    const oid = git(projectRoot, ["rev-parse", "HEAD"]);
    const config = {
      architecture: {
        schema_version: "seg_architecture_v1",
        project: { id: "acme/widgets" },
        layers: [{ id: "surfaces", paths: ["packages/surfaces/**"] }],
      },
      capabilities: { schema_version: "seg_capabilities_v1", capabilities: [] },
      budgets: { schema_version: "seg_budgets_v1" },
    } as TrustedConfig;

    const result = analyzeL1Governance({ cwd: projectRoot, targetOid: oid, config });
    const cliFindings = result.findings.filter((finding) =>
      finding.rule_id === "arch.surface-thickness-warning"
      && evidencePath(finding) === "packages/surfaces/src/cli/seg.ts");
    expect(cliFindings).toEqual([]);
  });
});
