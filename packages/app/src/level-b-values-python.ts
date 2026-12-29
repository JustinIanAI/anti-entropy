import type { AstNode } from "@seg/core";
import { field, line, stringValue, text, walk } from "./level-b-ast.js";
import type { LevelBValueSet } from "./level-b-types.js";

export function extractPythonValues(root: AstNode, source: string): Record<string, LevelBValueSet> {
  const values: Record<string, LevelBValueSet> = {};
  walk(root, (node) => {
    if (node.type === "class_definition") {
      const name = field(node, "name");
      if (!name) return;
      const bases = node.children.find((child) => child.type === "argument_list");
      const baseText = bases ? text(bases, source) : "";
      const external = baseText.length > 0 && !/\b(?:Enum|IntEnum|StrEnum|Flag|IntFlag)\b/.test(baseText);
      const body = field(node, "body") ?? node.children.find((child) => child.type === "block");
      const members = body?.children.flatMap((child) => child.type === "expression_statement" ? child.children.filter((item) => item.type === "assignment") : []) ?? [];
      const items = members.map((assignment) => {
        const right = field(assignment, "right");
        return right ? sequence(right, source) : undefined;
      });
      const flat = items.every((item) => item !== undefined) ? items.flat() : undefined;
      values[text(name, source)] = external
        ? { line: line(name), code: "external_open_enum" }
        : flat && flat.length > 0
          ? { line: line(name), values: flat }
          : { line: line(name), code: "dynamic_vocabulary" };
      return;
    }
    if (node.type !== "assignment" && node.type !== "annotated_assignment") return;
    const left = field(node, "left") ?? field(node, "name");
    if (left?.type !== "identifier") return;
    const name = text(left, source);
    const right = field(node, "right");
    const annotation = field(node, "annotation");
    const literalNode = right ?? annotation;
    if (!literalNode) return;
    const items = sequence(literalNode, source);
    values[name] = items === undefined
      ? { line: line(left), code: "dynamic_vocabulary" }
      : { line: line(left), values: items };
  });
  return values;
}

function sequence(node: AstNode, source: string): string[] | undefined {
  if (["list", "set", "tuple"].includes(node.type)) {
    const items = node.children.filter((child) => !["[", "]", "{", "}", "(", ")", ","].includes(child.type));
    return literalItems(items, source);
  }
  if (node.type === "call") {
    const fn = field(node, "function");
    const args = field(node, "arguments");
    const firstName = fn ? text(fn, source) : "";
    const first = args?.children.find((child) => ["list", "set", "tuple"].includes(child.type));
    if (/(?:frozenset|set|list|tuple)$/.test(firstName) && first) return sequence(first, source);
    return undefined;
  }
  if (node.type === "subscript" && /(?:^|\.)Literal$/.test(text(field(node, "value") ?? node, source).split("[")[0])) {
    const strings: string[] = [];
    let dynamic = false;
    walk(node, (child) => {
      if (child.type === "string") {
        const value = stringValue(child, source);
        if (value === undefined) dynamic = true;
        else strings.push(value);
      }
    });
    return dynamic || strings.length === 0 ? undefined : strings;
  }
  const single = stringValue(node, source) ?? (["integer", "float", "true", "false", "none"].includes(node.type) ? text(node, source) : undefined);
  return single === undefined ? undefined : [single];
}

function literalItems(items: AstNode[], source: string): string[] | undefined {
  const values: string[] = [];
  for (const item of items) {
    const value = stringValue(item, source) ?? (["integer", "float", "true", "false", "none"].includes(item.type) ? text(item, source) : undefined);
    if (value === undefined) return undefined;
    values.push(value);
  }
  return values;
}
