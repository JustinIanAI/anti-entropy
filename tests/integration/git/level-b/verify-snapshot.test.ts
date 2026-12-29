import { afterAll, describe, expect, it } from "vitest";
import { inspectSnapshot, verifySnapshot, type VerifySnapshotRequest } from "@seg/app";
import { cleanupSandboxes, GitSandbox } from "../helpers.js";
import { writeSegConfig } from "../l1-fixtures.js";
import { expectValidEvaluationReport } from "../report-contract.js";

afterAll(cleanupSandboxes);

async function setup(targetFiles: Record<string, string>) {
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
  for (const [path, content] of Object.entries(targetFiles)) sandbox.write(path, content);
  const target = sandbox.commitAll("target");
  const loaded = inspectSnapshot({
    cwd: sandbox.cwd,
    repository: "acme/widgets",
    configBaseOid: base,
    baseOid: base,
    targetOid: target,
    capturedAt: "2026-12-29T04:00:00Z",
  });
  if (!loaded.ok) throw new Error(`expected snapshot: ${JSON.stringify(loaded.problems)}`);
  const request = {
    cwd: sandbox.cwd,
    snapshot: loaded.snapshot,
    config: loaded.config,
    targetOid: target,
    capturedAt: "2026-12-29T04:00:00Z",
  } satisfies Omit<VerifySnapshotRequest, "useCache" | "levelB">;
  return { sandbox, request };
}

const residualFiles = {
  "src/old.ts": "export const replacement = 1;\n",
  "src/caller.ts": "import { old } from './old';\nold();\n",
};

describe("verifySnapshot Level-B", () => {
  it("keeps Level-B off by default and isolates off reports from enabled cache entries", async () => {
    const { request } = await setup(residualFiles);
    const enabled = await verifySnapshot({ ...request, levelB: true, useCache: true });
    expect(enabled.data_completeness.lang_level_b).toBe("full");
    expect(enabled.findings.some((finding) => finding.rule_id === "retire.symbol-residual-reference")).toBe(true);
    const enabledFromCache = await verifySnapshot({ ...request, levelB: true, useCache: true });
    expect(enabledFromCache.data_completeness.lang_level_b).toBe("full");
    expect(enabledFromCache.findings.some((finding) => finding.rule_id === "retire.symbol-residual-reference")).toBe(true);

    const disabled = await verifySnapshot({ ...request, levelB: false, useCache: true });
    expect(disabled.data_completeness.lang_level_b).toBe("off");
    expect(disabled.findings.some((finding) => finding.rule_id === "retire.symbol-residual-reference")).toBe(false);
    expect(disabled.data_completeness.not_measured).toContain("retire.symbol-residual-reference:level_b_off");
    expectValidEvaluationReport(disabled);
  });

  it("reports partial and insufficient while retaining confirmed findings", async () => {
    const { request } = await setup({
      ...residualFiles,
      "src/broken.ts": "const value = old(\n",
    });
    const report = await verifySnapshot({ ...request, levelB: true, useCache: false });
    expect(report.data_completeness.lang_level_b).toBe("partial");
    expect(report.data_completeness.not_measured).toContain("retire.symbol-residual-reference:unresolved_files");
    expect(report.findings.some((finding) => finding.rule_id === "retire.symbol-residual-reference")).toBe(true);
    expect(report.verify_tree_summary.ambiguous_slice_nodes).toBeGreaterThan(0);
    expectValidEvaluationReport(report);
  });
});
