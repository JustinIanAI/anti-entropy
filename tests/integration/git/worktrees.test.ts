import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectWorktrees } from "@seg/infra";
import { dedupeQueueChanges, type CollectedChange } from "@seg/app";
import { cleanupSandboxes, GitSandbox, git } from "./helpers";

afterEach(cleanupSandboxes);

const asOf = "2026-12-29T04:00:00.000Z";

function remoteChange(head: string): CollectedChange {
  return {
    id: "gh:pr:9",
    source_kind: "remote_pr",
    head_oid: head,
    target_content_oid: head,
    base_oid: "b".repeat(40),
    refs: ["refs/heads/feature"],
    as_of: asOf,
    coverage: "full",
    repository: "acme/widgets",
  };
}

describe("worktree inventory and content identity", () => {
  it("enumerates porcelain metadata, computes temporary-index trees and leaves the normal index untouched", () => {
    const sandbox = new GitSandbox(false);
    const head = sandbox.head();
    const feature = join(sandbox.root, "feature-worktree");
    git(sandbox.cwd, ["worktree", "add", "-q", "-b", "feature", feature]);
    const indexBefore = git(sandbox.cwd, ["write-tree"]);

    const result = inspectWorktrees({ cwd: sandbox.cwd, asOf });

    expect(result.coverage).toBe("full");
    expect(result.worktrees).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: realpathSync(sandbox.cwd), head_oid: head, branch_ref: "refs/heads/main", bare: false }),
      expect.objectContaining({ path: realpathSync(feature), head_oid: head, branch_ref: "refs/heads/feature", bare: false }),
    ]));
    const featureChange = result.changes.find((change) => change.worktree_path === realpathSync(feature));
    expect(featureChange).toMatchObject({
      source_kind: "local_worktree",
      head_oid: head,
      dirty: false,
      coverage: "full",
    });
    expect(featureChange?.target_content_oid).toMatch(/^[0-9a-f]{40,64}$/);
    expect(git(sandbox.cwd, ["write-tree"])).toBe(indexBefore);
    expect(git(sandbox.cwd, ["status", "--porcelain"])).toBe("");
  });

  it("merges a remote PR with clean worktrees at the same head but keeps dirty content distinct", () => {
    const sandbox = new GitSandbox(false);
    const head = sandbox.head();
    const clean = join(sandbox.root, "clean-worktree");
    const dirty = join(sandbox.root, "dirty-worktree");
    git(sandbox.cwd, ["worktree", "add", "-q", "-b", "feature", clean]);
    git(sandbox.cwd, ["worktree", "add", "-q", "-b", "dirty-feature", dirty]);
    writeFileSync(join(dirty, "dirty.txt"), "uncommitted\n");
    const inventory = inspectWorktrees({ cwd: sandbox.cwd, asOf });

    const merged = dedupeQueueChanges([remoteChange(head), ...inventory.changes]);

    expect(merged).toHaveLength(2);
    const primary = merged.find((change) => change.id === "gh:pr:9")!;
    expect(primary.refs).toEqual(expect.arrayContaining([
      "refs/heads/feature",
      `worktree:${realpathSync(clean)}`,
      "refs/heads/main",
    ]));
    const separate = merged.find((change) => change.id !== "gh:pr:9")!;
    expect(separate.head_oid).toBe(head);
    expect(separate.dirty).toBe(true);
    expect(separate.target_content_oid).not.toBe(primary.target_content_oid);
    expect(separate.refs).toContain(`worktree:${realpathSync(dirty)}`);
  });

  it("deduplicates matching target content OIDs even when head OIDs differ", () => {
    const remote = { ...remoteChange("1".repeat(40)), target_content_oid: "9".repeat(40) };
    const local: CollectedChange = {
      ...remoteChange("2".repeat(40)),
      id: "wt:content",
      source_kind: "local_worktree",
      target_content_oid: "9".repeat(40),
      content_oid: "9".repeat(40),
      dirty: true,
      refs: ["worktree:/tmp/content"],
    };

    expect(dedupeQueueChanges([remote, local])).toHaveLength(1);
  });

  it("marks an inaccessible registered worktree partial without discarding accessible changes", () => {
    const sandbox = new GitSandbox(false);
    const missing = join(sandbox.root, "removed-worktree");
    git(sandbox.cwd, ["worktree", "add", "-q", "-b", "removed-feature", missing]);
    rmSync(missing, { recursive: true, force: true });

    const result = inspectWorktrees({ cwd: sandbox.cwd, asOf });

    expect(result.coverage).toBe("partial");
    expect(result.changes.length).toBeGreaterThan(0);
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "worktree_inaccessible" }),
    ]));
    const canonicalMissing = join(realpathSync(sandbox.root), "removed-worktree");
    expect(result.missing).toContain(`worktree:${canonicalMissing}:content`);
  });
});
