import type { AstNode, LevelBTarget } from "@seg/core";
import { matchArchitectureGlob, resolveTreeImport } from "@seg/core";
import { languageForPath } from "./level-b-ast.js";
import { extractTypeScript } from "./level-b-extract-ts.js";
import { extractPython } from "./level-b-extract-python.js";
import type {
  AnalyzeLevelBInput, LevelBFile, LevelBReference, LevelBUnresolved,
} from "./level-b-types.js";

interface ExportTarget { path: string; name: string }
type ExportResolution = ExportTarget | "ambiguous" | "unresolved" | undefined;

export async function analyzeLevelBSourceTree(input: AnalyzeLevelBInput): Promise<{
  references: LevelBReference[];
  unresolved: LevelBUnresolved[];
  files: LevelBFile[];
}> {
  const files: LevelBFile[] = [];
  const unresolved: LevelBUnresolved[] = [];
  for (const source of input.sources) {
    const language = languageForPath(source.path);
    if (!language) continue;
    try {
      const parsed = await input.oracle.parse({ path: source.path, source: source.source, ...(source.oid ? { oid: source.oid } : {}) });
      const file = extract(parsed.root, source.path, source.source, language, source.oid);
      files.push(file);
      unresolved.push(...file.unresolved);
    } catch {
      unresolved.push({ path: source.path, code: "parser_unavailable" });
    }
  }
  const paths = new Set(files.map((file) => file.path));
  const byPath = new Map(files.map((file) => [file.path, file]));
  const resolveModule = (from: string, specifier: string | undefined): string | undefined => {
    if (!specifier) return undefined;
    const resolved = resolveTreeImport(from, specifier, files.find((file) => file.path === from)?.language === "python" ? "python" : "typescript", [...paths], input.pathAliases);
    if (resolved) return resolved;
    if (specifier.endsWith(".py") || (!specifier.startsWith(".") && !specifier.startsWith("/"))) {
      const dotted = specifier.replace(/\.py$/, "").split(".").join("/");
      for (const candidate of [`${dotted}.py`, `${dotted}/__init__.py`]) if (paths.has(candidate)) return candidate;
    }
    return undefined;
  };
  const couldBeInternal = (specifier: string): boolean => specifier.startsWith(".")
    || specifier.startsWith("/")
    || Object.keys(input.pathAliases ?? {}).some((pattern) => matchArchitectureGlob(pattern, specifier))
    || [...paths].some((path) => path.startsWith(`${specifier.split(/[./]/)[0]}/`));
  const targetPaths = normalizeTargets(input.targets ?? [], files, unresolved);
  const references: LevelBReference[] = [];
  for (const target of targetPaths) {
    const targetId = `${target.path ?? "*"}#${target.symbol}`;
    for (const file of files) {
      for (const raw of file.references) {
        const found = resolveRaw(raw, file, byPath, resolveModule, couldBeInternal);
        if (found === "ambiguous" || found === "unresolved") {
          unresolved.push({
            path: file.path,
            code: found === "ambiguous" ? "ambiguous_reexport" : "unresolved_import",
            line: raw.line,
            target_id: targetId,
          });
          continue;
        }
        if (!found) continue;
        const candidates = Array.isArray(found) ? found : [found];
        for (const candidate of candidates) {
          if (!matchesTarget(candidate, target)) continue;
          references.push({
            target_id: targetId, symbol: target.symbol, local_symbol: raw.name,
            path: file.path, line: raw.line, blob_oid: file.oid,
            resolved_target: `${candidate.path}#${candidate.name}`,
          });
        }
      }
    }
  }
  return { references: dedupeReferences(references), unresolved: dedupeUnresolved(unresolved), files };
}

function extract(
  root: AstNode,
  path: string,
  source: string,
  language: "typescript" | "javascript" | "python",
  oid?: string,
): LevelBFile {
  if (language === "python") return extractPython(path, source, root, oid);
  return extractTypeScript(path, source, root, language, oid);
}

function normalizeTargets(targets: readonly LevelBTarget[], files: LevelBFile[], unresolved: LevelBUnresolved[]): LevelBTarget[] {
  return targets.map((target) => {
    const explicit = target.path ?? target.canonical_paths?.[0];
    if (explicit) return { ...target, path: explicit };
    const matches = new Set(files.flatMap((file) => file.definitions.some((definition) => definition.name === target.symbol) ? [file.path] : []));
    if (matches.size === 1) return { ...target, path: [...matches][0] };
    unresolved.push({ path: "*", code: matches.size > 1 ? "ambiguous_target" : "unresolved_target" });
    return target;
  });
}

