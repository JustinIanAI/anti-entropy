import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "@seg/infra";

const ARCHITECTURE = `schema_version: seg_architecture_v1
project:
  id: seg/self-test
layers:
  - id: domain
    paths: ["src/domain/**"]
  - id: security
    paths: ["tests/security/**"]
    never_cut: true
`;
const CAPABILITIES = "schema_version: seg_capabilities_v1\ncapabilities: []\n";
const BUDGETS = "schema_version: seg_budgets_v1\nscope_drift_alert:\n  max_commits_per_pr: 12\n";
const AUTH_TEST = `it("checks permissions", () => {
  expect(canAccess(user, "read")).toBe(true);
  expect(canAccess(user, "delete")).toBe(false);
});
`;

export interface SelfTestRepo {
  cwd: string;
  base: string;
  head: () => string;
  commit: (message: string) => string;
  write: (path: string, content: string) => void;
  cleanup: () => void;
}

export function createSelfTestRepo(withAuthTest = false): SelfTestRepo {
  const root = mkdtempSync(join(tmpdir(), "seg-self-test-"));
  const cwd = join(root, "repo");
  mkdirSync(cwd, { recursive: true });
  const git = (args: string[]) => runGit(cwd, args, {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "SEG Self Test",
    GIT_AUTHOR_EMAIL: "seg@example.invalid",
    GIT_COMMITTER_NAME: "SEG Self Test",
    GIT_COMMITTER_EMAIL: "seg@example.invalid",
  });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "SEG Self Test"]);
  git(["config", "user.email", "seg@example.invalid"]);
  const write = (path: string, content: string) => {
    const destination = join(cwd, path);
    mkdirSync(join(destination, ".."), { recursive: true });
    writeFileSync(destination, content);
  };
  write(".seg/architecture.yaml", ARCHITECTURE);
  write(".seg/capabilities.yaml", CAPABILITIES);
  write(".seg/budgets.yaml", BUDGETS);
  write("README.md", "self-test\n");
  if (withAuthTest) write("tests/security/auth.test.ts", AUTH_TEST);
  const commit = (message: string) => {
    git(["add", "-A"]);
    git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };
  const base = commit("base");
  return {
    cwd,
    base,
    head: () => git(["rev-parse", "HEAD"]),
    commit,
    write,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function replaceArchitectureWithSymlink(repo: SelfTestRepo): void {
  const outside = join(repo.cwd, "..", "outside-architecture.yaml");
  writeFileSync(outside, ARCHITECTURE);
  rmSync(join(repo.cwd, ".seg/architecture.yaml"), { force: true });
  symlinkSync(outside, join(repo.cwd, ".seg/architecture.yaml"));
}

export function weakenedAuthTest(): string {
  return `it("checks permissions", () => {
  expect(canAccess(user, "read")).toBe(true);
});
`;
}
