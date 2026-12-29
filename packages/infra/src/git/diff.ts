import { runGitBuffer } from "./process.js";

function diffArgs(kind: "--numstat" | "--name-status", oldOid: string, newOid?: string): string[] {
  for (const revision of [oldOid, newOid]) {
    if (revision?.startsWith("-")) throw new Error("Git revisions must not start with a dash");
  }
  const args = ["diff", kind, "-z", "-M", oldOid];
  if (newOid !== undefined) args.push(newOid);
  return args;
}

export function diffNumstat(cwd: string, oldOid: string, newOid?: string): Buffer {
  return runGitBuffer(cwd, diffArgs("--numstat", oldOid, newOid));
}

export function diffNameStatus(cwd: string, oldOid: string, newOid?: string): Buffer {
  return runGitBuffer(cwd, diffArgs("--name-status", oldOid, newOid));
}
