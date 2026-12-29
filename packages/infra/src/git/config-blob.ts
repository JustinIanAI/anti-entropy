import { isValidOid } from "./oid.js";
import { runGit, runGitBuffer } from "./process.js";

export interface GitTreeEntry {
  mode: string;
  type: "blob" | "tree" | "commit";
  oid: string;
  path: string;
}

export function readTreeEntry(cwd: string, oid: string, path: string): GitTreeEntry | undefined {
  if (!isValidOid(oid)) throw new Error("a full OID is required to read a tree entry");
  const output = runGitBuffer(cwd, ["ls-tree", "-z", oid, "--", path]).toString("utf8");
  const record = output.split("\0").find((entry) => entry.length > 0);
  if (!record) return undefined;
  const match = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40,64})\t([\s\S]+)$/.exec(record);
  if (!match) throw new Error(`unexpected git ls-tree output for ${path}`);
  return {
    mode: match[1]!,
    type: match[2] as GitTreeEntry["type"],
    oid: match[3]!,
    path: match[4]!,
  };
}

export function listTreeEntries(cwd: string, oid: string): Map<string, GitTreeEntry> {
  if (!isValidOid(oid)) throw new Error("a full OID is required to list a tree");
  const output = runGitBuffer(cwd, ["ls-tree", "-r", "-z", oid]).toString("utf8");
  const entries = new Map<string, GitTreeEntry>();
  for (const record of output.split("\0")) {
    if (!record) continue;
    const match = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40,64})\t([\s\S]+)$/.exec(record);
    if (!match) throw new Error("unexpected git ls-tree output");
    entries.set(match[4]!, {
      mode: match[1]!,
      type: match[2] as GitTreeEntry["type"],
      oid: match[3]!,
      path: match[4]!,
    });
  }
  return entries;
}

export function readBlobBuffer(cwd: string, blobOid: string): Buffer {
  if (!isValidOid(blobOid)) throw new Error("a full blob OID is required");
  return runGitBuffer(cwd, ["cat-file", "blob", blobOid]);
}

export function readGitBlob(cwd: string, oid: string, path: string): string {
  if (!isValidOid(oid)) throw new Error("a full OID is required to read a blob");
  if (!path || path.startsWith("-")) throw new Error("invalid Git blob path");
  return runGit(cwd, ["show", `${oid}:${path}`]);
}
