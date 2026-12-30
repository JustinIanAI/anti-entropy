import { afterEach, describe, expect, it } from "vitest";
import { inspectSnapshot, type SnapshotRequest } from "@seg/app";
import type { EvaluationReport } from "@seg/core";
import { GitSandbox, cleanupSandboxes, git } from "./helpers.js";
import { expectValidInputError } from "./report-contract.js";

afterEach(cleanupSandboxes);

function request(sandbox: GitSandbox, oid: string | undefined = sandbox.head()): SnapshotRequest {
  return {
    cwd: sandbox.cwd,
    repository: "acme/widgets",
    configBaseOid: oid,
    baseOid: oid,
    targetKind: "commit",
    targetOid: oid,
    capturedAt: "2026-12-29T02:00:00Z",
  };
}

function inputError(result: ReturnType<typeof inspectSnapshot>): EvaluationReport {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected input error");
  return expectValidInputError(result.report);
}

describe("stable immutable snapshots", () => {
  it("binds canonical OIDs, target kind and repository while excluding capture time from identity", () => {
    const sandbox = new GitSandbox();
    const first = inspectSnapshot(request(sandbox));
    const second = inspectSnapshot({ ...request(sandbox), capturedAt: "2026-12-30T02:00:00Z" });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.snapshot.snapshot_id).toMatch(/^[0-9a-f]{64}$/);
    expect(second.snapshot.snapshot_id).toBe(first.snapshot.snapshot_id);
    expect(first.snapshot.captured_at).toBe("2026-12-29T02:00:00Z");
    expect(first.snapshot).toMatchObject({
      config_base_oid: sandbox.head(),
      diff_base_oid: sandbox.head(),
      target_kind: "commit",
      target_content_oid: sandbox.head(),
      repository: "acme/widgets",
    });

    const otherRepository = inspectSnapshot({ ...request(sandbox), repository: "acme/other" });
    expect(otherRepository.ok).toBe(true);
    if (otherRepository.ok) expect(otherRepository.snapshot.snapshot_id).not.toBe(first.snapshot.snapshot_id);
  });

  it("persists a trusted PR number in remote snapshot identity", () => {
    const sandbox = new GitSandbox();
    const base = {
      ...request(sandbox),
      targetKind: "remote_pr_head" as const,
      remotePrHeadOid: sandbox.head(),
    };
    const unbound = inspectSnapshot(base);
    const bound = inspectSnapshot({ ...base, prNumber: 123 });

    expect(unbound.ok).toBe(true);
    expect(bound.ok).toBe(true);
    if (!unbound.ok || !bound.ok) return;
    expect(bound.snapshot.pr_number).toBe(123);
    expect(bound.snapshot.snapshot_id).not.toBe(unbound.snapshot.snapshot_id);
  });

  it("derives repository identity from common origin URL forms", () => {
    const sandbox = new GitSandbox();
    for (const [index, origin] of ["git@github.com:acme/widgets.git", "https://github.com/acme/widgets.git"].entries()) {
      git(sandbox.cwd, ["remote", index === 0 ? "add" : "set-url", "origin", origin]);
      const result = inspectSnapshot({ ...request(sandbox), repository: undefined });
      expect(result.ok, result.ok ? "" : JSON.stringify(result.report.detector_errors)).toBe(true);
      if (result.ok) expect(result.snapshot.repository).toBe("acme/widgets");
    }
  });
});

describe("Base-Trusted configuration", () => {
  it("uses config_base_oid policy even when the target commit changes .seg", () => {
    const sandbox = new GitSandbox();
    const configBase = sandbox.head();
    sandbox.writeConfig(99);
    const target = sandbox.commitAll("target policy mutation");

    const result = inspectSnapshot({ ...request(sandbox, configBase), targetOid: target });
    expect(result.ok, result.ok ? "" : JSON.stringify(result.report.detector_errors)).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.config_base_oid).toBe(configBase);
    expect(result.snapshot.target_content_oid).toBe(target);
    expect(result.config.budgets.scope_drift_alert?.max_commits_per_pr).toBe(12);
  });

  it.each([
    ["unresolved-config-base", "unresolved_config_base_oid"],
    ["deleted-seg", ".seg/architecture.yaml"],
    ["unknown-version", "unknown_schema_version"],
    ["seg-symlink", "symlink_escape"],
    ["config-symlink", "symlink_escape"],
  ])("returns a contract-valid input_error for %s", (scenario, expected) => {
    const sandbox = new GitSandbox();
    let configBase: string | undefined = sandbox.head();
    if (scenario === "deleted-seg") {
      sandbox.removeSeg();
      configBase = sandbox.commitAll("delete seg");
    } else if (scenario === "unknown-version") {
      sandbox.write(".seg/architecture.yaml", sandbox.readArchitectureWithUnknownVersion());
      configBase = sandbox.commitAll("unknown version");
    } else if (scenario === "seg-symlink") {
      sandbox.replaceSegWithSymlink();
      configBase = sandbox.commitAll("seg symlink");
    } else if (scenario === "config-symlink") {
      sandbox.replaceConfigWithSymlink();
      configBase = sandbox.commitAll("config symlink");
    } else {
      configBase = "not-a-commit";
    }

    const result = inspectSnapshot({ ...request(sandbox, configBase), configBaseOid: configBase });
    const report = inputError(result);
    expect(JSON.stringify(report)).toContain(expected);
    if (scenario === "unresolved-config-base") {
      expect(report.snapshot.config_base_oid).toBeNull();
      expect(report.missing).toContain("config_base_oid");
    }
  });

  it("sets unresolved diff and target OIDs to null and explains their absence", () => {
    const sandbox = new GitSandbox();
    const result = inspectSnapshot({ ...request(sandbox), baseOid: "not-a-commit", targetOid: "not-a-commit" });
    const report = inputError(result);
    expect(report.snapshot.diff_base_oid).toBeNull();
    expect(report.snapshot.target_content_oid).toBeNull();
    expect(report.missing).toEqual(expect.arrayContaining(["diff_base_oid", "target_content_oid"]));
  });
});

describe("remote head binding and worktree-independent snapshots", () => {
  it.each(["expectedHeadOid", "remotePrHeadOid"])("rejects an explicit OID mismatch through %s", (field) => {
    const sandbox = new GitSandbox();
    const previous = sandbox.head();
    sandbox.write("next.txt", "next\n");
    const current = sandbox.commitAll("next");
    const result = inspectSnapshot({
      ...request(sandbox, current),
      [field]: previous,
    });
    const report = inputError(result);
    expect(JSON.stringify(report)).toContain("head_binding_mismatch");
    expect(report.snapshot.target_content_oid).toBe(current);
  });

  it("allows a dirty worktree and different local HEAD when the immutable remote target is available", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("src/next.ts", "export const next = true;\n");
    const target = sandbox.commitAll("remote target");
    git(sandbox.cwd, ["checkout", "--detach", "--quiet", base]);
    sandbox.write("README.md", "dirty\n");
    const result = inspectSnapshot({
      ...request(sandbox, base),
      targetKind: "remote_pr_head",
      targetOid: target,
      remotePrHeadOid: target,
    });
    expect(result.ok, result.ok ? "" : JSON.stringify(result.problems)).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.target_content_oid).toBe(target);
    expect(git(sandbox.cwd, ["rev-parse", "HEAD"])).toBe(base);
    expect(git(sandbox.cwd, ["status", "--porcelain"])).toContain("README.md");
  });
});
