import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function sandbox(): string {
  const directory = mkdtempSync(join(tmpdir(), "seg-plugin-"));
  directories.push(directory);
  return directory;
}

function run(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [tsxCli, "--conditions", "development", cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function documentedSkills(): Array<{ name: string; body: string; descriptionBytes: number; bytes: number }> {
  const markdown = readFileSync(resolve(root, "docs/design/04-seg-contracts-and-schemas-v1.0.md"), "utf8");
  const blocks = [...markdown.matchAll(/#### `skills\/([^/`]+)\/SKILL\.md`[^\n]*\n```markdown\n([\s\S]*?)\n```/g)];
  return blocks.map((match) => {
    const body = `${match[2]}\n`;
    const description = body.match(/^description: (.*)$/m)![1]!;
    return {
      name: match[1]!,
      body,
      descriptionBytes: Buffer.byteLength(description, "utf8"),
      bytes: Buffer.byteLength(body, "utf8"),
    };
  });
}

describe("generated skill assets and local plugin install", () => {
  it("matches the three 04 templates and locks exact byte budgets", () => {
    const skills = documentedSkills();
    expect(skills.map((skill) => skill.name)).toEqual(["seg-preflight", "seg-dev-guard", "seg-review-lens"]);
    expect(skills.map((skill) => skill.descriptionBytes)).toEqual([100, 91, 102]);
    expect(skills.reduce((sum, skill) => sum + skill.descriptionBytes, 0)).toBe(293);
    expect(skills.reduce((sum, skill) => sum + skill.bytes, 0)).toBe(1104);
    for (const skill of skills) {
      expect(skill.bytes).toBeLessThanOrEqual(400);
      const file = resolve(root, "skills", skill.name, "SKILL.md");
      expect(readFileSync(file, "utf8")).toBe(skill.body);
    }

    const check = spawnSync("npm", ["run", "skills:check"], { cwd: root, encoding: "utf8" });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  });

  it.each(["claude", "codex", "antigravity", "cursor", "generic"] as const)(
    "supports the documented %s host with the same explicit target contract",
    (host) => {
      const cwd = sandbox();
      const target = join(cwd, `target-${host}`);
      const result = run(["plugin", "install", "--host", host, "--target", target], cwd);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ host, status: "installed", changed: true });
      for (const skill of documentedSkills()) {
        expect(readFileSync(join(target, "skills", skill.name, "SKILL.md"), "utf8")).toBe(skill.body);
      }
    },
  );

  it("installs local skills idempotently into an explicit target without network access", () => {
    const cwd = sandbox();
    const target = join(cwd, "explicit-target");
    const first = run(["plugin", "install", "--host", "generic", "--target", target], cwd);
    expect(first.status, first.stderr).toBe(0);
    const installed = JSON.parse(first.stdout);
    expect(installed).toMatchObject({ schema_version: "seg_plugin_install_v1", status: "installed" });
    expect(installed.skills).toHaveLength(3);

    for (const skill of documentedSkills()) {
      expect(readFileSync(join(target, "skills", skill.name, "SKILL.md"), "utf8")).toBe(skill.body);
    }
    const before = documentedSkills().map((skill) => statSync(join(target, "skills", skill.name, "SKILL.md")).mtimeMs);
    const second = run(["plugin", "install", "--host", "generic", "--target", target], cwd);
    expect(second.status, second.stderr).toBe(0);
    expect(JSON.parse(second.stdout).changed).toBe(false);
    const after = documentedSkills().map((skill) => statSync(join(target, "skills", skill.name, "SKILL.md")).mtimeMs);
    expect(after).toEqual(before);
  });
});

describe("managed Git hooks", () => {
  it("installs once, preserves user content and mode, and never blocks on seg failure", () => {
    const cwd = sandbox();
    const home = join(cwd, "home");
    const target = join(cwd, "plugin-target");
    mkdirSync(home);
    const init = spawnSync("git", ["init", "-q"], { cwd, encoding: "utf8" });
    expect(init.status, init.stderr).toBe(0);
    const hook = join(cwd, ".git", "hooks", "pre-commit");
    mkdirSync(join(cwd, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nset -e\necho user-hook-ran\n", { mode: 0o751 });
    chmodSync(hook, 0o751);

    const installed = run([
      "plugin", "install", "--target", target, "--with-git-hooks", "--format", "json",
    ], cwd, { HOME: home });
    expect(installed.status, installed.stderr).toBe(0);
    expect(JSON.parse(installed.stdout).hooks).toContain(".git/hooks/pre-commit");
    const first = readFileSync(hook, "utf8");
    expect(first).toContain("echo user-hook-ran");
    expect(first.match(/BEGIN SEG MANAGED HOOK/g)).toHaveLength(1);
    expect(statSync(hook).mode & 0o777).toBe(0o751);

    const repeated = run(["plugin", "install", "--target", target, "--with-git-hooks"], cwd, { HOME: home });
    expect(repeated.status, repeated.stderr).toBe(0);
    expect(readFileSync(hook, "utf8")).toBe(first);

    const bin = join(cwd, "fake-bin");
    mkdirSync(bin);
    const seg = join(bin, "seg");
    writeFileSync(seg, "#!/bin/sh\nexit 73\n", { mode: 0o755 });
    chmodSync(seg, 0o755);
    const execution = spawnSync("/bin/sh", [hook], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
    });
    expect(execution.status, execution.stderr).toBe(0);
    expect(execution.stdout).toContain("user-hook-ran");
    expect(existsSync(join(cwd, ".git", "hooks", "pre-commit"))).toBe(true);
  });
});
