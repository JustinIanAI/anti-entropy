import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assembleEvaluationReport } from "@seg/app";
import type { EvaluationReport } from "@seg/core";

const root = resolve(import.meta.dirname, "../../..");
const sourceCli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const distCli = resolve(root, "packages/surfaces/dist/cli/seg.js");
const useDist = process.env.SEG_CLI_DIST === "1";
const cli = useDist ? distCli : sourceCli;
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function externalCwd(): string {
  const directory = mkdtempSync(join(tmpdir(), "seg-m0-cli-"));
  directories.push(directory);
  return directory;
}

function runCli(args: string[], cwd: string, input?: string) {
  const command = useDist ? process.execPath : process.execPath;
  const prefix = useDist ? [cli] : [tsxCli, "--conditions", "development", cli];
  return spawnSync(command, [...prefix, ...args], { cwd, input, encoding: "utf8" });
}

function report(): EvaluationReport {
  const snapshot: EvaluationReport["snapshot"] = {
    snapshot_id: "snapshot-m0-cli",
    repository: "acme/widgets",
    config_base_oid: "a".repeat(40),
    diff_base_oid: "b".repeat(40),
    target_kind: "commit",
    target_content_oid: "c".repeat(40),
    pr_goal_anchor: "harden state reads",
    captured_at: "2026-12-29T00:00:00Z",
  };
  const records = ["input_guard", "diff_governance", "architecture_global"].map((node_id) => ({
    node_id,
    level: "L0" as const,
    state: "VERIFIED_FACT" as const,
    outcome: "fact" as const,
    findings: [],
    not_measured: [],
  }));
  return assembleEvaluationReport({ snapshot, records, completeness: { lang_level_a: "full", open_pr_queue: "full" } });
}

