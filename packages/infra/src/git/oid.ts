import { runGit } from "./process.js";

const FULL_OID = /^[0-9a-f]{40,64}$/;

export function isValidOid(value: string): boolean {
  return FULL_OID.test(value);
}

export function resolveCommitOid(cwd: string, revision: string): string {
  if (!revision || revision.startsWith("-")) {
    throw new Error("a non-empty revision without a leading dash is required");
  }
  const oid = runGit(cwd, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`]);
  if (!isValidOid(oid)) throw new Error(`git returned an invalid commit OID for ${revision}`);
  return oid;
}

export function resolveHeadOid(cwd: string): string {
  return resolveCommitOid(cwd, "HEAD");
}

export function resolveMergeBase(cwd: string, left: string, right: string): string {
  const leftOid = resolveCommitOid(cwd, left);
  const rightOid = resolveCommitOid(cwd, right);
  const oid = runGit(cwd, ["merge-base", leftOid, rightOid]);
  if (!isValidOid(oid)) throw new Error("git returned an invalid merge-base OID");
  return oid;
}
