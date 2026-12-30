import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitSandbox, cleanupSandboxes, projectRoot } from "./helpers.js";
import { expectValidEvaluationReport, expectValidInputError } from "./report-contract.js";

const cli = resolve(projectRoot, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(projectRoot, "node_modules/tsx/dist/cli.mjs");

afterEach(cleanupSandboxes);

function runCli(command: "check" | "preflight", cwd: string, args: string[] = [], strict = false) {
  const result = spawnSync(process.execPath, [
    tsxCli,
    "--conditions",
    "development",
    cli,
    command,
    "--format",
    "json",
    "--repository",
    "acme/widgets",
    "--captured-at",
    "2026-12-29T02:00:00Z",
    ...args,
    ...(strict ? ["--strict-self-check"] : []),
  ], { cwd, encoding: "utf8" });
  expect(result.error).toBeUndefined();
  return result;
}

function baseArgs(oid: string): string[] {
  return ["--config-base", oid, "--base-oid", oid, "--target", "head"];
}

describe("check/preflight snapshot CLI", () => {
  it("uses HEAD as the default trusted config baseline while preserving strict input errors", () => {
    const sandbox = new GitSandbox();
    const result = runCli("check", sandbox.cwd, ["--target", "head"]);
    expect(result.status, result.stderr).toBe(0);
    const report = expectValidEvaluationReport(JSON.parse(result.stdout));
    expect(report.snapshot.config_base_oid).toBe(sandbox.head());

    sandbox.write(".seg/architecture.yaml", "schema_version: [broken\n");
    sandbox.commitAll("broken trusted config");
    const strict = runCli("check", sandbox.cwd, ["--target", "head"], true);
    expect(strict.status, strict.stderr).toBe(1);
    expectValidInputError(JSON.parse(strict.stdout));
  });

  it.each([
    ["deleted", ".seg/architecture.yaml"],
    ["unknown", "unknown_schema_version"],
    ["symlink", "symlink_escape"],
  ])("does not crash CLI for %s config and emits structured input_error", (scenario, expected) => {
    const sandbox = new GitSandbox();
    if (scenario === "deleted") sandbox.removeSeg();
    if (scenario === "unknown") {
      sandbox.write(".seg/architecture.yaml", sandbox.readArchitectureWithUnknownVersion());
    }
    if (scenario === "symlink") sandbox.replaceConfigWithSymlink();
    const oid = sandbox.commitAll(scenario);

    const result = runCli("check", sandbox.cwd, baseArgs(oid));
    expect(result.status, result.stderr).toBe(0);
    const report = expectValidInputError(JSON.parse(result.stdout));
    expect(JSON.stringify(report)).toContain(expected);
  });

  it("rejects check-only snapshot anchors for preflight instead of bypassing queue analysis", () => {
    const sandbox = new GitSandbox();
    const preflight = runCli("preflight", sandbox.cwd, [
      ...baseArgs(sandbox.head()), "--queue", "definitely-missing-queue.json",
    ]);
    expect(preflight.status, preflight.stderr).toBe(2);
    expect(preflight.stdout).toBe("");
    expect(preflight.stderr).toContain("use check");
    expect(preflight.stderr).not.toContain("snapshot_ready");

    const check = runCli("check", sandbox.cwd, baseArgs(sandbox.head()));
    expect(check.status, check.stderr).toBe(0);
    const report = expectValidEvaluationReport(JSON.parse(check.stdout));
    expect(report.snapshot.target_content_oid).toBe(sandbox.head());
  });

  it("adds conservative diff buckets and schema-valid findings to successful check output", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("src/feature.ts", "export const feature = true;\n");
    sandbox.write(".seg/receipts/current.json", `{"bound_head":"${base}"}\n`);
    sandbox.commitAll("feature and receipt");

    const result = runCli("check", sandbox.cwd, baseArgs(base));
    expect(result.status, result.stderr).toBe(0);
    const output = expectValidEvaluationReport(JSON.parse(result.stdout));
    expect(output.analysis_status).not.toBe("snapshot_ready");
    expect(output.diff_buckets.production_code.files).toBe(1);
    expect(output.diff_buckets.production_code.additions).toBe(1);
    expect(output.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule_id: "gov.policy-or-baseline-mutation" }),
      expect.objectContaining({ rule_id: "pollute.runtime-or-secret-tracked" }),
    ]));
  });

  it("reports remote HEAD drift as input_error instead of an uncaught exception", () => {
    const sandbox = new GitSandbox();
    const previous = sandbox.head();
    sandbox.write("next.txt", "next\n");
    sandbox.commitAll("next");
    const result = runCli("check", sandbox.cwd, [...baseArgs(sandbox.head()), "--expected-head", previous]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.stringify(expectValidInputError(JSON.parse(result.stdout)))).toContain("head_binding_mismatch");
  });
});
