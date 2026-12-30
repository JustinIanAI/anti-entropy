import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectReviewComment, readTrustedConfig } from "@seg/app";
import { writeRuleOverride } from "@seg/infra";
import { cleanupSandboxes, git, GitSandbox, projectRoot, snapshotSegState } from "../git/helpers.js";

const cli = resolve(projectRoot, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(projectRoot, "node_modules/tsx/dist/cli.mjs");
const ruleId = "budget.pr-scope-circuit-breaker";

afterEach(cleanupSandboxes);

function run(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [
    tsxCli, "--conditions", "development", cli, ...args,
  ], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GITHUB_TOKEN: undefined, GH_TOKEN: undefined },
    maxBuffer: 8 * 1024 * 1024,
  });
  expect(result.error).toBeUndefined();
  return result;
}

function architecture() {
  return `schema_version: seg_architecture_v1
project:
  id: acme/widgets
  coverage_entrypoints: ["src/**/*.ts"]
layers:
  - id: core
    paths: ["src/core/**"]
    may_depend_on: []
  - id: app
    paths: ["src/app/**"]
    may_depend_on: []
`;
}

function violationRepo(review?: string): { repo: GitSandbox; base: string; head: string } {
  const repo = new GitSandbox(false);
  repo.write(".seg/architecture.yaml", architecture());
  repo.write(".seg/budgets.yaml", `schema_version: seg_budgets_v1
scope_drift_alert:
  max_production_net_additions: 1
`);
  if (review !== undefined) repo.write(".seg/review.yaml", review);
  repo.write("src/core/good.ts", "export const good = true;\n");
  repo.write("src/app/ok.ts", "export const ok = true;\n");
  const base = repo.commitAll("trusted base");
  repo.write("src/app/bad.ts", 'import { good } from "../core/good";\nexport const bad = good;\n');
  const head = repo.commitAll("layer violation");
  return { repo, base, head };
}

function checkViolation(repo: GitSandbox, base: string): any {
  const result = run([
    "check", "--cwd", repo.cwd, "--target", "head",
    "--config-base", base, "--base-oid", base, "--format", "json",
  ], repo.cwd);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report.analysis_status, JSON.stringify(report.missing + report.detector_errors)).not.toBe("input_error");
  expect(report.findings.map((finding: any) => finding.rule_id)).toContain(ruleId);
  return report;
}

function review(repo: GitSandbox, report: unknown, trial = false): any {
  const input = join(repo.outside, "report.json");
  writeFileSync(input, JSON.stringify(report));
  const result = run([
    "review-lens", "--pr", "123", "--cwd", repo.cwd, "--input", input, "--format", "json",
    ...(trial ? ["--trial"] : []),
  ], repo.cwd);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return JSON.parse(result.stdout);
}

