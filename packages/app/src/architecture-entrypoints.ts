import { matchArchitectureGlob, normalizeTreePath } from "@seg/core";
import type { GitTreeEntry } from "@seg/infra";

export const SOURCE_PATH_PATTERN = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/;

export function isArchitectureSourcePath(path: string): boolean {
  return SOURCE_PATH_PATTERN.test(path);
}

export interface EntrypointDiscovery {
  entrypoints: string[];
  emptyGlobs: string[];
}

function packageBinPaths(packageJson: unknown): string[] {
  if (!packageJson || typeof packageJson !== "object") return [];
  const bin = (packageJson as Record<string, unknown>).bin;
  if (typeof bin === "string") return [bin];
  if (!bin || typeof bin !== "object" || Array.isArray(bin)) return [];
  return Object.values(bin).filter((value): value is string => typeof value === "string");
}

function pythonScriptPaths(pyproject: string | undefined): string[] {
  if (!pyproject) return [];
  const paths: string[] = [];
  let active = false;
  for (const line of pyproject.split("\n")) {
    const section = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (section) {
      active = section[1] === "project.scripts" || section[1] === "tool.poetry.scripts";
      continue;
    }
    if (!active) continue;
    const script = /^\s*[A-Za-z0-9_.-]+\s*=\s*["']([^"']+)["']\s*$/.exec(line);
    const module = script?.[1]?.split(":")[0];
    if (module) paths.push(module.replaceAll(".", "/"));
  }
  return paths;
}

export function discoverEntrypoints(
  entries: ReadonlyMap<string, GitTreeEntry>,
  sources: ReadonlyMap<string, string>,
  coverageGlobs: readonly string[],
  packageJson?: unknown,
  pyproject?: string,
): EntrypointDiscovery {
  const entrypoints = new Set<string>();
  const emptyGlobs: string[] = [];
  const add = (value: string) => {
    const path = normalizeTreePath(value);
    if (!path.startsWith("../") && entries.get(path)?.type === "blob") entrypoints.add(path);
  };

  for (const glob of coverageGlobs) {
    let matches = 0;
    for (const path of entries.keys()) {
      if (!matchArchitectureGlob(path, glob)) continue;
      matches += 1;
      add(path);
    }
    if (matches === 0) emptyGlobs.push(glob);
  }

  for (const path of packageBinPaths(packageJson)) add(path);
  for (const base of pythonScriptPaths(pyproject)) {
    add(`${base}.py`);
    add(`${base}/__init__.py`);
  }

  for (const [path, entry] of entries) {
    if (entry.type !== "blob") continue;
    const source = sources.get(path);
    const executable = entry.mode === "100755";
    const shebang = source?.startsWith("#!") === true;
    const pythonMain = source
      ? /^[ \t]*if\s+__name__\s*==\s*["']__main__["']\s*:/m.test(source)
      : false;
    const inExecutableDirectory = path.startsWith("bin/") || path.startsWith("scripts/");
    if (executable || shebang || pythonMain || (inExecutableDirectory && isArchitectureSourcePath(path))) {
      add(path);
    }
  }

  return { entrypoints: [...entrypoints].sort(), emptyGlobs };
}
