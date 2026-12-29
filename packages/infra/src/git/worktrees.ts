import { createHash } from "node:crypto";
import { runGit } from "./process.js";
import { createWorktreeTree } from "./tree.js";
import type { CollectedChange, SourceCollection, SourceError } from "../queue/source-change.js";

export interface WorktreeInfo {
  path: string;
  head_oid?: string;
  branch_ref?: string;
  detached: boolean;
  bare: boolean;
  prunable: boolean;
}

export interface WorktreeInventory extends SourceCollection {
  worktrees: WorktreeInfo[];
}

function parsePorcelain(text: string): WorktreeInfo[] {
  const records: Record<string, string>[] = [];
  let current: Record<string, string> | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) { current = undefined; continue; }
    const space = line.indexOf(" ");
    const key = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? "" : line.slice(space + 1);
    if (key === "worktree") {
      current = { worktree: value };
      records.push(current);
    } else if (current) {
      current[key] = value;
    }
  }
  return records.filter((record) => record.worktree).map((record) => ({
    path: record.worktree!,
    ...(record.HEAD ? { head_oid: record.HEAD } : {}),
    ...(record.branch ? { branch_ref: record.branch } : {}),
    detached: record.detached !== undefined,
    bare: record.bare !== undefined,
    prunable: record.prunable !== undefined,
  }));
}

export function inspectWorktrees(options: { cwd: string; asOf: string }): WorktreeInventory {
  const { cwd, asOf } = options;
  let worktrees: WorktreeInfo[];
  try {
    worktrees = parsePorcelain(runGit(cwd, ["worktree", "list", "--porcelain"]));
  } catch (error) {
    return {
      as_of: asOf, coverage: "unavailable", changes: [], worktrees: [], missing: ["worktrees"],
      errors: [{ code: "worktree_enumeration_failed", message: error instanceof Error ? error.message : String(error) }],
    };
  }

  const changes: CollectedChange[] = [];
  const errors: SourceError[] = [];
  const missing: string[] = [];
  for (const info of worktrees) {
    if (info.bare || !info.head_oid) continue;
    try {
      const contentOid = createWorktreeTree(info.path);
      const status = runGit(info.path, ["status", "--porcelain", "--untracked-files=normal"]);
      const dirty = status.length > 0;
      const id = `wt:${createHash("sha256").update(info.path).digest("hex").slice(0, 16)}`;
      changes.push({
        id,
        source_kind: "local_worktree",
        head_oid: info.head_oid,
        target_content_oid: contentOid,
        content_oid: contentOid,
        base_oid: null,
        refs: [info.branch_ref ?? `detached:${info.head_oid}`, `worktree:${info.path}`],
        as_of: asOf,
        coverage: "full",
        worktree_path: info.path,
        dirty,
      });
    } catch (error) {
      missing.push(`worktree:${info.path}:content`);
      errors.push({
        code: "worktree_inaccessible",
        message: error instanceof Error ? error.message.split("\n")[0]! : String(error),
      });
    }
  }
  return {
    as_of: asOf,
    coverage: errors.length > 0 ? "partial" : "full",
    changes,
    worktrees,
    errors,
    missing,
  };
}
