import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  createStagedTree,
  createWorktreeTree,
  diffNumstat,
  isValidOid,
  listTreeEntries,
  readBlobBuffersBatch,
  resolveCommitOid,
  resolveHeadOid,
  resolveMergeBase,
  resolveRemotePrHead,
} from "@seg/infra";
import { GitSandbox, cleanupSandboxes, git } from "./helpers.js";

afterEach(cleanupSandboxes);

describe("immutable Git primitives", () => {
  it("validates full OIDs and resolves HEAD and merge-base", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    expect(isValidOid(base)).toBe(true);
    expect(isValidOid(base.toUpperCase())).toBe(false);
    expect(isValidOid(base.slice(0, 12))).toBe(false);
    expect(isValidOid("--help")).toBe(false);
    expect(resolveHeadOid(sandbox.cwd)).toBe(base);
    expect(resolveCommitOid(sandbox.cwd, "HEAD")).toBe(base);
    expect(() => resolveCommitOid(sandbox.cwd, "not-a-revision")).toThrow();

    git(sandbox.cwd, ["checkout", "-q", "-b", "feature"]);
    sandbox.write("feature.txt", "feature\n");
    const feature = sandbox.commitAll("feature");
    git(sandbox.cwd, ["checkout", "-q", "main"]);
    sandbox.write("main.txt", "main\n");
    const main = sandbox.commitAll("main");
    expect(resolveMergeBase(sandbox.cwd, main, feature)).toBe(base);
    expect(() => resolveMergeBase(sandbox.cwd, "invalid", feature)).toThrow();
  });

  it("keeps two different staged content trees at the same HEAD without changing the index", () => {
    const sandbox = new GitSandbox();
    const head = sandbox.head();
    sandbox.write("src/value.ts", "export const value = 1;\n");
    git(sandbox.cwd, ["add", "src/value.ts"]);
    const indexBefore = readFileSync(sandbox.path(".git/index"));
    const first = createStagedTree(sandbox.cwd);
    expect(readFileSync(sandbox.path(".git/index"))).toEqual(indexBefore);

    sandbox.write("src/value.ts", "export const value = 2;\n");
    git(sandbox.cwd, ["add", "src/value.ts"]);
    const second = createStagedTree(sandbox.cwd);

    expect(first).toMatch(/^[0-9a-f]{40,64}$/);
    expect(second).not.toBe(first);
    expect(resolveHeadOid(sandbox.cwd)).toBe(head);
  });

  it("builds a worktree tree through a temporary index and preserves the ordinary index and status", () => {
    const sandbox = new GitSandbox();
    const head = sandbox.head();
    const indexBefore = readFileSync(sandbox.path(".git/index"));
    const statusBefore = git(sandbox.cwd, ["status", "--porcelain"]);
    sandbox.write("README.md", "unstaged modification\n");
    sandbox.write("untracked/new.txt", "untracked\n");

    const tree = createWorktreeTree(sandbox.cwd);

    expect(tree).not.toBe(head);
    expect(git(sandbox.cwd, ["ls-tree", "-r", "--name-only", tree])).toContain("untracked/new.txt");
    expect(readFileSync(sandbox.path(".git/index"))).toEqual(indexBefore);
    expect(git(sandbox.cwd, ["status", "--porcelain"])).toBe(`${statusBefore} M README.md\n?? untracked/`);
    expect(process.env.GIT_INDEX_FILE).toBeUndefined();
  });

  it("retains both original and final rename paths in numstat -z -M output", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("core/old-name.ts", "export const oldName = true;\n");
    git(sandbox.cwd, ["add", "core/old-name.ts"]);
    const oldCommit = sandbox.commitAll("old file");
    git(sandbox.cwd, ["mv", "core/old-name.ts", "core/new-name.ts"]);
    const newCommit = sandbox.commitAll("rename");

    const output = diffNumstat(sandbox.cwd, oldCommit, newCommit).toString("utf8");
    expect(output).toContain("core/old-name.ts");
    expect(output).toContain("core/new-name.ts");
    expect(base).not.toBe(oldCommit);
  });

  it("resolves a remote pull head without shell interpolation", () => {
    const sandbox = new GitSandbox();
    const head = sandbox.head();
    git(sandbox.cwd, ["init", "-q", "--bare", sandbox.path("remote.git")]);
    git(sandbox.cwd, ["remote", "add", "origin", sandbox.path("remote.git")]);
    git(sandbox.cwd, ["push", "-q", "origin", "HEAD:refs/pull/7/head"]);
    expect(resolveRemotePrHead(sandbox.cwd, 7)).toBe(head);
    expect(() => resolveRemotePrHead(sandbox.cwd, 0)).toThrow();
    expect(() => resolveRemotePrHead(sandbox.cwd, 8)).toThrow();
  });

  it("reads blobs in batch while safely skipping commit and missing OIDs", () => {
    const sandbox = new GitSandbox();
    sandbox.write("a.txt", "alpha-content\n");
    sandbox.write("b.txt", "beta-content\n");
    const commitOid = sandbox.commitAll("two blobs");
    const entries = listTreeEntries(sandbox.cwd, commitOid);
    const oidA = entries.get("a.txt")!.oid;
    const oidB = entries.get("b.txt")!.oid;
    const missingOid = "0".repeat(40);

    const batch = readBlobBuffersBatch(sandbox.cwd, [oidA, commitOid, missingOid, oidB]);

    expect(batch.size).toBe(2);
    expect(batch.get(oidA)?.toString("utf8")).toBe("alpha-content\n");
    expect(batch.get(oidB)?.toString("utf8")).toBe("beta-content\n");
    expect(batch.has(commitOid)).toBe(false);
    expect(batch.has(missingOid)).toBe(false);
  });
});
