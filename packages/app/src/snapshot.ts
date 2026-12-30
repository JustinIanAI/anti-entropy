import { createHash } from "node:crypto";
import {
  stableStringify,
  type SnapshotBinding,
} from "@seg/core";
import {
  createStagedTree,
  createWorktreeTree,
  resolveCommitOid,
  resolveHeadOid,
  resolveMergeBase,
  resolveRemotePrHead,
  runGit,
} from "@seg/infra";
import { createInputErrorReport } from "./input-error-report.js";
import type { SnapshotProblem, SnapshotRequest, SnapshotResult } from "./snapshot-types.js";
import {
  readTrustedConfig,
  TrustedConfigError,
  type TrustedConfig,
} from "./trusted-config.js";

function normalizeRepository(value: string | undefined, cwd: string): string {
  const requested = value?.trim();
  let repository = requested;
  if (!repository) {
    try {
      repository = runGit(cwd, ["remote", "get-url", "origin"]);
    } catch {
      repository = "local";
    }
  }
  const scp = /^[^@]+@[^:]+:(.+)$/.exec(repository);
  const https = /^https?:\/\/[^/]+\/(.+)$/.exec(repository);
  const path = scp?.[1] ?? https?.[1];
  if (path) repository = path;
  return repository.replace(/\.git$/, "").replace(/\/+$/, "") || "local";
}

function makeSnapshot(
  request: SnapshotRequest,
  repository: string,
  values: {
    configBaseOid: string | null;
    diffBaseOid: string | null;
    targetKind: SnapshotBinding["target_kind"];
    targetOid: string | null;
  },
): SnapshotBinding {
  const identity = {
    config_base_oid: values.configBaseOid,
    diff_base_oid: values.diffBaseOid,
    target_content_oid: values.targetOid,
    target_kind: values.targetKind,
    repository,
    ...(request.prNumber === undefined ? {} : { pr_number: request.prNumber }),
  };
  const snapshotId = createHash("sha256")
    .update(stableStringify(identity))
    .digest("hex");
  const goal = request.goal ?? request.intent;
  return {
    snapshot_id: snapshotId,
    repository,
    config_base_oid: values.configBaseOid,
    diff_base_oid: values.diffBaseOid,
    target_kind: values.targetKind,
    target_content_oid: values.targetOid,
    ...(request.prNumber === undefined ? {} : { pr_number: request.prNumber }),
    ...(goal ? { pr_goal_anchor: goal } : {}),
    captured_at: request.capturedAt ?? new Date().toISOString(),
  };
}

function resolveExpected(cwd: string, oid: string | undefined): string | null {
  if (!oid) return null;
  try {
    return resolveCommitOid(cwd, oid);
  } catch {
    return null;
  }
}

