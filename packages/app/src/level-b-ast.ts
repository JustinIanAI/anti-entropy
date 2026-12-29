import type { AstNode } from "@seg/core";

export type Parents = WeakMap<AstNode, AstNode>;

export function buildParents(root: AstNode): Parents {
  const parents: Parents = new WeakMap();
  const visit = (node: AstNode): void => {
    for (const child of node.children) {
      parents.set(child, node);
      visit(child);
    }
  };
  visit(root);
  return parents;
}

export function walk(root: AstNode, visit: (node: AstNode) => void): void {
  visit(root);
  for (const child of root.children) walk(child, visit);
}

export function text(node: AstNode, source: string): string {
  return source.slice(node.startIndex, node.endIndex);
}

export function line(node: AstNode): number {
  return node.startLine;
}

export function field(node: AstNode, name: string): AstNode | undefined {
  return node.children.find((child) => child.field === name);
}

export function fields(node: AstNode, name: string): AstNode[] {
  return node.children.filter((child) => child.field === name);
}

export function ancestor(
  node: AstNode,
  parents: Parents,
  predicate: (candidate: AstNode) => boolean,
): AstNode | undefined {
  let current = parents.get(node);
  while (current) {
    if (predicate(current)) return current;
    current = parents.get(current);
  }
  return undefined;
}

export function stringValue(node: AstNode | undefined, source: string): string | undefined {
  if (!node) return undefined;
  if (node.type === "string" || node.type === "string_literal") {
    const fragment: string[] = [];
    const collect = (current: AstNode): void => {
      if (current.type === "string_fragment" || current.type === "string_content") {
        fragment.push(text(current, source));
      }
      for (const child of current.children) collect(child);
    };
    collect(node);
    if (fragment.length > 0) return fragment.join("");
    const raw = text(node, source);
    if (raw.length >= 2 && /^['"]/.test(raw)) return raw.slice(1, -1);
  }
  if (node.type === "template_string" && !node.children.some((child) => child.type === "template_substitution")) {
    return text(node, source).slice(1, -1);
  }
  return undefined;
}

export function staticName(node: AstNode | undefined, source: string): string | undefined {
  if (!node) return undefined;
  if (node.type === "property_identifier" || node.type === "identifier" || node.type === "type_identifier") {
    return text(node, source).normalize("NFKC");
  }
  return stringValue(node, source)?.normalize("NFKC");
}

export function isFunction(node: AstNode): boolean {
  return /function|method|constructor|arrow_function/.test(node.type);
}

export function languageForPath(path: string): "typescript" | "javascript" | "python" | undefined {
  if (path.endsWith(".py")) return "python";
  if (/\.(ts|tsx|mts|cts)$/.test(path)) return "typescript";
  if (/\.(js|jsx|mjs|cjs)$/.test(path)) return "javascript";
  return undefined;
}

const unsupportedSourcePattern = /\.(go|java|rs|rb|php|cs|swift|kt|kts|scala|c|h|cc|cpp|cxx|hpp|m|mm|lua|ex|exs|erl|hrl|clj|cljs|fs|fsx|vb|dart|zig|sol|vue|svelte)$/i;

export function isUnsupportedSourcePath(path: string): boolean {
  return unsupportedSourcePattern.test(path);
}
