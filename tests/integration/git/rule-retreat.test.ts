import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { verificationCachePath, writeRuleOverride } from "@seg/infra";
import { GitSandbox, cleanupSandboxes, git, projectRoot } from "./helpers.js";

const cli = resolve(projectRoot, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(projectRoot, "node_modules/tsx/dist/cli.mjs");
const RULE = "gov.policy-or-baseline-mutation";

afterEach(cleanupSandboxes);

function seg(cwd: string, args: string[]) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [
    tsxCli, "--conditions", "development", cli, ...args,
  ], { cwd, encoding: "utf8", env: { ...process.env, HOME: cwd } });
  expect(result.error).toBeUndefined();
  return { ...result, elapsedMs: performance.now() - started };
}

function check(sandbox: GitSandbox, base: string) {
  const result = seg(sandbox.cwd, [
    "check", "--format", "json", "--repository", "acme/widgets",
    "--captured-at", "2026-12-29T02:00:00Z",
    "--config-base", base, "--base-oid", base, "--target", "head",
  ]);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as {
    findings: Array<{ finding_id: string; rule_id: string; rule_lifecycle: string; folded_into_root_cause_id?: string }>;
    root_causes: Array<{ root_cause_id: string; symptom_finding_ids: string[] }>;
  };
}

function feedbackFile(sandbox: GitSandbox, overturned = 4) {
  const entries = Array.from({ length: 20 }, (_, index) => ({
    event_id: `event-${index + 1}`,
    repository: "acme/widgets",
    pr_number: index + 1,
    root_cause_id: `RC-${String(index + 1).padStart(20, "0")}`,
    rule_id: RULE,
    verdict: index < overturned ? "overturned" : "upheld",
    observed_at: `2026-12-${String(Math.min(index + 1, 28)).padStart(2, "0")}T12:00:00Z`,
  }));
  const path = sandbox.path("feedback-input.json");
  writeFileSync(path, JSON.stringify({ schema_version: "seg_rule_feedback_v1", entries }));
  return path;
}

function cleanWorktreeFingerprint(sandbox: GitSandbox) {
  const head = sandbox.head();
  const diff = git(sandbox.cwd, ["diff", "--binary", "HEAD"]);
  const status = git(sandbox.cwd, ["status", "--porcelain"]);
  return { head, diff: createHash("sha256").update(diff).digest("hex"), status };
}

