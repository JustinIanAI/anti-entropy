import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupSandboxes, GitSandbox } from "../helpers.js";
import { writeSegConfig } from "../l1-fixtures.js";

const root = resolve(import.meta.dirname, "../../../..");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");

afterAll(cleanupSandboxes);

describe("CLI Level-B switch", () => {
  it("enables immutable full-tree analysis with --level-b", () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, {
      capabilities: [{
        id: "old-pipeline",
        status: "retired",
        canonical_paths: ["src/old.ts"],
        exported_symbols: ["old"],
      }],
    });
    const base = sandbox.commitAll("config");
    sandbox.write("src/old.ts", "export const replacement = 1;\n");
    sandbox.write("src/caller.ts", "import { old } from './old';\nold();\n");
    const target = sandbox.commitAll("residual");

    const result = spawnSync(process.execPath, [
      tsxCli, "--conditions", "development", cli, "check",
      "--base-oid", base,
      "--config-base", base,
      "--target-oid", target,
      "--repository", "acme/widgets",
      "--captured-at", "2026-12-29T05:00:00Z",
      "--level-b",
    ], { cwd: sandbox.cwd, encoding: "utf8" });

    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout) as {
      data_completeness: { lang_level_b: string };
      findings: Array<{ rule_id: string }>;
    };
    expect(report.data_completeness.lang_level_b).toBe("full");
    expect(report.findings.some((finding) => finding.rule_id === "retire.symbol-residual-reference")).toBe(true);
  });
});
