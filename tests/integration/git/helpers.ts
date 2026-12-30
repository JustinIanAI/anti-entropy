import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

export const projectRoot = resolve(import.meta.dirname, "../../..");
const directories: string[] = [];

export function cleanupSandboxes(): void {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
}

export function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "SEG Test",
      GIT_AUTHOR_EMAIL: "seg@example.invalid",
      GIT_COMMITTER_NAME: "SEG Test",
      GIT_COMMITTER_EMAIL: "seg@example.invalid",
    },
  }).trimEnd();
}

function directoryState(directory: string): Record<string, string> | null {
  if (!existsSync(directory)) return null;
  const files: Record<string, string> = {};
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (entry.isFile()) {
        files[relative(directory, absolute)] = createHash("sha256")
          .update(readFileSync(absolute))
          .digest("hex");
      } else {
        files[relative(directory, absolute)] = entry.isSymbolicLink() ? "symlink" : "non-file";
      }
    }
  };
  visit(directory);
  return files;
}

export function snapshotSegState(cwd: string) {
  const commonDir = resolve(cwd, git(cwd, ["rev-parse", "--git-common-dir"]));
  return {
    commonSeg: directoryState(join(commonDir, "seg")),
    trustedSeg: directoryState(join(cwd, ".seg")),
  };
}

export function configFiles(maxCommits = 12): Record<string, string> {
  return {
    "architecture.yaml": `schema_version: seg_architecture_v1
project:
  id: acme/widgets
layers:
  - id: domain
    paths: ["src/domain/**"]
`,
    "capabilities.yaml": `schema_version: seg_capabilities_v1
capabilities: []
`,
    "budgets.yaml": `schema_version: seg_budgets_v1
scope_drift_alert:
  max_commits_per_pr: ${maxCommits}
`,
  };
}

export class GitSandbox {
  readonly root: string;
  readonly cwd: string;
  readonly outside: string;

  constructor(withConfig = true) {
    this.root = mkdtempSync(join(tmpdir(), "seg-t04-"));
    directories.push(this.root);
    this.cwd = join(this.root, "repo");
    this.outside = join(this.root, "outside");
    mkdirSync(this.cwd, { recursive: true });
    mkdirSync(this.outside, { recursive: true });
    git(this.cwd, ["init", "-q", "-b", "main"]);
    git(this.cwd, ["config", "user.name", "SEG Test"]);
    git(this.cwd, ["config", "user.email", "seg@example.invalid"]);
    this.write("README.md", "base\n");
    if (withConfig) this.writeConfig();
    this.commitAll("base");
  }

  path(...parts: string[]): string {
    return join(this.cwd, ...parts);
  }

  write(relativePath: string, content: string): void {
    const destination = this.path(relativePath);
    mkdirSync(join(destination, ".."), { recursive: true });
    writeFileSync(destination, content);
  }

  writeConfig(maxCommits = 12): void {
    for (const [name, content] of Object.entries(configFiles(maxCommits))) {
      this.write(`.seg/${name}`, content);
    }
  }

  commitAll(message: string): string {
    git(this.cwd, ["add", "-A"]);
    git(this.cwd, ["commit", "-q", "-m", message]);
    return this.head();
  }

  head(): string {
    return git(this.cwd, ["rev-parse", "HEAD"]);
  }

  readArchitectureWithUnknownVersion(): string {
    return configFiles()["architecture.yaml"]!.replace("seg_architecture_v1", "seg_unknown_v9");
  }

  removeSeg(): void {
    rmSync(this.path(".seg"), { recursive: true, force: true });
  }

  replaceSegWithSymlink(): void {
    this.writeOutsideConfig();
    rmSync(this.path(".seg"), { recursive: true, force: true });
    symlinkSync(this.outside, this.path(".seg"));
  }

  replaceConfigWithSymlink(name = "architecture.yaml"): void {
    this.writeOutsideConfig();
    rmSync(this.path(".seg", name), { force: true });
    symlinkSync(join(this.outside, name), this.path(".seg", name));
  }

  private writeOutsideConfig(): void {
    for (const [name, content] of Object.entries(configFiles())) {
      writeFileSync(join(this.outside, name), content);
    }
  }
}