describe("rule override retreat in a real git common dir", () => {
  it("removes a visible finding on the next fresh CLI process despite a warm cache and maps re-enabled lifecycle", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("src/feature.ts", "export const feature = true;\n");
    sandbox.write(".seg/receipts/current.json", `{"bound_head":"${base}"}\n`);
    sandbox.commitAll("trigger deterministic rule");

    const before = check(sandbox, base);
    const visible = before.findings.filter((finding) => finding.rule_id === RULE);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.every((finding) => finding.rule_lifecycle === "shadow")).toBe(true);
    const warm = check(sandbox, base);
    expect(warm.findings).toEqual(before.findings);
    const worktreeBefore = cleanWorktreeFingerprint(sandbox);

    const demoted = seg(sandbox.cwd, [
      "rule", "demote", "--rule", RULE, "--reason", "Q6 regression", "--format", "json",
    ]);
    expect(demoted.status, demoted.stderr).toBe(0);
    const overridePath = join(git(sandbox.cwd, ["rev-parse", "--git-common-dir"]), "seg", "rule-overrides.json");
    const absoluteOverridePath = resolve(sandbox.cwd, overridePath);
    expect(existsSync(absoluteOverridePath)).toBe(true);

    const started = performance.now();
    const after = check(sandbox, base);
    expect(performance.now() - started).toBeLessThan(60_000);
    expect(after.findings.some((finding) => finding.rule_id === RULE)).toBe(false);
    const findingIds = new Set(after.findings.map((finding) => finding.finding_id));
    for (const root of after.root_causes) {
      expect(root.symptom_finding_ids.every((id) => findingIds.has(id))).toBe(true);
      expect(after.findings.some((finding) => finding.folded_into_root_cause_id === root.root_cause_id)).toBe(true);
    }
    expect(cleanWorktreeFingerprint(sandbox)).toEqual(worktreeBefore);

    rmSync(verificationCachePath(sandbox.cwd), { force: true });
    writeRuleOverride(sandbox.cwd, RULE, {
      enabled: true, lifecycle: "advisory_review", reason: "restored for integration test",
    });
    const restored = check(sandbox, base);
    expect(restored.findings.filter((finding) => finding.rule_id === RULE)
      .every((finding) => finding.rule_lifecycle === "advisory_review")).toBe(true);
    expect(existsSync(verificationCachePath(sandbox.cwd))).toBe(true);
    expect(cleanWorktreeFingerprint(sandbox)).toEqual(worktreeBefore);

    writeFileSync(absoluteOverridePath, "{not-json");
    const unreadable = seg(sandbox.cwd, [
      "check", "--format", "json", "--repository", "acme/widgets",
      "--captured-at", "2026-12-29T02:00:00Z",
      "--config-base", base, "--base-oid", base, "--target", "head",
    ]);
    const error = JSON.parse(unreadable.stdout);
    expect(error.analysis_status).toBe("input_error");
    expect(error.error.code).toBe("rule_override_read_error");
  });

  it("dry-runs by default, applies 4/20 overturns idempotently, and reports the override path", () => {
    const sandbox = new GitSandbox();
    const input = feedbackFile(sandbox);
    const commonDir = resolve(sandbox.cwd, git(sandbox.cwd, ["rev-parse", "--git-common-dir"]));
    const overridePath = join(realpathSync(commonDir), "seg", "rule-overrides.json");

    const dry = seg(sandbox.cwd, [
      "rule", "feedback", "--input", input, "--as-of", "2026-12-29T00:00:00Z", "--format", "json",
    ]);
    expect(dry.status, dry.stderr).toBe(0);
    const dryReport = JSON.parse(dry.stdout);
    expect(dryReport.applied).toBe(false);
    expect(dryReport.rules[0]).toMatchObject({
      rule_id: RULE, dedup_total: 20, overturned: 4, rate: 0.2, threshold: 0.15,
      would_demote: true, changed: false,
    });
    expect(existsSync(overridePath)).toBe(false);

    const applied = seg(sandbox.cwd, [
      "rule", "feedback", "--input", input, "--apply", "--as-of", "2026-12-29T00:00:00Z", "--format", "json",
    ]);
    expect(applied.status, applied.stderr).toBe(0);
    const first = JSON.parse(applied.stdout);
    expect(first.applied).toBe(true);
    expect(first.rules[0]).toMatchObject({ would_demote: true, changed: true, lifecycle: "shadow" });
    expect(first.override_path).toBe(overridePath);
    const firstContent = readFileSync(overridePath, "utf8");
    const firstMtime = statSync(overridePath).mtimeMs;

    const repeated = seg(sandbox.cwd, [
      "rule", "feedback", "--input", input, "--apply", "--as-of", "2026-12-29T00:00:00Z", "--format", "json",
    ]);
    expect(repeated.status, repeated.stderr).toBe(0);
    const second = JSON.parse(repeated.stdout);
    expect(second.rules[0]).toMatchObject({ would_demote: true, changed: false });
    expect(readFileSync(overridePath, "utf8")).toBe(firstContent);
    expect(statSync(overridePath).mtimeMs).toBe(firstMtime);
  });

  it("validates feedback root references against an optional frozen report", () => {
    const sandbox = new GitSandbox();
    const input = feedbackFile(sandbox, 0);
    const reportPath = sandbox.path("frozen-report.json");
    writeFileSync(reportPath, JSON.stringify({ root_causes: [{ root_cause_id: "RC-known" }] }));
    const result = seg(sandbox.cwd, [
      "rule", "feedback", "--input", input, "--report", reportPath,
      "--as-of", "2026-12-29T00:00:00Z", "--format", "json",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout + result.stderr).toContain("dangling_root_cause");
    const strict = seg(sandbox.cwd, [
      "rule", "feedback", "--input", input, "--report", reportPath,
      "--as-of", "2026-12-29T00:00:00Z", "--format", "json", "--strict-self-check",
    ]);
    expect(strict.status).toBe(1);
    expect(strict.stdout + strict.stderr).toContain("dangling_root_cause");
  });
});