function matchesTarget(candidate: ExportTarget, target: LevelBTarget): boolean {
  const names = [candidate.name, candidate.name.split(".").pop() ?? candidate.name];
  if (!names.includes(target.symbol) && !names.includes(target.symbol.split(".").pop() ?? target.symbol)) return false;
  if (!target.path && !target.canonical_paths?.length) return true;
  const patterns = [target.path, ...(target.canonical_paths ?? [])].filter((item): item is string => Boolean(item));
  return patterns.some((pattern) => pattern === candidate.path || matchArchitectureGlob(pattern, candidate.path));
}

function resolveRaw(
  raw: LevelBFile["references"][number],
  file: LevelBFile,
  byPath: Map<string, LevelBFile>,
  resolveModule: (from: string, specifier?: string) => string | undefined,
  couldBeInternal: (specifier: string) => boolean,
): ExportResolution | ExportTarget[] {
  const follow = (path: string, name: string, seen = new Set<string>()): ExportResolution => {
    const key = `${path}#${name}`;
    if (seen.has(key)) return "ambiguous";
    seen.add(key);
    const current = byPath.get(path);
    if (!current) return undefined;
    const direct = current.exports.find((entry) => entry.name === name && !entry.star);
    if (direct) {
      if (direct.module) {
        const module = resolveModule(path, direct.module);
        if (!module) return couldBeInternal(direct.module) ? "unresolved" : undefined;
        const reexported = follow(module, direct.imported ?? name, seen);
        return reexported;
      }
      return { path, name: direct.local ?? name };
    }
    if (current.definitions.some((definition) => definition.name === name)) return { path, name };
    const starred = current.exports.filter((entry) => entry.star && entry.module);
    if (starred.length > 0) {
      const found = new Map<string, ExportTarget>();
      let unresolvedStar = false;
      for (const entry of starred) {
        const module = resolveModule(path, entry.module);
        if (!module) {
          if (entry.module && couldBeInternal(entry.module)) unresolvedStar = true;
          continue;
        }
        const result = follow(module, name, new Set(seen));
        if (result === "ambiguous") return "ambiguous";
        if (result === "unresolved") unresolvedStar = true;
        if (result && result !== "unresolved") found.set(`${result.path}#${result.name}`, result);
      }
      if (unresolvedStar) return "unresolved";
      if (found.size === 1) return [...found.values()][0];
      if (found.size > 1) return "ambiguous";
    }
    return { path, name };
  };

  if (raw.module) {
    const module = resolveModule(file.path, raw.module);
    return module ? follow(module, raw.imported ?? raw.name) : couldBeInternal(raw.module) ? "unresolved" : undefined;
  }
  if (raw.receiver) {
    const local = raw.receiver.split(".")[0];
    const binding = file.bindings.find((entry) => entry.local === local);
    if (!binding?.module) return undefined;
    if (file.language === "python" && raw.receiver === binding.local && binding.imported !== "*") {
      const join = binding.module.endsWith(".") ? "" : ".";
      const submodule = resolveModule(file.path, `${binding.module}${join}${binding.imported}`);
      if (submodule) return follow(submodule, raw.name);
    }
    const module = resolveModule(file.path, binding.module);
    if (!module) return couldBeInternal(binding.module) ? "unresolved" : undefined;
    if (binding.imported === "*") return follow(module, raw.name);
    const base = follow(module, binding.imported);
    if (base && base !== "ambiguous" && base !== "unresolved") return { path: base.path, name: `${base.name}.${raw.name}` };
    return base;
  }
  if (raw.local) {
    const binding = file.bindings.find((entry) => entry.local === raw.local);
    if (binding?.module) {
      const module = resolveModule(file.path, binding.module);
      return module ? follow(module, binding.imported) : couldBeInternal(binding.module) ? "unresolved" : undefined;
    }
    const stars = file.bindings.filter((entry) => entry.star && entry.local === "*" && entry.module);
    if (stars.length > 0) {
      const candidates: ExportTarget[] = [];
      let unresolvedStar = false;
      for (const star of stars) {
        if (!star.module) continue;
        const specifier = star.module;
        const module = resolveModule(file.path, specifier);
        if (!module) {
          if (couldBeInternal(specifier)) unresolvedStar = true;
          continue;
        }
        const current = byPath.get(module);
        if (current?.all && !current.all.includes(raw.name)) continue;
        const result = follow(module, raw.name);
        if (result === "ambiguous") return "ambiguous";
        if (result === "unresolved") unresolvedStar = true;
        if (result && result !== "unresolved") candidates.push(result);
      }
      if (unresolvedStar) return "unresolved";
      if (candidates.length > 0) return candidates;
    }
    return { path: file.path, name: raw.name };
  }
  return undefined;
}

function dedupeReferences(items: LevelBReference[]): LevelBReference[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.target_id}|${item.path}|${item.line}|${item.resolved_target}|${item.local_symbol}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeUnresolved(items: LevelBUnresolved[]): LevelBUnresolved[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.path}|${item.code}|${item.line ?? 0}|${item.target_id ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
