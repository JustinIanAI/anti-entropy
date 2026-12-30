import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { basename, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitSandbox, cleanupSandboxes, git, projectRoot } from "../git/helpers.js";

const cli = resolve(projectRoot, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(projectRoot, "node_modules/tsx/dist/cli.mjs");

afterEach(cleanupSandboxes);

function run(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [
    tsxCli,
    "--conditions",
    "development",
    cli,
    ...args,
  ], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GITHUB_TOKEN: undefined, GH_TOKEN: undefined },
    maxBuffer: 8 * 1024 * 1024,
  });
  expect(result.error).toBeUndefined();
  return result;
}

function init(repo: GitSandbox, extra: string[] = []) {
  return run(["init", "--cwd", repo.cwd, "--format", "json", ...extra], repo.cwd);
}

const emptyArchitecture = `schema_version: seg_architecture_v1
project:
  id: acme/widgets
layers: []
`;

describe("T23A-1 seg init onboarding", () => {
  it("derives the project id, creates only minimal trusted files, and reports the HEAD baseline", () => {
    const repo = new GitSandbox(false);
    repo.write("package.json", JSON.stringify({ name: "@acme/widgets" }));
    const head = repo.head();

    const result = init(repo);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema_version: "seg_init_result_v1",
      project_id: "@acme/widgets",
      created: [".seg/architecture.yaml", ".seg/review.yaml"],
      config_base_oid: head,
      review: { include_shadow_preview: true },
    });
    expect(readFileSync(repo.path(".seg/architecture.yaml"), "utf8")).toContain("layers: []");
    expect(readFileSync(repo.path(".seg/review.yaml"), "utf8")).toContain(
      "include_shadow_preview: true",
    );
    expect(result.stdout).toContain("seg check --target worktree");
  });

  it("supports markdown output and directory-name project ids", () => {
    const repo = new GitSandbox(false);

    const result = run(["init", "--cwd", repo.cwd, "--format", "markdown"], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(basename(repo.cwd));
    expect(result.stdout).toContain("seg check --target worktree");
  });

  it("never overwrites an existing target and lists the blocked path", () => {
    const repo = new GitSandbox(false);
    repo.write(".seg/architecture.yaml", "keep: true\n");

    const result = init(repo);

    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(".seg/architecture.yaml");
    expect(readFileSync(repo.path(".seg/architecture.yaml"), "utf8")).toBe("keep: true\n");
    expect(existsSync(repo.path(".seg/review.yaml"))).toBe(false);
  });

  it("refuses to follow even a broken .seg symlink", () => {
    const repo = new GitSandbox(false);
    symlinkSync(resolve(repo.outside, "missing-target"), repo.path(".seg"));

    const result = init(repo);

    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("symlink");
    expect(existsSync(repo.path(".seg/architecture.yaml"))).toBe(false);
  });

  it("preflights a dangling review symlink before creating architecture", () => {
    const repo = new GitSandbox(false);
    mkdirSync(repo.path(".seg"), { recursive: true });
    symlinkSync(resolve(repo.outside, "missing-review"), repo.path(".seg/review.yaml"));

    const result = init(repo);

    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(".seg/review.yaml");
    expect(existsSync(repo.path(".seg/architecture.yaml"))).toBe(false);
  });

  it("rejects an unsafe explicit project id without creating files", () => {
    const repo = new GitSandbox(false);

    const result = init(repo, ["--project-id", "../escape"]);

    expect(result.status).toBe(2);
    expect(result.stdout + result.stderr).toContain("invalid project id");
    expect(existsSync(repo.path(".seg"))).toBe(false);
  });
});

describe("T23A-1 trusted config defaults", () => {
  it("uses HEAD, permits missing capabilities/budgets, and marks architecture and capability coverage unmeasured", () => {
    const repo = new GitSandbox(false);
    repo.write(".seg/architecture.yaml", emptyArchitecture);
    const head = repo.commitAll("minimal seg config");

    const result = run(["check", "--cwd", repo.cwd, "--target", "worktree"], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.snapshot).toMatchObject({ config_base_oid: head, diff_base_oid: head });
    expect(report.missing).not.toContain(".seg/capabilities.yaml");
    expect(report.data_completeness.not_measured).toContain("architecture_layers_not_declared");
    expect(report.data_completeness.not_measured).toContain("capabilities_catalog");
  });

  it.each([
    ["capabilities", "schema_version: seg_capabilities_v1\ncapabilities: nope\n"],
    ["budgets", "schema_version: seg_budgets_v1\nfast_lane: nope\n"],
  ])("fails closed when a committed %s file exists but is schema-invalid", (name, content) => {
    const repo = new GitSandbox(false);
    repo.write(".seg/architecture.yaml", emptyArchitecture);
    repo.write(`.seg/${name}.yaml`, content);
    repo.commitAll(`invalid ${name}`);

    const result = run(["check", "--cwd", repo.cwd, "--target", "worktree"], repo.cwd);

    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.analysis_status).toBe("input_error");
    expect(JSON.stringify(report)).toContain("invalid_config_schema");
  });

  it("does not let uncommitted architecture edits replace the HEAD trusted baseline", () => {
    const repo = new GitSandbox();
    const head = repo.head();
    repo.write(".seg/architecture.yaml", "schema_version: [broken\n");

    const result = run(["check", "--cwd", repo.cwd, "--target", "worktree"], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.analysis_status).not.toBe("input_error");
    expect(report.snapshot.config_base_oid).toBe(head);
  });

  it("returns actionable input_error when HEAD cannot be resolved", () => {
    const repo = new GitSandbox(false);
    git(repo.cwd, ["update-ref", "-d", "HEAD"]);
    repo.write(".seg/architecture.yaml", emptyArchitecture);

    const result = run([
      "check", "--cwd", repo.cwd, "--target", "worktree", "--strict-self-check",
    ], repo.cwd);

    expect(result.status).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.analysis_status).toBe("input_error");
    expect(JSON.stringify(report)).toContain("create an initial commit");
  });
});
