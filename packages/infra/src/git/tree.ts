import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { isValidOid } from "./oid.js";
import { runGit } from "./process.js";

function requireTreeOid(value: string): string {
  if (!isValidOid(value)) throw new Error(`git returned an invalid tree OID: ${value}`);
  return value;
}

function temporaryIndex(): { directory: string; indexFile: string; env: NodeJS.ProcessEnv } {
  const directory = mkdtempSync(join(tmpdir(), "seg-index-"));
  const indexFile = join(directory, "index");
  return { directory, indexFile, env: { GIT_INDEX_FILE: indexFile } };
}

function ordinaryIndexPath(cwd: string): string {
  const configured = process.env.GIT_INDEX_FILE;
  if (configured) return isAbsolute(configured) ? configured : resolve(cwd, configured);
  const output = runGit(cwd, ["rev-parse", "--git-path", "index"]);
  return isAbsolute(output) ? output : resolve(cwd, output);
}

export function createStagedTree(cwd: string): string {
  const { directory, indexFile, env } = temporaryIndex();
  try {
    const sourceIndex = ordinaryIndexPath(cwd);
    if (existsSync(sourceIndex)) {
      copyFileSync(sourceIndex, indexFile);
    } else {
      runGit(cwd, ["read-tree", "--empty"], env);
    }
    return requireTreeOid(runGit(cwd, ["write-tree"], env));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function createWorktreeTree(cwd: string): string {
  const { directory, env } = temporaryIndex();
  try {
    runGit(cwd, ["read-tree", "HEAD"], env);
    runGit(cwd, ["add", "-A"], env);
    return requireTreeOid(runGit(cwd, ["write-tree"], env));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
