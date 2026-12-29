import { runGitBuffer } from "./process.js";

export function diffNumstat(cwd: string, oldOid: string, newOid?: string): Buffer {
  for (const revision of [oldOid, newOid]) {
    if (revision?.startsWith("-")) throw new Error("Git revisions must not start with a dash");
  }
  const args = ["diff", "--numstat", "-z", "-M", oldOid];
  if (newOid !== undefined) args.push(newOid);
  return runGitBuffer(cwd, args);
}
