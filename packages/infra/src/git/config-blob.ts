import { isValidOid } from "./oid.js";
import { runGit, runGitBuffer, runGitBufferWithInput } from "./process.js";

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

export function readBlobBuffersBatch(cwd: string, blobOids: readonly string[]): Map<string, Buffer> {
  const unique = [...new Set(blobOids)];
  if (unique.length === 0) return new Map();
  for (const oid of unique) {
    if (!isValidOid(oid)) throw new Error("a full blob OID is required");
  }
  const result = new Map<string, Buffer>();
  let output: Buffer;
  try {
    output = runGitBufferWithInput(cwd, ["cat-file", "--batch"], `${unique.join("\n")}\n`);
  } catch {
    for (const oid of unique) {
      try { result.set(oid, readBlobBuffer(cwd, oid)); } catch { /* caller falls back */ }
    }
    return result;
  }
  let offset = 0;
  for (const expectedOid of unique) {
    const newline = output.indexOf(0x0a, offset);
    if (newline === -1) break;
    const header = output.subarray(offset, newline).toString("utf8");
    offset = newline + 1;
    const parts = header.split(" ");
    if (parts.length === 2 && parts[1] === "missing") continue;
    if (parts.length < 3) break;
    const size = Number(parts[2]);
    if (!Number.isFinite(size) || size < 0 || offset + size > output.length) break;
    if (parts[0] === expectedOid && parts[1] === "blob") {
      result.set(expectedOid, output.subarray(offset, offset + size));
    }
    offset += size + 1;
  }
  return result;
}

export function readGitBlob(cwd: string, oid: string, path: string): string {
  if (!isValidOid(oid)) throw new Error("a full OID is required to read a blob");
  if (!path || path.startsWith("-")) throw new Error("invalid Git blob path");
  return runGit(cwd, ["show", `${oid}:${path}`]);
}