describe("T23A-2 trial review projection", () => {
  it("keeps shadow hidden by default and explicitly previews it with --trial without promoting it", () => {
    const { repo, base } = violationRepo();
    writeRuleOverride(repo.cwd, "arch.pure-layer-io-import", {
      enabled: false,
      lifecycle: "shadow",
      reason: "pre-existing override must remain byte-identical",
    });
    const report = checkViolation(repo, base);
    repo.write(".seg/receipts/current.json", `{"bound_head":"${base}"}\n`);
    const before = JSON.stringify(report.findings);
    const stateBeforeReview = snapshotSegState(repo.cwd);

    const hidden = review(repo, report);
    expect(hidden.review_comment.root_causes).toEqual([]);
    expect(hidden.review_comment.presentation_mode).toBe("advisory_only");

    const shown = review(repo, report, true);
    expect(shown.review_comment.presentation_mode).toBe("trial");
    expect(shown.review_comment.root_causes.length, JSON.stringify({
      roots: report.root_causes,
      findings: report.findings.map((finding: any) => ({
        id: finding.finding_id, rule: finding.rule_id, lifecycle: finding.rule_lifecycle,
      })),
      projection: shown.review_comment.omitted_root_causes,
    })).toBeGreaterThan(0);
    expect(shown.review_comment.trial_root_cause_ids).toEqual(
      shown.review_comment.root_causes.map((cause: any) => cause.root_cause_id),
    );
    expect(shown.review_comment.markdown).toContain("试用预览");
    expect(report.findings.find((finding: any) => finding.rule_id === ruleId).rule_lifecycle).toBe("shadow");
    expect(JSON.stringify(report.findings)).toBe(before);
    expect(stateBeforeReview.commonSeg?.["rule-overrides.json"]).toBeDefined();
    expect(stateBeforeReview.trustedSeg?.[join("receipts", "current.json")]).toBeDefined();
    expect(snapshotSegState(repo.cwd)).toEqual(stateBeforeReview);
  });

  it("caps multiple roots at three when using the init-generated preview policy", () => {
    const repo = new GitSandbox(false);
    const init = run(["init", "--cwd", repo.cwd, "--project-id", "acme/widgets", "--format", "json"], repo.cwd);
    expect(init.status, init.stderr || init.stdout).toBe(0);
    repo.write(".seg/budgets.yaml", `schema_version: seg_budgets_v1
scope_drift_alert:
  max_production_net_additions: 1
`);
    repo.write("src/core/good.ts", "export const good = true;\n");
    const base = repo.commitAll("initialized base");
    repo.write("src/app/bad.ts", "export const bad = 2;\nexport const extra = bad + 1;\n");
    const head = repo.commitAll("scope drift");
    expect(head).not.toBe(base);

    const report = checkViolation(repo, base);
    const config = readTrustedConfig(repo.cwd, base);
    expect(config.review.comment?.include_shadow_preview).toBe(true);
    const templateRoot = report.root_causes[0];
    const templateFinding = report.findings.find(
      (finding: any) => finding.folded_into_root_cause_id === templateRoot.root_cause_id,
    );
    expect(templateRoot).toBeDefined();
    expect(templateFinding).toBeDefined();

    const roots = Array.from({ length: 4 }, (_, index) => ({
      ...templateRoot,
      root_cause_id: `RC-TRIAL-${index}`,
      title: `trial root ${index}`,
      symptom_finding_ids: [`F-TRIAL-${index}`],
    }));
    const findings = Array.from({ length: 4 }, (_, index) => ({
      ...templateFinding,
      finding_id: `F-TRIAL-${index}`,
      fingerprint: `fingerprint-trial-${index}`,
      folded_into_root_cause_id: `RC-TRIAL-${index}`,
    }));
    const projection = projectReviewComment({ ...report, root_causes: roots, findings }, 3, {
      includeShadowPreview: config.review.comment?.include_shadow_preview,
      previewRuleIds: config.review.comment?.preview_rule_ids,
    });

    expect(projection.presentation_mode).toBe("trial");
    expect(projection.root_causes).toHaveLength(3);
    expect(projection.trial_root_cause_ids).toHaveLength(3);
    expect(projection.omitted_root_causes.filter((cause) => cause.reason === "comment_limit")).toHaveLength(1);
    expect(projection.markdown).toContain("试用预览/未正式晋升");
  });

  it("uses the init-generated trusted preview switch and honors preview_rule_ids", () => {
    const enabled = violationRepo(`schema_version: seg_review_v1
comment:
  include_shadow_preview: true
  preview_rule_ids: ["${ruleId}"]
`);
    const enabledReport = checkViolation(enabled.repo, enabled.base);
    const enabledConfig = readTrustedConfig(enabled.repo.cwd, enabled.base);
    const enabledProjection = projectReviewComment(enabledReport, 3, {
      includeShadowPreview: enabledConfig.review.comment?.include_shadow_preview,
      previewRuleIds: enabledConfig.review.comment?.preview_rule_ids,
    });
    expect(enabledProjection.root_causes.length).toBeGreaterThan(0);

    const filtered = violationRepo(`schema_version: seg_review_v1
comment:
  include_shadow_preview: true
  preview_rule_ids: ["arch.pure-layer-io-import"]
`);
    const filteredReport = checkViolation(filtered.repo, filtered.base);
    const filteredConfig = readTrustedConfig(filtered.repo.cwd, filtered.base);
    const projection = projectReviewComment(filteredReport, 3, {
      includeShadowPreview: filteredConfig.review.comment?.include_shadow_preview,
      previewRuleIds: filteredConfig.review.comment?.preview_rule_ids,
    });
    expect(projection.root_causes).toEqual([]);
    expect(projection.omitted_root_causes).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: "rule_not_in_preview" }),
    ]));
  });
});

