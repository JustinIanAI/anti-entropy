import type { AstNode } from "@seg/core";
import {
  ancestor, buildParents, field, line, staticName, stringValue, text, walk,
  type Parents,
} from "./level-b-ast.js";
import type { LevelBFile } from "./level-b-types.js";
import { extractTypeScriptValues } from "./level-b-values-ts.js";

const FUNCTION_TYPES = new Set(["function_declaration", "function_expression", "generator_function_declaration", "method_definition", "arrow_function"]);

function requireModule(node: AstNode, source: string): string | undefined {
  if (node.type !== "call_expression") return undefined;
  const fn = field(node, "function");
  if (fn?.type !== "identifier" || text(fn, source) !== "require") return undefined;
  const args = field(node, "arguments");
  return stringValue(args?.children.find((child) => child.type === "string"), source);
}

function collectPatternBindings(pattern: AstNode, source: string): string[] {
  const names: string[] = [];
  walk(pattern, (node) => {
    if (node.type === "identifier" && node.field === "value") names.push(text(node, source));
    if (node.type === "shorthand_property_identifier_pattern") names.push(text(node, source));
  });
  return names;
}

export function extractTypeScript(
  path: string,
  source: string,
  root: AstNode,
  language: "typescript" | "javascript",
  oid?: string,
): LevelBFile {
  const parents = buildParents(root);
  const file: LevelBFile = {
    path, source, oid, language, bindings: [], exports: [], references: [],
    definitions: [], unresolved: root.type === "ERROR" ? [{ path, code: "syntax_error" }] : [],
  };
  const shadows = new Map<string, Array<{ start: number; end: number }>>();
  const addShadow = (name: string, node: AstNode): void => {
    const fn = ancestor(node, parents, (candidate) => FUNCTION_TYPES.has(candidate.type));
    const rangeNode = fn ?? root;
    const ranges = shadows.get(name) ?? [];
    ranges.push({ start: rangeNode.startIndex, end: rangeNode.endIndex });
    shadows.set(name, ranges);
  };
  const shadowed = (name: string, node: AstNode): boolean =>
    (shadows.get(name) ?? []).some((range) => node.startIndex >= range.start && node.endIndex <= range.end);

  walk(root, (node) => {
    if (node.type === "variable_declarator") {
      const name = field(node, "name");
      const value = field(node, "value");
      if (!name) return;
      const required = value ? requireModule(value, source) : undefined;
      if (name.type === "identifier") {
        const symbol = text(name, source);
        file.definitions.push({ name: symbol, line: line(name) });
        if (required) file.bindings.push({ local: symbol, imported: "*", module: required, line: line(name), star: true });
        else addShadow(symbol, node);
      } else if (name.type === "object_pattern" || name.type === "array_pattern") {
        for (const local of collectPatternBindings(name, source)) {
          if (!required) addShadow(local, node);
        }
      }
    }
    if ((node.type === "function_declaration" || node.type === "class_declaration") && field(node, "name")) {
      const name = field(node, "name")!;
      file.definitions.push({ name: text(name, source), line: line(name) });
      addShadow(text(name, source), node);
    }
    if (node.type === "parameters" || node.type === "formal_parameters") {
      for (const child of node.children) {
        if (child.type === "identifier" && !child.field) addShadow(text(child, source), node);
        if (child.type === "required_parameter" || child.type === "optional_parameter") {
          const pattern = field(child, "pattern") ?? field(child, "name");
          if (pattern?.type === "identifier") addShadow(text(pattern, source), child);
          else if (pattern) for (const name of collectPatternBindings(pattern, source)) addShadow(name, child);
        }
      }
    }
  });

  walk(root, (node) => {
    if (node.type === "import_statement") {
      const module = stringValue(field(node, "source"), source);
      const clause = node.children.find((child) => child.type === "import_clause");
      if (!module || !clause) return;
      for (const spec of descendants(clause, "import_specifier")) {
        const imported = staticName(field(spec, "name"), source);
        const local = staticName(field(spec, "alias") ?? field(spec, "name"), source);
        if (imported && local) file.bindings.push({ local, imported, module, line: line(spec) });
      }
      const namespace = descendants(clause, "namespace_import")[0];
      const namespaceName = namespace?.children.find((child) => child.type === "identifier");
      if (namespaceName) file.bindings.push({ local: text(namespaceName, source), imported: "*", module, line: line(namespaceName), star: true });
      const defaultName = clause.children.find((child) => child.type === "identifier");
      if (defaultName) file.bindings.push({ local: text(defaultName, source), imported: "default", module, line: line(defaultName) });
    }
    if (node.type === "export_statement") collectExport(node, source, file);
    if (node.type === "call_expression") collectDynamicCall(node, source, file);
    if (node.type === "variable_declarator") collectRequirePattern(node, source, file);
  });

  walk(root, (node) => {
    if (node.type === "member_expression" || node.type === "subscript_expression") {
      const property = field(node, "property") ?? field(node, "index");
      const name = node.type === "subscript_expression" && property?.type === "identifier"
        ? undefined
        : staticName(property, source);
      const object = field(node, "object");
      if (!name) {
        file.unresolved.push({ path, code: "dynamic_member", line: line(node) });
        return;
      }
      if (object?.type === "identifier") {
        file.references.push({ name, receiver: text(object, source), line: line(property ?? node), kind: "member" });
      } else if (object) {
        const module = requireModule(object, source);
        if (module) file.references.push({ name, module, imported: name, line: line(node), kind: "member" });
      }
      return;
    }
    if (node.type === "shorthand_property_identifier") {
      const name = text(node, source);
      if (!shadowed(name, node)) file.references.push({ name, local: name, line: line(node), kind: "identifier" });
      return;
    }
    if (node.type !== "identifier" && node.type !== "type_identifier") return;
    const name = text(node, source).normalize("NFKC");
    if (skipIdentifier(node, parents, source) || shadowed(name, node)) return;
    file.references.push({ name, local: name, line: line(node), kind: "identifier" });
  });
  file.value_sets = extractTypeScriptValues(root, source);
  return file;
}

