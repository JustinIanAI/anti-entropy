import { matchGlob } from "../diff/classify.js";

export type SourceLanguage = "typescript" | "javascript" | "python";

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;

export function normalizeSourceLanguage(value: string): SourceLanguage {
  if (value === "python" || value === "py") return "python";
  if (value === "javascript" || value === "js" || value === "mjs" || value === "cjs") {
    return "javascript";
  }
  return "typescript";
}

export function normalizeTreePath(value: string): string {
  const parts = value.replaceAll("\\", "/").split("/");
  const result: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (result.length > 0 && result.at(-1) !== "..") result.pop();
      else result.push("..");
      continue;
    }
    result.push(part);
  }
  return result.join("/");
}

function expandBraces(pattern: string): string[] {
  const start = pattern.indexOf("{");
  if (start < 0) return [pattern];
  let depth = 0;
  let end = -1;
  for (let index = start; index < pattern.length; index += 1) {
    if (pattern[index] === "{") depth += 1;
    if (pattern[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  if (end < 0) return [pattern];

  const prefix = pattern.slice(0, start);
  const body = pattern.slice(start + 1, end);
  const suffix = pattern.slice(end + 1);
  const alternatives: string[] = [];
  let nested = 0;
  let segmentStart = 0;
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] === "{") nested += 1;
    if (body[index] === "}") nested -= 1;
    if (body[index] === "," && nested === 0) {
      alternatives.push(body.slice(segmentStart, index));
      segmentStart = index + 1;
    }
  }
  alternatives.push(body.slice(segmentStart));

  return alternatives.flatMap((alternative) =>
    expandBraces(`${prefix}${alternative}${suffix}`),
  );
}

export function matchArchitectureGlob(path: string, pattern: string): boolean {
  const normalizedPath = normalizeTreePath(path);
  return expandBraces(pattern).some((expanded) =>
    matchGlob(normalizedPath, normalizeTreePath(expanded)),
  );
}

function directoryName(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function candidatesForBase(base: string, treePaths: ReadonlySet<string>): string | null {
  const normalized = normalizeTreePath(base);
  const direct = treePaths.has(normalized) ? normalized : null;
  if (direct) return direct;

  const extensionMatch = /\.(?:m?[jt]sx?|cts)$/.exec(normalized);
  if (extensionMatch && /^\.[mc]?jsx?$/.test(extensionMatch[0])) {
    const withoutExtension = normalized.slice(0, -extensionMatch[0].length);
    for (const extension of [".ts", ".tsx", ".mts", ".cts"]) {
      const candidate = `${withoutExtension}${extension}`;
      if (treePaths.has(candidate)) return candidate;
    }
  }

  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = `${normalized}${extension}`;
    if (treePaths.has(candidate)) return candidate;
  }
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = `${normalized}/index${extension}`;
    if (treePaths.has(candidate)) return candidate;
  }
  return null;
}

export interface AliasResolution {
  matched: boolean;
  path: string | null;
}

export function resolvePathAlias(
  specifier: string,
  treePaths: readonly string[],
  pathAliases: Readonly<Record<string, readonly string[]>> = {},
): AliasResolution {
  const tree = new Set(treePaths.map(normalizeTreePath));
  for (const [pattern, targets] of Object.entries(pathAliases)) {
    const star = pattern.indexOf("*");
    let captured: string | null = null;
    if (star < 0) {
      if (pattern === specifier) captured = "";
    } else if (specifier.startsWith(pattern.slice(0, star)) && specifier.endsWith(pattern.slice(star + 1))) {
      captured = specifier.slice(star, specifier.length - pattern.slice(star + 1).length);
    }
    if (captured === null) continue;

    for (const target of targets) {
      const base = star < 0 ? target : target.replaceAll("*", captured);
      const resolved = candidatesForBase(base, tree);
      if (resolved) return { matched: true, path: resolved };
    }
    return { matched: true, path: null };
  }
  return { matched: false, path: null };
}

function resolvePythonImport(
  fromPath: string,
  specifier: string,
  tree: ReadonlySet<string>,
): string | null {
  const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
  if (dots === 0) return null;

  const remainder = specifier.slice(dots);
  const directories = directoryName(normalizeTreePath(fromPath)).split("/").filter(Boolean);
  const parents = dots - 1;
  if (parents > directories.length) return null;
  const packageParts = parents === 0 ? directories : directories.slice(0, -parents);
  const moduleParts = remainder ? remainder.split(".") : [];
  const base = [...packageParts, ...moduleParts].join("/");

  const direct = `${base}.py`;
  if (tree.has(direct)) return direct;
  const initialization = `${base}/__init__.py`;
  return tree.has(initialization) ? initialization : null;
}

export function resolveTreeImport(
  fromPath: string,
  specifier: string,
  language: SourceLanguage | string,
  treePaths: readonly string[],
  pathAliases?: Readonly<Record<string, readonly string[]>>,
): string | null {
  const normalizedLanguage = normalizeSourceLanguage(language);
  const tree = new Set(treePaths.map(normalizeTreePath));
  const alias = resolvePathAlias(specifier, treePaths, pathAliases);
  if (alias.matched) return alias.path;

  if (normalizedLanguage === "python") {
    return resolvePythonImport(fromPath, specifier, tree);
  }
  if (!specifier.startsWith(".")) {
    return normalizedLanguage === "typescript" || normalizedLanguage === "javascript"
      ? candidatesForBase(specifier, tree)
      : null;
  }
  const base = `${directoryName(normalizeTreePath(fromPath))}/${specifier}`;
  return candidatesForBase(base, tree);
}
