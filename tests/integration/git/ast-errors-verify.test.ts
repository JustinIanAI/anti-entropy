import { afterAll, describe, expect, it } from "vitest";
import {
  analyzeAstQuality,
  inspectSnapshot,
  verifySnapshot,
  type AnalyzeAstQualityRequest,
} from "@seg/app";
import type { AstOraclePort } from "@seg/core";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";
import { evidencePath, expectValidEvaluationReport } from "./report-contract.js";

afterAll(cleanupSandboxes);

function request(sandbox: GitSandbox, base: string, target: string): AnalyzeAstQualityRequest {
  return {
    cwd: sandbox.cwd,
    targetOid: target,
    diffBaseOid: base,
    config: configAt(sandbox, base),
  };
}

describe("AST failure isolation and report integration", () => {
  it("isolates syntax errors and unsupported TSX while still analyzing good files", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    sandbox.write("src/broken.ts", "function broken( {\n");
    sandbox.write("src/Component.tsx", "export const Component = () => <div>unsupported</div>;\n");
    sandbox.write("tests/good-empty.test.ts", "it('empty', () => {});\n");
    const target = sandbox.commitAll("mixed parse results");

    const result = await analyzeAstQuality(request(sandbox, base, target));
    expect(result.findings.some((finding) => evidencePath(finding) === "tests/good-empty.test.ts"
      && finding.rule_id === "verify.stateless-mock-or-empty-test")).toBe(true);
    expect(result.not_measured.some((value) => value.includes("src/broken.ts")
      && value.includes("syntax_error"))).toBe(true);
    expect(result.not_measured.some((value) => value.includes("src/Component.tsx")
      && value.includes("unsupported_language"))).toBe(true);
    expect(result.detector_errors).toHaveLength(2);
    expect(result.detector_errors.map((error) => error.detector_id).sort()).toEqual([
      "ast_parse",
      "ast_unsupported",
    ]);
  });

  it("turns WASM initialization or oracle failures into detector errors and not_measured", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    sandbox.write("src/ok.ts", "export function ok() { return true; }\n");
    const target = sandbox.commitAll("ok");
    const oracle: AstOraclePort = {
      parse: async () => {
        throw Object.assign(new Error("wasm initialization failed"), { code: "wasm_init" });
      },
    };

    const result = await analyzeAstQuality({ ...request(sandbox, base, target), oracle });
    expect(result.detector_errors).toHaveLength(1);
    expect(result.detector_errors[0]?.detector_id).toBe("ast_oracle");
    expect(result.not_measured).toContain("ast_not_measured:src/ok.ts:wasm_init");
  });

  it("adds ast_level_a as a required node and carries AST completeness into verifySnapshot", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    sandbox.write("tests/empty.test.ts", "it('empty', () => {});\n");
    const target = sandbox.commitAll("empty test");
    const loaded = inspectSnapshot({
      cwd: sandbox.cwd,
      repository: "acme/widgets",
      configBaseOid: base,
      baseOid: base,
      targetOid: target,
      capturedAt: "2026-12-29T04:00:00Z",
    });
    if (!loaded.ok) throw new Error(`expected snapshot: ${JSON.stringify(loaded.problems)}`);

    const report = await verifySnapshot({
      cwd: sandbox.cwd,
      snapshot: loaded.snapshot,
      config: loaded.config,
      targetOid: target,
      useCache: false,
      capturedAt: "2026-12-29T04:00:00Z",
    });

    expect(report.verify_tree_summary.total_nodes).toBe(5);
    expect(report.verify_tree_summary.verified_fact_nodes).toBeGreaterThanOrEqual(4);
    expect(report.data_completeness.lang_level_a).toBe("full");
    expect(report.data_completeness.not_measured).not.toContain("required_node_not_verified:ast_level_a");
    expect(report.findings.some((finding) => finding.rule_id === "verify.stateless-mock-or-empty-test")).toBe(true);
    expectValidEvaluationReport(report);
  });
});
