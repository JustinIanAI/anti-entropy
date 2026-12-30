import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runGit } from "@seg/infra";
import type { ParsedCli } from "./cli-options.js";
import { UsageError } from "./cli-options.js";

const BEGIN = "# >>> BEGIN SEG MANAGED HOOK >>>";
const END = "# <<< END SEG MANAGED HOOK <<<";
const BLOCK = `${BEGIN}
if command -v seg >/dev/null 2>&1; then
  seg check --target staged --format json >/dev/null 2>&1 || true
fi
${END}`;

function skillAssets(): Array<{ name: string; body: string }> {
  const packagedRoot = fileURLToPath(new URL("../../skills/", import.meta.url));
  const root = existsSync(packagedRoot)
    ? packagedRoot
    : fileURLToPath(new URL("../../../../skills/", import.meta.url));
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      body: readFileSync(join(root, entry.name, "SKILL.md"), "utf8"),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function installHook(cwd: string): string {
  const gitDir = runGit(cwd, ["rev-parse", "--git-dir"]);
  const absoluteGitDir = isAbsolute(gitDir) ? gitDir : resolve(cwd, gitDir);
  const path = join(absoluteGitDir, "hooks", "pre-commit");
  mkdirSync(dirname(path), { recursive: true });
  const existed = existsSync(path);
  const previous = existed ? readFileSync(path, "utf8") : "#!/bin/sh\n";
  const pattern = new RegExp(`${BEGIN}[\\s\\S]*?${END}\\n?`, "g");
  const withoutManaged = previous.replace(pattern, "").replace(/\n*$/, "\n");
  const next = `${withoutManaged}\n${BLOCK}\n`;
  if (previous !== next) writeFileSync(path, next, existed ? undefined : { mode: 0o755 });
  if (!existed) chmodSync(path, 0o755);
  return relative(cwd, path) || path;
}

export function runPluginInstall(parsed: ParsedCli): {
  schema_version: string;
  status: string;
  host: string;
  target: string;
  skills: string[];
  changed: boolean;
  hooks: string[];
} {
  const values = parsed.values;
  if (!values.target) throw new UsageError("plugin install requires --target <directory>");
  const host = values.host ?? "generic";
  if (!["generic", "claude", "codex", "antigravity", "cursor"].includes(host)) {
    throw new UsageError(`unsupported --host: ${host}`);
  }
  const cwd = values.cwd ?? process.cwd();
  const target = resolve(cwd, values.target);
  const installed: string[] = [];
  let changed = false;
  for (const asset of skillAssets()) {
    const path = join(target, "skills", asset.name, "SKILL.md");
    const current = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (current !== asset.body) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, asset.body);
      changed = true;
    }
    installed.push(`skills/${asset.name}/SKILL.md`);
  }
  const hooks = values["with-git-hooks"] ? [installHook(cwd)] : [];
  return {
    schema_version: "seg_plugin_install_v1",
    status: "installed",
    host,
    target,
    skills: installed,
    changed,
    hooks,
  };
}