describe("T23A-2 trusted restrictive policy", () => {
  it("does not execute a trusted-disabled rule even when local overrides try to re-enable it", () => {
    const { repo, base } = violationRepo(`schema_version: seg_review_v1
disabled_rules:
  - rule_id: ${ruleId}
    reason: known false positive in this repository
`);
    writeRuleOverride(repo.cwd, ruleId, {
      enabled: true,
      lifecycle: "advisory_review",
      reason: "local attempt to reopen",
    });

    const result = run([
      "check", "--cwd", repo.cwd, "--target", "head",
      "--config-base", base, "--base-oid", base, "--format", "json",
    ], repo.cwd);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.findings.map((finding: any) => finding.rule_id)).not.toContain(ruleId);
    const projection = review(repo, report, true).review_comment;
    expect(projection.root_causes).toEqual([]);
  });

  it.each([
    [`schema_version: seg_review_v1
comment:
  include_shadow_preview: true
  preview_rule_ids: ["unknown.rule"]
`, "unknown_rule"],
    [`schema_version: seg_review_v1
disabled_rules:
  - rule_id: "${ruleId}"
    reason: first
  - rule_id: "${ruleId}"
    reason: duplicate
`, "duplicate_rule_id"],
    [`schema_version: seg_review_v1
disabled_rules:
  - rule_id: "${ruleId}"
    reason: "   "
`, "invalid_review_policy"],
    [`schema_version: seg_review_v1
comment: [unterminated
`, "invalid_config_yaml"],
    [`schema_version: seg_review_v1
comment:
  preview_rule_ids: []
`, "invalid_config_schema"],
  ])("rejects invalid review policy with its input error code", (reviewConfig, code) => {
    const { repo, base } = violationRepo(reviewConfig);
    const result = run([
      "check", "--cwd", repo.cwd, "--target", "head",
      "--config-base", base, "--base-oid", base, "--format", "json", "--strict-self-check",
    ], repo.cwd);

    expect(result.status).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.analysis_status).toBe("input_error");
    expect(JSON.stringify(report)).toContain(code);
  });

  it("fails closed when an existing review tree entry points to an unreadable blob", () => {
    const { repo, base } = violationRepo(`schema_version: seg_review_v1
comment:
  include_shadow_preview: true
`);
    const entry = git(repo.cwd, ["ls-tree", base, ".seg/review.yaml"]);
    const oid = entry.match(/blob ([0-9a-f]{40,64})/)?.[1];
    expect(oid).toBeDefined();
    const objectsDir = resolve(repo.cwd, git(repo.cwd, ["rev-parse", "--git-path", "objects"]));
    rmSync(join(objectsDir, oid!.slice(0, 2), oid!.slice(2)));

    const result = run([
      "check", "--cwd", repo.cwd, "--target", "head",
      "--config-base", base, "--base-oid", base, "--format", "json", "--strict-self-check",
    ], repo.cwd);

    expect(result.status).not.toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.analysis_status).toBe("input_error");
    expect(JSON.stringify(report)).toContain("invalid_config_yaml");
    expect(JSON.stringify(report)).toContain(".seg/review.yaml");
  });
});