function writeJson(cwd: string, name: string, value: unknown): string {
  const path = join(cwd, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

describe("M0 local CLI commands", () => {
  it("runs intent-only preflight without a Git diff from an external cwd", () => {
    const cwd = externalCwd();
    const result = runCli(["preflight", "--intent", "reuse safe IO", "--format", "json"], cwd);
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output).toMatchObject({
      schema_version: "seg_preflight_result_v1",
      analysis_status: "ready",
      mode: "intent_only",
    });
    expect(output.guidance).toBeTruthy();
    expect(output.data_completeness.open_pr_queue).toBe("unavailable");
    expect(output.root_causes).toEqual([]);
  });

  it("reviews a local report from file and stdin without GitHub access", () => {
    const cwd = externalCwd();
    const input = writeJson(cwd, "pr-56.json", { pr_number: 56, report: report() });
    const fromFile = runCli([
      "review-lens", "--pr", "56", "--input", input, "--goal", "local only", "--format", "json",
    ], cwd);
    expect(fromFile.status, fromFile.stderr).toBe(0);
    const output = JSON.parse(fromFile.stdout);
    expect(output).toMatchObject({ schema_version: "seg_review_lens_v1", pr_number: 56 });
    expect(output).toHaveProperty("root_causes");
    expect(output).toHaveProperty("omitted_root_cause_ids");

    const fromStdin = runCli(["review-lens", "--pr", "56", "--input", "-", "--format", "markdown-comment"], cwd, JSON.stringify(report()));
    expect(fromStdin.status, fromStdin.stderr).toBe(0);
    expect(fromStdin.stdout).toContain("不阻塞");
  });

  it("returns structured input errors for malformed local review data and strict exit 1", () => {
    const cwd = externalCwd();
    const input = writeJson(cwd, "bad.json", { schema_version: "seg_evaluation_report_v1" });
    const business = runCli(["review-lens", "--pr", "56", "--input", input], cwd);
    expect(business.status, business.stderr).toBe(0);
    expect(JSON.parse(business.stdout).analysis_status).toBe("input_error");

    const strict = runCli(["review-lens", "--pr", "56", "--input", input, "--strict-self-check"], cwd);
    expect(strict.status, strict.stderr).toBe(1);
    expect(JSON.parse(strict.stdout).analysis_status).toBe("input_error");
  });

  it("keeps rule feedback and promotion input failures nonblocking unless strict self-check is set", () => {
    const cwd = externalCwd();
    const missing = join(cwd, "missing-feedback.json");
    const feedbackArgs = ["rule", "feedback", "--input", missing, "--format", "json"];
    const feedback = runCli(feedbackArgs, cwd);
    expect(feedback.status, feedback.stderr).toBe(0);
    expect(JSON.parse(feedback.stdout)).toMatchObject({ analysis_status: "input_error" });
    const strictFeedback = runCli([...feedbackArgs, "--strict-self-check"], cwd);
    expect(strictFeedback.status, strictFeedback.stderr).toBe(1);

    const evidence = writeJson(cwd, "invalid-evidence.json", { schema_version: "unsupported" });
    const promoteArgs = [
      "rule", "promote", "--rule", "prose.dead-code-or-spec-reference",
      "--evidence", evidence, "--format", "json",
    ];
    const promote = runCli(promoteArgs, cwd);
    expect(promote.status, promote.stderr).toBe(0);
    expect(JSON.parse(promote.stdout)).toMatchObject({ analysis_status: "input_error" });
    const strictPromote = runCli([...promoteArgs, "--strict-self-check"], cwd);
    expect(strictPromote.status, strictPromote.stderr).toBe(1);
  });

  it("returns usage exit 2 for missing rule feedback and promotion arguments", () => {
    const cwd = externalCwd();
    expect(runCli(["rule", "feedback", "--format", "json"], cwd).status).toBe(2);
    expect(runCli(["rule", "promote", "--evidence", "evidence.json"], cwd).status).toBe(2);
    expect(runCli(["rule", "promote", "--rule", "a.rule"], cwd).status).toBe(2);
    expect(runCli(["rule", "feedback", "--input", "events.json", "--format", "yaml"], cwd).status).toBe(2);
  });

  it("distinguishes unavailable remote queue from an explicit empty local queue", () => {
    const cwd = externalCwd();
    const unavailable = runCli(["queue", "inspect", "--as-of", "2026-12-29T00:00:00Z"], cwd);
    expect(unavailable.status, unavailable.stderr).toBe(0);
    expect(JSON.parse(unavailable.stdout)).toMatchObject({
      schema_version: "seg_queue_view_v1",
      coverage: "unavailable",
      changes: [],
      edges: [],
    });

    const local = writeJson(cwd, "queue.json", {
      base_oid: "b".repeat(40),
      as_of: "2026-12-29T00:00:00Z",
      changes: [
        { id: "a", source_kind: "local_worktree", target_content_oid: "t1", role: "point_fix", health: "unknown" },
        { id: "b", source_kind: "local_worktree", target_content_oid: "t2", role: "point_fix", health: "unknown" },
        { id: "c", source_kind: "local_worktree", target_content_oid: "t3", role: "independent", health: "unknown" },
      ],
      edges: [
        { from: "a", to: "b", kind: "depends_on", refs: ["local:a-b"] },
        { from: "b", to: "c", kind: "co_touch", refs: ["local:b-c"] },
      ],
    });
    const inspected = runCli(["queue", "inspect", "--input", local], cwd);
    expect(inspected.status, inspected.stderr).toBe(0);
    const queue = JSON.parse(inspected.stdout);
    expect(queue.coverage).toBe("full");
    expect(queue.edges.map((edge: { from: string; to: string }) => [edge.from, edge.to])).toEqual([
      ["a", "b"], ["b", "c"],
    ]);
    expect(queue.missing).toEqual([]);
  });

  it("builds an explicit unavailable digest placeholder for an empty queue", () => {
    const cwd = externalCwd();
    const result = runCli(["digest", "build", "--format", "json"], cwd);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema_version: "seg_digest_build_v1",
      status: "unavailable",
      reason: "empty_queue",
    });
    const markdown = runCli(["digest", "build", "--format", "markdown"], cwd);
    expect(markdown.status).toBe(0);
    expect(markdown.stdout).toContain("unavailable");
  });

  it("keeps true usage errors at exit 2 and preserves rule demotion", () => {
    const cwd = externalCwd();
    const init = spawnSync("git", ["init", "-q"], { cwd, encoding: "utf8" });
    expect(init.status, init.stderr).toBe(0);
    expect(runCli(["unknown-command"], cwd).status).toBe(2);
    expect(runCli(["review-lens", "--input", "report.json"], cwd).status).toBe(2);
    const demote = runCli([
      "rule", "demote", "--rule", "cluster.boilerplate-clone-wave", "--reason", "keep", "--format", "json",
    ], cwd);
    expect(demote.status, demote.stderr).toBe(0);
    expect(JSON.parse(demote.stdout).enabled).toBe(false);
    expect(readFileSync(resolve(cwd, ".git", "seg", "rule-overrides.json"), "utf8")).toBeTruthy();
  });
});
