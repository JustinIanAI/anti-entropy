import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function externalCwd(): string {
  const directory = mkdtempSync(join(tmpdir(), "seg-playbook-cli-"));
  directories.push(directory);
  return directory;
}

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [tsxCli, "--conditions", "development", cli, ...args], {
    cwd,
    encoding: "utf8",
  });
}

describe("read-only playbook CLI", () => {
  it("lists and filters the catalog and shows one complete definition without a repository", () => {
    const cwd = externalCwd();
    const listed = runCli(["playbook", "list", "--format", "json"], cwd);
    expect(listed.status, listed.stderr).toBe(0);
    const entries = JSON.parse(listed.stdout);
    expect(Array.isArray(entries)).toBe(true);
    expect(entries.length).toBeGreaterThan(10);

    const filtered = runCli([
      "playbook", "list", "--rule", "budget.pr-scope-circuit-breaker", "--format", "json",
    ], cwd);
    expect(filtered.status, filtered.stderr).toBe(0);
    const matches = JSON.parse(filtered.stdout);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ playbook_id: "seg-pro.scope-goal-alignment" });

    const shown = runCli([
      "playbook", "show", "--playbook", "seg-pro.scope-goal-alignment", "--format", "json",
    ], cwd);
    expect(shown.status, shown.stderr).toBe(0);
    expect(JSON.parse(shown.stdout)).toMatchObject({
      playbook_id: "seg-pro.scope-goal-alignment",
      phenomenon_signature: "pr-scope-goal-drift",
      execution_mode: "blueprint_only_no_code_mutation",
    });
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("distinguishes unknown input from usage errors and honors strict exit status", () => {
    const cwd = externalCwd();
    const unknownPlaybook = runCli(["playbook", "show", "--playbook", "missing"], cwd);
    expect(unknownPlaybook.status).toBe(0);
    expect(JSON.parse(unknownPlaybook.stdout)).toMatchObject({
      schema_version: "seg_cli_error_v1",
      analysis_status: "input_error",
    });
    const strict = runCli([
      "playbook", "show", "--playbook", "missing", "--strict-self-check",
    ], cwd);
    expect(strict.status).toBe(1);

    const unknownRule = runCli(["playbook", "list", "--rule", "unknown.rule"], cwd);
    expect(unknownRule.status).toBe(0);
    expect(JSON.parse(unknownRule.stdout).analysis_status).toBe("input_error");
    const badFormat = runCli(["playbook", "list", "--format", "yaml"], cwd);
    expect(badFormat.status).toBe(0);
    expect(JSON.parse(badFormat.stdout).error.code).toBe("unsupported_format");

    expect(runCli(["playbook", "show"], cwd).status).toBe(2);
    expect(runCli(["playbook", "unknown"], cwd).status).toBe(2);
    expect(readdirSync(cwd)).toEqual([]);
  });
});
