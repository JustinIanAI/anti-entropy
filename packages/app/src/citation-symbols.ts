import type { AstParsedFile, AstNode } from "@seg/core";

interface SourceRange {
  name: string;
  qualified: string;
  start: number;
  end: number;
}

export interface SymbolIndex {
  declarations: SourceRange[];
  identifiers: Map<string, number[]>;
  lines: string[];
}

const FUNCTION_TYPES = new Set([
  "function_declaration", "function_expression", "arrow_function", "method_definition",
  "function_definition", "async_function_definition",
]);
const CLASS_TYPES = new Set(["class_declaration", "class_definition"]);

function nameOf(node: AstNode, source: string): string | undefined {
  const name = node.children.find((child) => child.field === "name")
    ?? node.children.find((child) => child.type === "identifier" || child.type === "property_identifier");
  return name ? source.slice(name.startIndex, name.endIndex) : undefined;
}

function walk(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

export function indexSymbols(parsed: AstParsedFile, source: string): SymbolIndex {
  const functions: Array<{ node: AstNode; name: string }> = [];
  const classes: Array<{ node: AstNode; name: string }> = [];
  const identifiers = new Map<string, number[]>();
  walk(parsed.root, (node) => {
    if (FUNCTION_TYPES.has(node.type)) {
      const name = nameOf(node, source);
      if (name) functions.push({ node, name });
    }
    if (CLASS_TYPES.has(node.type)) {
      const name = nameOf(node, source);
      if (name) classes.push({ node, name });
    }
    if ((node.type.endsWith("identifier") || node.type === "property_identifier") && node.children.length === 0) {
      const name = source.slice(node.startIndex, node.endIndex);
      identifiers.set(name, [...(identifiers.get(name) ?? []), node.startLine]);
    }
  });

  const declarations: SourceRange[] = classes.map(({ node, name }) => ({
    name, qualified: name, start: node.startLine, end: node.endLine,
  }));
  for (const { node, name } of functions) {
    const owner = classes.find(({ node: parent }) => parent.startLine <= node.startLine && parent.endLine >= node.endLine);
    declarations.push({
      name,
      qualified: owner ? `${owner.name}.${name}` : name,
      start: node.startLine,
      end: node.endLine,
    });
  }
  return { declarations, identifiers, lines: source.split(/\r?\n/) };
}

function requestedRange(start: number | undefined, end: number | undefined): { start: number; end: number } | undefined {
  if (start === undefined) return undefined;
  return { start, end: end ?? start };
}

function contains(range: SourceRange, requested: { start: number; end: number }): boolean {
  return range.start <= requested.start && range.end >= requested.end;
}

function matchesName(range: SourceRange, symbol: string): boolean {
  return symbol.includes(".") ? range.qualified === symbol : range.name === symbol;
}

export function locateSymbol(
  index: SymbolIndex,
  symbol: string,
  startLine: number | undefined,
  endLine: number | undefined,
): "found" | "symbol_not_found" | "line_outside_symbol" {
  const requested = requestedRange(startLine, endLine);
  const declarations = index.declarations.filter((range) => matchesName(range, symbol));
  if (!symbol.includes(".") && declarations.length === 0) {
    declarations.push(...index.declarations.filter((range) => range.name === symbol.split(".").at(-1)));
  }
  const identifierName = symbol.split(".").at(-1) ?? symbol;
  const identifierLines = index.identifiers.get(identifierName) ?? [];
  const referenceLines = identifierLines.filter((line) => {
    if (!symbol.includes(".")) return true;
    return (index.lines[line - 1] ?? "").includes(symbol);
  });
  if (declarations.length === 0 && referenceLines.length === 0) return "symbol_not_found";
  if (!requested) return "found";
  if (declarations.some((range) => contains(range, requested))) return "found";
  if (referenceLines.some((line) => line >= requested.start && line <= requested.end)) return "found";
  return "line_outside_symbol";
}

export function supportedLanguage(path: string): boolean {
  return /\.(?:[cm]?[jt]sx?|py)$/i.test(path);
}
