import { afterAll, describe, expect, it } from "vitest";
import { inspectSnapshot, verifySnapshot } from "@seg/app";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { writeSegConfig } from "./l1-fixtures.js";
import { expectValidEvaluationReport } from "./report-contract.js";

afterAll(cleanupSandboxes);

describe("verifySnapshot L1 integration", () => {
  it("carries L1 findings and unresolved prose references into the evaluation report", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    sandbox.write("docs/guide.md", "[dead](missing.md)\n");
    sandbox.write("docs/unparsed.md", "[bad](./guide.md#%E0%A4%A)\n");
    const target = sandbox.commitAll("docs");
    const loaded = inspectSnapshot({
      cwd: sandbox.cwd,
      repository: "acme/widgets",
      configBaseOid: base,
      baseOid: base,
      targetOid: target,
      capturedAt: "2026-12-29T03:00:00Z",
    });
    if (!loaded.ok) throw new Error(`expected valid snapshot: ${JSON.stringify(loaded.problems)}`);

    const report = await verifySnapshot({
      cwd: sandbox.cwd,
      snapshot: loaded.snapshot,
      config: loaded.config,
      targetOid: target,
      useCache: false,
      capturedAt: "2026-12-29T03:00:00Z",
    });

    expect(report.findings.some((finding) => finding.rule_id === "prose.dead-code-or-spec-reference")).toBe(true);
    expect(report.data_completeness.not_measured).toContain("prose_reference_not_measured:docs/unparsed.md:1");
    expect(report.verify_tree_summary.total_nodes).toBeGreaterThanOrEqual(4);
    expectValidEvaluationReport(report);
  });
});
