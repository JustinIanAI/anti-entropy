import type { AstNode } from "@seg/core";
import { field, line, stringValue, text, walk } from "./level-b-ast.js";
import type { LevelBValueSet } from "./level-b-types.js";

export function extractTypeScriptValues(root: AstNode, source: string): Record<string, LevelBValueSet> {
  const values: Record<string, LevelBValueSet> = {};
  walk(root, (node) => {
    if (node.type === "type_alias_declaration") {
      const name = field(node, "name");
      if (name) values[text(name, source)] = { line: line(name), code: "non_closed_vocabulary" };
      return;
    }
    if (node.type === "enum_declaration") {
      const name = field(node, "name");
      if (!name) return;
      const body = field(node, "body") ?? node.children.find((child) => child.type === "enum_body");
      const members = body?.children.filter((child) => child.type === "enum_member") ?? [];
      const literalValues = members.map((member) => {
        const value = field(member, "value") ?? member.children.find((child) => child.type === "string" || child.type === "number");
        return literal(value, source);
      });
      values[text(name, source)] = literalValues.every((value) => value !== undefined)
        ? { line: line(name), values: literalValues as string[] }
        : { line: line(name), code: "dynamic_vocabulary" };
      return;
    }
    if (node.type !== "variable_declarator") return;
    const name = field(node, "name");
    const rawValue = field(node, "value");
    if (name?.type !== "identifier" || !rawValue) return;
    const value = unwrap(rawValue);
    const lineNumber = line(name);
    if (value.type === "array") {
      const elements = value.children.filter((child) => !["[", "]", ","].includes(child.type));
      const items = elements.map((child) => literal(child, source));
      values[text(name, source)] = items.every((item) => item !== undefined)
        ? { line: lineNumber, values: items as string[] }
        : { line: lineNumber, code: "dynamic_vocabulary" };
      return;
    }
    if (value.type === "object") {
      const pairs = value.children.filter((child) => child.type === "pair");
      const items = pairs.map((pair) => literal(field(pair, "value"), source));
      values[text(name, source)] = pairs.length > 0 && items.every((item) => item !== undefined)
        ? { line: lineNumber, values: items as string[] }
        : { line: lineNumber, code: "dynamic_vocabulary" };
      return;
    }
    if (value.type === "call_expression") {
      const fn = field(value, "function");
      const args = field(value, "arguments");
      const first = args?.children.find((child) => child.type === "array");
      if (fn?.type === "member_expression" && text(field(fn, "property") ?? fn, source) === "Set" && first) {
        const elements = first.children.filter((child) => !["[", "]", ","].includes(child.type));
        const items = elements.map((child) => literal(child, source));
        values[text(name, source)] = items.every((item) => item !== undefined)
          ? { line: lineNumber, values: items as string[] }
          : { line: lineNumber, code: "dynamic_vocabulary" };
        return;
      }
    }
    const single = literal(value, source);
    values[text(name, source)] = single === undefined
      ? { line: lineNumber, code: "dynamic_vocabulary" }
      : { line: lineNumber, values: [single] };
  });
  return values;
}

function unwrap(node: AstNode): AstNode {
  let current = node;
  while (["as_expression", "satisfies_expression", "type_assertion", "parenthesized_expression"].includes(current.type)) {
    const next = field(current, "value") ?? current.children.find((child) => child.type !== "as" && child.type !== "satisfies" && !child.type.endsWith("type"));
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

function literal(node: AstNode | undefined, source: string): string | undefined {
  if (!node) return undefined;
  const string = stringValue(node, source);
  if (string !== undefined) return string;
  if (node.type === "number" || node.type === "true" || node.type === "false" || node.type === "null") return text(node, source);
  return undefined;
}
