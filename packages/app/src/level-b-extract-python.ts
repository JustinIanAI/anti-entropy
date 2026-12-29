import type { AstNode } from "@seg/core";
import {
  ancestor, buildParents, field, line, staticName, stringValue, text, walk, type Parents,
} from "./level-b-ast.js";
import type { LevelBFile } from "./level-b-types.js";
import { extractPythonValues } from "./level-b-values-python.js";

const FUNCTION_TYPES = new Set(["function_definition", "lambda"]);

export function extractPython(path: string, source: string, root: AstNode, oid?: string): LevelBFile {
  const parents = buildParents(root);
  const file: LevelBFile = {
    path, source, oid, language: "python", bindings: [], exports: [], references: [],
    definitions: [], unresolved: root.type === "ERROR" ? [{ path, code: "syntax_error" }] : [],
  };
  const shadows = new Map<string, Array<{ start: number; end: number }>>();
  const addShadow = (name: string, node: AstNode): void => {
    const fn = ancestor(node, parents, (candidate) => FUNCTION_TYPES.has(candidate.type));
    const range = fn ?? root;
    shadows.set(name, [...(shadows.get(name) ?? []), { start: range.startIndex, end: range.endIndex }]);
  };
  const shadowed = (name: string, node: AstNode): boolean =>
    (shadows.get(name) ?? []).some((range) => node.startIndex >= range.start && node.endIndex <= range.end);

  walk(root, (node) => {
    if (node.type === "function_definition" || node.type === "class_definition") {
      const name = field(node, "name");
      if (name) {
        file.definitions.push({ name: text(name, source), line: line(name) });
        addShadow(text(name, source), node);
      }
    }
    if (node.type === "assignment") {
      const left = field(node, "left");
      if (left) for (const name of bindingNames(left, source)) addShadow(name, node);
    }
    if (node.type === "parameters") {
      for (const name of bindingNames(node, source)) addShadow(name, node);
    }
  });

  walk(root, (node) => {
    if (node.type === "import_statement") {
      const nameNode = field(node, "name") ?? node.children.find((child) => child.type === "dotted_name");
      const aliasNode = node.children.find((child) => child.type === "aliased_import");
      const raw = aliasNode ? field(aliasNode, "name") : nameNode;
      const module = raw ? text(raw, source) : undefined;
      const alias = aliasNode ? field(aliasNode, "alias") : undefined;
      if (!module) return;
      const local = alias ? text(alias, source) : module.split(".")[0];
      file.bindings.push({ local, imported: "*", module, line: line(node), star: true });
    }
    if (node.type === "import_from_statement") collectFromImport(node, source, file);
    if (node.type === "assignment" && text(field(node, "left") ?? node, source) === "__all__") {
      const right = field(node, "right");
      if (right && ["list", "tuple", "set"].includes(right.type)) {
        const values = right.children.map((child) => stringValue(child, source)).filter((value): value is string => value !== undefined);
        if (values.length === right.children.filter((child) => child.type === "string").length) file.all = values;
        else file.unresolved.push({ path, code: "dynamic_all", line: line(node) });
      } else file.unresolved.push({ path, code: "dynamic_all", line: line(node) });
    }
    if (node.type === "call" && text(field(node, "function") ?? node, source) === "getattr") {
      const args = field(node, "arguments");
      const values = args?.children.filter((child) => !["(", ")", ","].includes(child.type)) ?? [];
      if (!stringValue(values[1], source)) file.unresolved.push({ path, code: "dynamic_getattr", line: line(node) });
    }
  });

  walk(root, (node) => {
    if (node.type === "attribute") {
      const attribute = field(node, "attribute");
      const object = field(node, "object");
      const name = staticName(attribute, source);
      if (!name || !object) return;
      if (object.type === "identifier" || object.type === "attribute") {
        file.references.push({ name, receiver: text(object, source), line: line(attribute ?? node), kind: "member" });
      }
      return;
    }
    if (node.type === "subscript" && field(node, "subscript")?.type !== "string") {
      const object = field(node, "value");
      if (object?.type === "identifier") file.unresolved.push({ path, code: "dynamic_subscript", line: line(node) });
    }
    if (node.type !== "identifier") return;
    const name = text(node, source).normalize("NFKC");
    if (skipIdentifier(node, parents, source) || shadowed(name, node)) return;
    file.references.push({ name, local: name, line: line(node), kind: "identifier" });
  });
  file.value_sets = extractPythonValues(root, source);
  return file;
}

function bindingNames(node: AstNode, source: string): string[] {
  const names: string[] = [];
  walk(node, (child) => {
    if (child.type !== "identifier") return;
    if (child.field === "object" || child.field === "attribute" || child.field === "right") return;
    names.push(text(child, source));
  });
  return [...new Set(names)];
}

function collectFromImport(node: AstNode, source: string, file: LevelBFile): void {
  const moduleNode = field(node, "module_name");
  const module = moduleNode ? text(moduleNode, source) : undefined;
  if (!module) return;
  if (text(node, source).includes(" import *")) {
    file.bindings.push({ local: "*", imported: "*", module, line: line(node), star: true });
    return;
  }
  for (const spec of node.children.filter((child) => child.type === "aliased_import" || child.type === "dotted_name" || child.type === "identifier")) {
    const raw = spec.type === "aliased_import" ? field(spec, "name") : spec;
    const imported = raw ? text(raw, source).split(".").pop() : undefined;
    const alias = spec.type === "aliased_import" ? field(spec, "alias") : undefined;
    if (!imported) continue;
    const local = alias ? text(alias, source) : imported;
    file.bindings.push({ local, imported, module, line: line(spec) });
  }
}

function skipIdentifier(node: AstNode, parents: Parents, source: string): boolean {
  const parent = parents.get(node);
  if (!parent) return true;
  if (field(parent, "name") === node || field(parent, "alias") === node || field(parent, "attribute") === node) return true;
  if ((parent.type === "attribute" || parent.type === "subscript") && field(parent, "object") === node) return true;
  if (ancestor(node, parents, (candidate) => candidate.type === "import_statement" || candidate.type === "import_from_statement")) return true;
  if (ancestor(node, parents, (candidate) => candidate.type === "parameters")) return true;
  if (parent.type === "assignment" && field(parent, "left") === node) return true;
  if (parent.type === "call" && field(parent, "function") === node && text(node, source) === "getattr") return true;
  return false;
}