function descendants(node: AstNode, type: string): AstNode[] {
  const found: AstNode[] = [];
  walk(node, (child) => { if (child.type === type) found.push(child); });
  return found;
}

function collectExport(node: AstNode, source: string, file: LevelBFile): void {
  const module = stringValue(field(node, "source"), source);
  const clause = node.children.find((child) => child.type === "export_clause");
  if (clause) {
    for (const spec of descendants(clause, "export_specifier")) {
      const imported = staticName(field(spec, "name"), source);
      const name = staticName(field(spec, "alias") ?? field(spec, "name"), source);
      if (!name || !imported) continue;
      file.exports.push({ name, imported, local: imported, module, line: line(spec) });
      if (module) file.references.push({ name: imported, module, imported, line: line(spec), kind: "reexport" });
    }
    return;
  }
  if (module && text(node, source).trimStart().startsWith("export *")) {
    file.exports.push({ name: "*", star: true, module, line: line(node) });
    return;
  }
  const declaration = node.children.find((child) => /declaration$/.test(child.type) || child.type === "class");
  const nameNode = declaration ? field(declaration, "name") : undefined;
  if (nameNode) {
    const local = text(nameNode, source);
    file.exports.push({ name: "default", local, line: line(nameNode) });
    file.exports.push({ name: local, local, line: line(nameNode) });
  }
}

function collectDynamicCall(node: AstNode, source: string, file: LevelBFile): void {
  const fn = field(node, "function");
  const args = field(node, "arguments");
  const first = args?.children.find((child) => !["(", ")", ","].includes(child.type));
  if (fn?.type === "import" && !stringValue(first, source)) {
    file.unresolved.push({ path: file.path, code: "dynamic_import", line: line(node) });
  }
}

function collectRequirePattern(node: AstNode, source: string, file: LevelBFile): void {
  const name = field(node, "name");
  const value = field(node, "value");
  if (!name || !value) return;
  const direct = requireModule(value, source);
  const memberObject = value.type === "member_expression" ? field(value, "object") : undefined;
  const memberName = value.type === "member_expression" ? staticName(field(value, "property"), source) : undefined;
  if (memberObject && memberName) {
    const module = requireModule(memberObject, source);
    if (module && name.type === "identifier") {
      file.bindings.push({ local: text(name, source), imported: memberName, module, line: line(name) });
      file.references.push({ name: memberName, module, imported: memberName, line: line(value), kind: "member" });
    }
  }
  if (!direct || name.type !== "object_pattern") return;
  for (const pair of descendants(name, "pair_pattern")) {
    const key = staticName(field(pair, "key"), source);
    const localNode = field(pair, "value");
    if (!key || localNode?.type !== "identifier") continue;
    const local = text(localNode, source);
    file.bindings.push({ local, imported: key, module: direct, line: line(pair) });
    file.references.push({ name: key, module: direct, imported: key, line: line(pair), kind: "member" });
  }
  for (const shorthand of descendants(name, "shorthand_property_identifier_pattern")) {
    const key = text(shorthand, source);
    file.bindings.push({ local: key, imported: key, module: direct, line: line(shorthand) });
    file.references.push({ name: key, module: direct, imported: key, line: line(shorthand), kind: "member" });
  }
}

function skipIdentifier(node: AstNode, parents: Parents, source: string): boolean {
  const parent = parents.get(node);
  if (!parent) return true;
  if (parent.type === "member_expression" && field(parent, "property") === node) return true;
  if ((parent.type === "pair" || parent.type === "pair_pattern") && field(parent, "key") === node) return true;
  if (field(parent, "name") === node || field(parent, "alias") === node) return true;
  if (ancestor(node, parents, (candidate) => candidate.type === "import_statement" || candidate.type === "export_specifier")) return true;
  if (ancestor(node, parents, (candidate) => candidate.type === "object_pattern" || candidate.type === "formal_parameters")) return true;
  if (parent.type === "call_expression" && field(parent, "function") === node && text(node, source) === "require") return true;
  return false;
}
