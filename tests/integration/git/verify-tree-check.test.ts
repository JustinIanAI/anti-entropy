import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectSnapshot, verifySnapshot } from "@seg/app";
import { verificationCachePath } from "@seg/infra";
import { GitSandbox, cleanupSandboxes, git, projectRoot } from "./helpers.js";
import { expectValidEvaluationReport } from "./report-contract.js";

const cli = resolve(projectRoot, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(projectRoot, "node_modules/tsx/dist/cli.mjs");

afterEach(cleanupSandboxes);

function runCheck(cwd: string, base: string, strict = false) {
  const result = spawnSync(process.execPath, [
    tsxCli,
    "--conditions",
    "development",
    cli,
    "check",
    "--format",
    "json",
    "--repository",
    "acme/widgets",
    "--captured-at",
    "2026-12-29T02:00:00Z",
    "--config-base",
    base,
    "--base-oid",
    base,
    "--target",
    "head",
    ...(strict ? ["--strict-self-check"] : []),
  ], { cwd, encoding: "utf8" });
  expect(result.error).toBeUndefined();
  return result;
}

function writeArchitecture(sandbox: GitSandbox): void {
  sandbox.write(".seg/architecture.yaml", `schema_version: seg_architecture_v1
project:
  id: acme/widgets
  coverage_entrypoints: ["src/**/*.ts"]
layers:
  - id: app
    paths: ["src/**"]
    may_depend_on: []
formal_invariants: {}
`);
}

describe("seg check VerifyTree report and rebuildable cache", () => {
  it("emits a schema-valid evaluation report, reuses deterministic cache and keeps git status clean", async () => {
    const sandbox = new GitSandbox();
    writeArchitecture(sandbox);
    const base = sandbox.commitAll("architecture");
    sandbox.write("src/feature.ts", "export const feature = true;\n");
    const target = sandbox.commitAll("feature");

    const cold = runCheck(sandbox.cwd, base);
    expect(cold.status, cold.stderr).toBe(0);
    const coldReport = expectValidEvaluationReport(JSON.parse(cold.stdout));
    expect(coldReport.snapshot.target_content_oid).toBe(target);
    expect(coldReport.verify_tree_summary.total_nodes).toBeGreaterThanOrEqual(3);
    expect(coldReport.verify_tree_summary.verified_fact_nodes).toBeGreaterThanOrEqual(3);
    expect(coldReport.data_completeness.entrypoint_coverage_ratio).toBe(1);
    expect(coldReport.root_causes).toEqual([]);

    const commonDir = resolve(sandbox.cwd, git(sandbox.cwd, ["rev-parse", "--git-common-dir"]));
    const cacheFile = verificationCachePath(sandbox.cwd);
    expect(cacheFile.startsWith(join(commonDir, "seg"))).toBe(true);
    expect(() => JSON.parse(readFileSync(cacheFile, "utf8"))).not.toThrow();
    expect(git(sandbox.cwd, ["status", "--porcelain"])).toBe("");

    const warm = runCheck(sandbox.cwd, base);
    expect(warm.status, warm.stderr).toBe(0);
    expect(warm.stdout).toBe(cold.stdout);

    const loaded = inspectSnapshot({
      cwd: sandbox.cwd,
      repository: "acme/widgets",
      configBaseOid: base,
      baseOid: base,
      targetOid: target,
      capturedAt: "2026-12-29T02:00:00Z",
    });
    if (!loaded.ok) throw new Error(`expected valid snapshot: ${JSON.stringify(loaded.problems)}`);
    const request = {
      cwd: sandbox.cwd,
      snapshot: loaded.snapshot,
      config: loaded.config,
      targetOid: target,
      externalInputDigest: "telemetry-cache-case",
    };
    const measured = await verifySnapshot({
      ...request,
      telemetry: { formal_solver_ms: 1, verify_tree_total_ms: 2 },
    });
    expect(measured.telemetry).toEqual({ formal_solver_ms: 1, verify_tree_total_ms: 2 });
    const withoutTelemetry = await verifySnapshot(request);
    expect(withoutTelemetry.telemetry).toBeUndefined();

    writeFileSync(cacheFile, "{not-json");
    const rebuilt = runCheck(sandbox.cwd, base);
    expect(rebuilt.status, rebuilt.stderr).toBe(0);
    expectValidEvaluationReport(JSON.parse(rebuilt.stdout));
    expect(() => JSON.parse(readFileSync(cacheFile, "utf8"))).not.toThrow();
    expect(git(sandbox.cwd, ["status", "--porcelain"])).toBe("");
  });

  it("does not follow a symlinked cache file and records the cache as unmeasured", () => {
    const sandbox = new GitSandbox();
    writeArchitecture(sandbox);
    const base = sandbox.commitAll("architecture");
    const cacheFile = verificationCachePath(sandbox.cwd);
    mkdirSync(dirname(cacheFile), { recursive: true });
    const outside = join(sandbox.outside, "cache.json");
    writeFileSync(outside, JSON.stringify({ poisoned: true }));
    symlinkSync(outside, cacheFile);

    const result = runCheck(sandbox.cwd, base);
    expect(result.status, result.stderr).toBe(0);
    const report = expectValidEvaluationReport(JSON.parse(result.stdout));
    expect(report.data_completeness.not_measured.join("\n")).toContain("cache");
    expect(readFileSync(outside, "utf8")).toContain("poisoned");
  });

  it("does not invoke detectors when an immutable snapshot OID is missing", async () => {
    const sandbox = new GitSandbox();
    writeArchitecture(sandbox);
    const base = sandbox.commitAll("architecture");
    const loaded = inspectSnapshot({
      cwd: sandbox.cwd,
      repository: "acme/widgets",
      configBaseOid: base,
      baseOid: base,
      targetOid: base,
      capturedAt: "2026-12-29T02:00:00Z",
    });
    if (!loaded.ok) throw new Error(`expected valid snapshot: ${JSON.stringify(loaded.problems)}`);
    let detectorCalls = 0;

    const report = await verifySnapshot({
      cwd: sandbox.cwd,
      snapshot: { ...loaded.snapshot, target_content_oid: null },
      config: loaded.config,
      targetOid: base,
      useCache: false,
      detectors: {
        diff: () => { detectorCalls += 1; throw new Error("must not run"); },
        architecture: () => { detectorCalls += 1; throw new Error("must not run"); },
      },
    });

    expect(detectorCalls).toBe(0);
    expect(report.analysis_status).toBe("input_error");
    expect(report.missing).toContain("target_content_oid");
    expectValidEvaluationReport(report);
  });

  it("isolates a real architecture detector throw while preserving diff findings and report validity", async () => {
    const sandbox = new GitSandbox();
    writeArchitecture(sandbox);
    const base = sandbox.commitAll("architecture");
    sandbox.write(".seg/receipts/current.json", `{"bound_head":"${base}"}\n`);
    const target = sandbox.commitAll("policy mutation");
    const loaded = inspectSnapshot({
      cwd: sandbox.cwd,
      repository: "acme/widgets",
      configBaseOid: base,
      baseOid: base,
      targetOid: target,
      capturedAt: "2026-12-29T02:00:00Z",
    });
    if (!loaded.ok) throw new Error(`expected valid snapshot: ${JSON.stringify(loaded.problems)}`);

    const report = await verifySnapshot({
      cwd: sandbox.cwd,
      snapshot: loaded.snapshot,
      config: loaded.config,
      targetOid: target,
      useCache: false,
      detectors: {
        architecture: () => { throw new Error("architecture unavailable"); },
      },
    });

    expectValidEvaluationReport(report);
    expect(report.analysis_status).toBe("input_error");
    expect(report.detector_errors).toEqual([
      { detector_id: "architecture_global", message: "architecture unavailable" },
    ]);
    expect(report.findings.map((finding) => finding.rule_id)).toContain("gov.policy-or-baseline-mutation");
    expect(report.verify_tree_summary.ambiguous_slice_nodes).toBeGreaterThanOrEqual(1);
    expect(report.data_completeness.not_measured).toContain("detector_error:architecture_global");
  });
});
