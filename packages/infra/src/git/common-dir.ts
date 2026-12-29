import { execFileSync } from "node:child_process";
import { isAbsolute, resolve } from "node:path";

export function resolveGitCommonDir(cwd: string): string {
  const output = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!output) throw new Error("git rev-parse returned an empty common dir");
  return isAbsolute(output) ? output : resolve(cwd, output);
}