export function inspectSnapshot(request: SnapshotRequest): SnapshotResult {
  const { cwd } = request;
  const targetKind = request.targetKind ?? "commit";
  const repository = normalizeRepository(request.repository, cwd);
  const problems: SnapshotProblem[] = [];
  const missing = new Set<string>();

  let configBaseOid: string | null = null;
  const configRevision = request.configBaseOid ?? "HEAD";
  try {
    configBaseOid = resolveCommitOid(cwd, configRevision);
  } catch {
    missing.add("config_base_oid");
    problems.push({
      code: "unresolved_config_base_oid",
      message: request.configBaseOid
        ? `cannot resolve config_base_oid: ${request.configBaseOid}`
        : "cannot resolve default config_base_oid HEAD; create an initial commit and commit .seg before running SEG",
    });
  }

  let config: TrustedConfig | undefined;
  if (configBaseOid) {
    try {
      config = readTrustedConfig(cwd, configBaseOid);
    } catch (error) {
      const known = error instanceof TrustedConfigError;
      problems.push({
        code: known ? error.code : "config_read_failed",
        message: error instanceof Error ? error.message : String(error),
      });
      if (known && error.missingPath) missing.add(error.missingPath);
    }
  }

  let baseTip: string | null = null;
  const baseRevision = request.baseOid ?? request.configBaseOid ?? "HEAD";
  if (!baseRevision) {
    missing.add("diff_base_oid");
    problems.push({ code: "missing_diff_base_oid", message: "baseOid is required for merge-base" });
  } else {
    try {
      baseTip = resolveCommitOid(cwd, baseRevision);
    } catch {
      problems.push({ code: "unresolved_diff_base_oid", message: `cannot resolve baseOid: ${baseRevision}` });
    }
  }

  let targetOid: string | null = null;
  let targetCommit: string | null = null;
  try {
    if (targetKind === "staged") {
      targetOid = createStagedTree(cwd);
      targetCommit = resolveHeadOid(cwd);
    } else if (targetKind === "worktree") {
      targetOid = createWorktreeTree(cwd);
      targetCommit = resolveHeadOid(cwd);
    } else {
      const revision = request.targetOid
        ?? request.remotePrHeadOid
        ?? (request.prNumber !== undefined
          ? resolveRemotePrHead(cwd, request.prNumber, request.remote)
          : "HEAD");
      targetOid = resolveCommitOid(cwd, revision);
      targetCommit = targetOid;
    }
  } catch (error) {
    problems.push({
      code: "unresolved_target_content_oid",
      message: error instanceof Error ? error.message : "cannot resolve target content OID",
    });
  }
  if (!targetOid) missing.add("target_content_oid");

  let diffBaseOid: string | null = null;
  if (baseTip && targetCommit) {
    try {
      diffBaseOid = resolveMergeBase(cwd, baseTip, targetCommit);
    } catch {
      problems.push({ code: "unresolved_diff_base_oid", message: "cannot resolve merge-base" });
    }
  } else if (baseTip) {
    problems.push({ code: "unresolved_diff_base_oid", message: "target commit is unavailable for merge-base" });
  }
  if (!diffBaseOid) missing.add("diff_base_oid");

  let headOid: string | null = null;
  try {
    headOid = resolveHeadOid(cwd);
  } catch {
    // An explicitly supplied commit can still be inspected without a local HEAD.
  }

  if (request.expectedHeadOid) {
    const expected = resolveExpected(cwd, request.expectedHeadOid);
    if (!expected || expected !== headOid) {
      problems.push({
        code: "head_binding_mismatch",
        message: `expectedHeadOid ${request.expectedHeadOid} does not match local HEAD ${headOid ?? "unresolved"}`,
      });
    }
  }
  if (request.remotePrHeadOid) {
    const expected = resolveExpected(cwd, request.remotePrHeadOid);
    const actual = targetKind === "remote_pr_head" ? targetOid : headOid;
    if (!expected || !actual || expected !== actual) {
      problems.push({
        code: "head_binding_mismatch",
        message: `remote PR head ${request.remotePrHeadOid} does not match ${actual ?? "unresolved target"}`,
      });
    }
  }

  if (targetKind === "remote_pr_head") {
    try {
      if (runGit(cwd, ["status", "--porcelain"]).length > 0) {
        problems.push({
          code: "dirty_worktree_for_remote",
          message: "remote_pr_head requires a clean local worktree; commit or stash local changes",
        });
      }
    } catch {
      problems.push({
        code: "dirty_worktree_for_remote",
        message: "cannot verify that the local worktree is clean for remote_pr_head",
      });
    }
  }

  const snapshot = makeSnapshot(request, repository, {
    configBaseOid,
    diffBaseOid,
    targetKind,
    targetOid,
  });
  const missingList = [...missing];
  if (problems.length > 0 || !config || !configBaseOid || !diffBaseOid || !targetOid) {
    return {
      ok: false,
      report: createInputErrorReport(snapshot, missingList, problems),
      problems,
    };
  }
  return { ok: true, snapshot, config };
}

export type { SnapshotProblem, SnapshotRequest, SnapshotResult } from "./snapshot-types.js";
