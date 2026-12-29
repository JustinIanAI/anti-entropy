import { extractSourceCalls, isCodeMatch, maskCommentsAndStrings, sourceLine } from "./source-lexer.js";
import {
  normalizeSourceLanguage,
  resolvePathAlias,
  resolveTreeImport,
  type SourceLanguage,
} from "./paths.js";

export interface DependencyFact {
  specifier: string;
  resolvedPath?: string;
  kind: "esm" | "type" | "export" | "cjs" | "dynamic" | "python";
  external: boolean;
  line: number;
}

export interface SourceSinkFact {
  text: string;
  line: number;
}

export interface SourceFacts {
  path: string;
  language: SourceLanguage;
  dependencies: DependencyFact[];
  sinks: SourceSinkFact[];
  issues: string[];
}

export interface ExtractSourceOptions {
  treePaths: readonly string[];
  pathAliases?: Readonly<Record<string, readonly string[]>>;
  language?: SourceLanguage | string;
}

interface PendingDependency {
  index: number;
  order: number;
  dependency: DependencyFact;
  issue?: string;
}

function aliasLike(specifier: string): boolean {
  return specifier.startsWith("@/") || specifier.startsWith("~/");
}

export function extractSourceFacts(
  path: string,
  source: string,
  options: ExtractSourceOptions,
): SourceFacts {
  const language = options.language
    ? normalizeSourceLanguage(options.language)
    : path.endsWith(".py") ? "python" : path.endsWith(".js") || path.endsWith(".mjs") || path.endsWith(".cjs")
      ? "javascript"
      : "typescript";
  const masked = maskCommentsAndStrings(source, language);
  const pending: PendingDependency[] = [];
  let order = 0;

  const add = (index: number, specifier: string, kind: DependencyFact["kind"]) => {
    const alias = resolvePathAlias(specifier, options.treePaths, options.pathAliases);
    const resolvedPath = resolveTreeImport(
      path,
      specifier,
      language,
      options.treePaths,
      options.pathAliases,
    ) ?? undefined;
    const relative = specifier.startsWith(".");
    const external = !resolvedPath && !relative && !alias.matched && !aliasLike(specifier);
    const dependency: DependencyFact = {
      specifier,
      kind,
      external,
      line: sourceLine(source, index),
      resolvedPath,
    };
    let issue: string | undefined;
    if (!resolvedPath && relative) issue = `unresolved_relative_import:${path}:${specifier}`;
    else if (!resolvedPath && (alias.matched || aliasLike(specifier))) {
      issue = `unresolved_alias:${path}:${specifier}`;
    }
    pending.push({ index, order, dependency, ...(issue ? { issue } : {}) });
    order += 1;
  };

  if (language === "python") {
    const importPattern = /^[ \t]*import[ \t]+([\w.]+(?:[ \t]*,[ \t]*[\w.]+)*)/gm;
    const fromPattern = /^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import\b/gm;
    for (const pattern of [importPattern, fromPattern]) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source)) !== null) {
        if (!isCodeMatch(masked, match)) continue;
        const specifiers = match[1]!.split(",").map((value) => value.trim());
        for (const specifier of specifiers) add(match.index, specifier, "python");
      }
    }
  } else {
    const patterns: Array<{ pattern: RegExp; kind: "esm" | "type" | "export" | "cjs" }> = [
      {
        pattern: /\bimport\s+(type\s+)?(?:[\w$*{}\s,]+?\s+from\s*)?["']([^"']+)["']/g,
        kind: "esm",
      },
      {
        pattern: /\bexport\s+(type\s+)?(?:\*|\{[^}]*\})\s+from\s*["']([^"']+)["']/g,
        kind: "export",
      },
      { pattern: /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g, kind: "cjs" },
    ];

    for (const { pattern, kind } of patterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source)) !== null) {
        if (!isCodeMatch(masked, match)) continue;
        const typeOnly = kind !== "cjs" && match[1]?.includes("type");
        const specifier = kind === "cjs" ? match[1]! : match[2]!;
        add(match.index, specifier, typeOnly ? "type" : kind);
      }
    }

    const dynamicPattern = /\bimport\s*\(\s*([^()]*?)\s*\)/g;
    let dynamic: RegExpExecArray | null;
    while ((dynamic = dynamicPattern.exec(source)) !== null) {
      if (!isCodeMatch(masked, dynamic)) continue;
      const expression = dynamic[1]!.trim();
      const literal = /^["']([^"']+)["']$/.exec(expression);
      if (literal) {
        add(dynamic.index, literal[1]!, "dynamic");
        pending[pending.length - 1]!.issue = `dynamic_import:${path}:${expression}`;
        continue;
      }
      pending.push({
        index: dynamic.index,
        order,
        dependency: {
          specifier: expression,
          kind: "dynamic",
          external: false,
          line: sourceLine(source, dynamic.index),
        },
        issue: `dynamic_import:${path}:${expression}`,
      });
      order += 1;
    }
  }

  pending.sort((left, right) => left.index - right.index || left.order - right.order);
  const issues = [...new Set(pending.flatMap((item) => item.issue ? [item.issue] : []))];
  const calls = extractSourceCalls(source, language);

  return {
    path,
    language,
    dependencies: pending.map((item) => item.dependency),
    sinks: calls.map(({ text, line }) => ({ text, line })),
    issues,
  };
}
