import { isValidOid } from "./oid.js";
import { runGit } from "./process.js";

export function resolveRemotePrHead(cwd: string, prNumber: number, remote = "origin"): string {
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error("PR number must be a positive integer");
  }
  if (!remote || remote.startsWith("-")) throw new Error("invalid Git remote");
  const output = runGit(cwd, [
    "ls-remote",
    "--refs",
    remote,
    `refs/pull/${prNumber}/head`,
  ]);
  const line = output.split("\n").find((entry) => entry.trim().length > 0);
  const oid = line?.split(/\s+/)[0] ?? "";
  if (!isValidOid(oid)) throw new Error(`remote PR head not found: #${prNumber}`);
  return oid;
}
