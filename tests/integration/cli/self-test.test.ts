import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { summarizeSelfTest, selfTestExitCode, type SelfTestCheck } from "@seg/app";

const root = resolve(import.meta.dirname, "../../..");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function run(cwd: string, strict = false) {
  return spawnSync(process.execPath, [
    tsxCli, "--conditions", "development", cli, "self-test", "--format", "json",
    ...(strict ? ["--strict-self-check"] : []),
  ], { cwd, encoding: "utf8", timeout: 120_000 });
}

describe("deterministic destructive-input self-test", () => {
  it("passes schema, OID, symlink, DAG/report, 10KB and never-cut probes", () => {
    const cwd = mkdtempSync(join(tmpdir(), "seg-self-test-"));
    directories.push(cwd);
    const result = run(cwd, true);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.schema_version).toBe("seg_self_test_result_v1");
    expect(output.status).toBe("ok");
    const checks = new Map<string, { status: string; detail?: string }>(
      output.checks.map((check: { id: string; status: string }) => [check.id, check]),
    );
    for (const id of [
      "bad_schema",
      "bad_oid",
      "symlink_seg",
      "malformed_dag",
      "report_reference",
      "obligation_10kb",
      "never_cut_deletion",
      "detector_exception",
      "deterministic_cache",
    ]) {
      expect(checks.get(id)?.status, `${id}: ${checks.get(id)?.detail ?? ""}`).toBe("PASS");
    }
  }, 120_000);

  it("maps any failed probe to strict exit 1 but ordinary self-test exit 0", () => {
    const failed: SelfTestCheck[] = [{ id: "broken", status: "FAIL", detail: "injected" }];
    const result = summarizeSelfTest(failed);
    expect(result.status).toBe("failed");
    expect(selfTestExitCode(result, false)).toBe(0);
    expect(selfTestExitCode(result, true)).toBe(1);
  });
});
