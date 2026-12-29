import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { digestEntry } from "../../../fixtures/digest-report.js";

const root = resolve(import.meta.dirname, "../../../../");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const asOf = "2026-12-29T12:00:00.000Z";
const directories: string[] = [];

function tempCwd(): string {
  const directory = mkdtempSync(resolve(tmpdir(), "seg-digest-cli-"));
  directories.push(directory);
  return directory;
}

function run(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [
    tsxCli, "--conditions", "development", cli, ...args,
  ], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 60_000,
  });
}

function writeInput(cwd: string, value: unknown): string {
  const path = resolve(cwd, "digest-input.json");
  writeFileSync(path, JSON.stringify(value));
  return path;
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("seg digest build CLI", () => {
  it("builds complete JSON and a six-element read-only Markdown blueprint", () => {
    const cwd = tempCwd();
    const input = writeInput(cwd, { as_of: asOf, entries: [digestEntry(1), digestEntry(2)] });
    const json = run(["digest", "build", "--input", input, "--as-of", asOf], cwd);
    expect(json.status, json.stderr).toBe(0);
    const report = JSON.parse(json.stdout) as {
      status: string;
      groups: Array<{ status: string; distinct_pr_count: number }>;
      evidence: unknown[];
      exclusions: unknown[];
      markdown: string;
      data_completeness?: unknown;
    };
    expect(report.status).toBe("ok");
    expect(report.groups[0]).toMatchObject({ status: "convergence_candidate", distinct_pr_count: 2 });
    expect(report.evidence).toHaveLength(2);
    expect(report.exclusions).toEqual([]);

    const markdown = run([
      "digest", "build", "--input", input, "--as-of", asOf, "--format", "markdown",
    ], cwd);
    expect(markdown.status, markdown.stderr).toBe(0);
    for (const heading of [
      "Impact", "Cross-PR evidence", "Canonical target", "Ordered steps",
      "Preserve", "Formal exit assertions", "Playbook",
    ]) expect(markdown.stdout).toContain(heading);
    expect(markdown.stdout).toContain("blueprint_only/no code mutation/no ticket created");
    expect(markdown.stdout).toContain("acme/widgets#1");
    expect(markdown.stdout).toContain("acme/widgets#2");
  });

  it("supports --min-occurrences and reports below-threshold groups without a blueprint", () => {
    const cwd = tempCwd();
    const input = writeInput(cwd, [digestEntry(1), digestEntry(2)]);
    const result = run([
      "digest", "build", "--input", input, "--as-of", asOf, "--min-occurrences", "3",
    ], cwd);
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout) as { groups: Array<{ status: string; blueprint?: unknown }> };
    expect(report.groups[0]!.status).toBe("below_threshold");
    expect(report.groups[0]!.blueprint).toBeUndefined();
  });

  it("preserves empty queue unavailable/empty_queue and distinguishes queue changes without reports", () => {
    const emptyCwd = tempCwd();
    const empty = run(["digest", "build"], emptyCwd);
    expect(empty.status, empty.stderr).toBe(0);
    expect(JSON.parse(empty.stdout)).toMatchObject({ status: "unavailable", reason: "empty_queue" });

    const changesCwd = tempCwd();
    const input = writeInput(changesCwd, {
      schema_version: "seg_review_queue_v1",
      changes: [{ repository: "acme/widgets", pr_number: 1, head_oid: "a".repeat(40) }],
    });
    const changes = run(["digest", "build", "--input", input], changesCwd);
    expect(changes.status, changes.stderr).toBe(0);
    expect(JSON.parse(changes.stdout)).toMatchObject({
      status: "unavailable", reason: "missing_report_evidence",
    });
  });

  it("returns input_error with exit 0 and strict 1 for invalid time; usage errors exit 2", () => {
    const cwd = tempCwd();
    const input = writeInput(cwd, { entries: [] });
    const invalid = run(["digest", "build", "--input", input, "--since", "bad"], cwd);
    expect(invalid.status).toBe(0);
    expect(JSON.parse(invalid.stdout)).toMatchObject({
      analysis_status: "input_error", reason: "invalid_time_range",
    });
    const emptyQueueInvalidTime = run(["digest", "build", "--since", "bad"], cwd);
    expect(emptyQueueInvalidTime.status).toBe(0);
    expect(JSON.parse(emptyQueueInvalidTime.stdout)).toMatchObject({ reason: "invalid_time_range" });
    const malformedEntries = writeInput(cwd, { entries: null });
    const invalidEntries = run(["digest", "build", "--input", malformedEntries], cwd);
    expect(invalidEntries.status).toBe(0);
    expect(JSON.parse(invalidEntries.stdout)).toMatchObject({ reason: "invalid_digest_input" });
    const strict = run(["digest", "build", "--input", input, "--since", "bad", "--strict"], cwd);
    expect(strict.status).toBe(1);
    const usage = run([
      "digest", "build", "--input", input, "--min-occurrences", "0",
    ], cwd);
    expect(usage.status).toBe(2);
  });

  it("does not invoke Git or GitHub CLI even when they fail on PATH", () => {
    const cwd = tempCwd();
    const bin = resolve(cwd, "bin");
    const log = resolve(cwd, "write-calls.log");
    const input = writeInput(cwd, { entries: [digestEntry(1), digestEntry(2)] });
    mkdirSync(bin);
    for (const command of ["git", "gh"]) {
      const path = resolve(bin, command);
      writeFileSync(path, `#!/bin/sh\necho "${command} $@" >> "$GIT_WRITE_CALL_LOG"\nexit 99\n`);
      chmodSync(path, 0o755);
    }
    const result = run(["digest", "build", "--input", input, "--as-of", asOf], cwd, {
      PATH: `${bin}:${process.env.PATH}`,
      GIT_WRITE_CALL_LOG: log,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").toBe("");
  });
});
