import { isCodeMatch, maskCommentsAndStrings, maskCommentsOnly } from "./source-lexer.js";
import { normalizeSourceLanguage, type SourceLanguage } from "./paths.js";

export type ContractValue =
  | { kind: "number"; value: number }
  | { kind: "string_set"; values: string[] };

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

function numberValue(raw: string): number | null {
  const text = raw.trim().replace(/;$/, "").trim();
  if (!/^-?(?:\d+|\d*\.\d+)$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function unquote(raw: string): string | null {
  const match = /^(["'])((?:\\.|(?!\1)[^\\])*)\1$/.exec(raw.trim());
  if (!match) return null;
  return match[2]!.replace(/\\(['"\\])/g, "$1");
}

function stringSet(values: string[]): ContractValue {
  return { kind: "string_set", values: [...new Set(values)].sort() };
}

function parseStringArray(body: string, language: SourceLanguage): ContractValue | null {
  const withoutStrings = maskCommentsAndStrings(body, language);
  const identifiers = withoutStrings.match(/[A-Za-z_$][\w$]*/g) ?? [];
  if (identifiers.length > 0) return null;

  const commentsMasked = maskCommentsOnly(body, language);
  const values: string[] = [];
  const literal = /(["'])((?:\\.|(?!\1)[^\\])*)\1/g;
  let match: RegExpExecArray | null;
  while ((match = literal.exec(commentsMasked)) !== null) {
    const value = unquote(match[0]);
    if (value === null) return null;
    values.push(value);
  }
  return values.length > 0 ? stringSet(values) : null;
}

function parseTypescript(symbol: string, source: string): ContractValue | null {
  const escaped = escapeRegExp(symbol);
  const masked = maskCommentsOnly(source, "typescript");

  const numeric = new RegExp(
    `\\bconst\\s+${escaped}\\s*(?::[^=;\\n]+)?=\\s*([^;\\n]+)`,
    "g",
  );
  let match: RegExpExecArray | null;
  while ((match = numeric.exec(source)) !== null) {
    if (!isCodeMatch(masked, match)) continue;
    const value = numberValue(match[1]!);
    if (value !== null) return { kind: "number", value };
  }

  const enumPattern = new RegExp(`\\benum\\s+${escaped}\\s*\\{`, "g");
  while ((match = enumPattern.exec(source)) !== null) {
    if (!isCodeMatch(masked, match)) continue;
    const open = match.index + match[0].length - 1;
    const withoutStrings = maskCommentsAndStrings(source, "typescript");
    let depth = 0;
    let close = -1;
    for (let index = open; index < withoutStrings.length; index += 1) {
      if (withoutStrings[index] === "{") depth += 1;
      if (withoutStrings[index] === "}") {
        depth -= 1;
        if (depth === 0) {
          close = index;
          break;
        }
      }
    }
    if (close < 0) continue;
    const body = source.slice(open + 1, close);
    const bodyMasked = maskCommentsOnly(body, "typescript");
    const member = /[A-Za-z_$][\w$]*\s*=\s*(["'])((?:\\.|(?!\1)[^\\])*)\1\s*,?/g;
    const values: string[] = [];
    let memberMatch: RegExpExecArray | null;
    while ((memberMatch = member.exec(bodyMasked)) !== null) {
      const value = unquote(memberMatch[0].slice(memberMatch[0].indexOf("=") + 1).replace(/,$/, ""));
      if (value !== null) values.push(value);
    }
    const identifiers = maskCommentsAndStrings(body, "typescript").match(/[A-Za-z_$][\w$]*/g) ?? [];
    if (values.length > 0 && values.length === identifiers.length) return stringSet(values);
  }

  const union = new RegExp(`\\btype\\s+${escaped}\\s*=\\s*([^;\\n]+)`, "g");
  while ((match = union.exec(source)) !== null) {
    if (!isCodeMatch(masked, match)) continue;
    const parts = match[1]!.trim().split("|").map((part) => unquote(part));
    if (parts.length > 0 && parts.every((part): part is string => part !== null)) {
      return stringSet(parts);
    }
  }

  const array = new RegExp(`\\bconst\\s+${escaped}\\s*(?::[^=;\\n]+)?=\\s*\\[([\\s\\S]*?)\\]`, "g");
  while ((match = array.exec(source)) !== null) {
    if (!isCodeMatch(masked, match)) continue;
    const parsed = parseStringArray(match[1]!, "typescript");
    if (parsed) return parsed;
  }
  return null;
}

function parsePython(symbol: string, source: string): ContractValue | null {
  const escaped = escapeRegExp(symbol);
  const masked = maskCommentsOnly(source, "python");
  const numeric = new RegExp(`^[ \\t]*${escaped}[ \\t]*=[ \\t]*([^\\n]+)`, "gm");
  let match: RegExpExecArray | null;
  while ((match = numeric.exec(source)) !== null) {
    if (!isCodeMatch(masked, match)) continue;
    const value = numberValue(match[1]!);
    if (value !== null) return { kind: "number", value };
  }

  const enumPattern = new RegExp(`^([ \\t]*)class\\s+${escaped}\\s*\\(([^)]*)\\)\\s*:`, "gm");
  while ((match = enumPattern.exec(source)) !== null) {
    if (!isCodeMatch(masked, match) || !/\b(?:Enum|StrEnum)\b/.test(match[2]!)) continue;
    const classIndent = match[1]!.length;
    const bodyStart = source.indexOf("\n", match.index);
    if (bodyStart < 0) continue;
    const lines = source.slice(bodyStart + 1).split("\n");
    const bodyLines: string[] = [];
    for (const line of lines) {
      if (line.trim()) {
        const indent = /^[ \t]*/.exec(line)![0].length;
        if (indent <= classIndent) break;
      }
      bodyLines.push(line);
    }
    const body = bodyLines.join("\n");
    const bodyMasked = maskCommentsOnly(body, "python");
    const assignment = /^[ \t]*[A-Za-z_]\w*[ \t]*=[ \t]*(["'])((?:\\.|(?!\1)[^\\])*)\1[ \t]*,?$/gm;
    const values: string[] = [];
    let assignmentMatch: RegExpExecArray | null;
    while ((assignmentMatch = assignment.exec(bodyMasked)) !== null) {
      const literal = /=\s*(["'][\s\S]*)$/.exec(assignmentMatch[0])?.[1]?.replace(/,$/, "").trim();
      const value = literal ? unquote(literal) : null;
      if (value !== null) values.push(value);
    }
    const identifiers = maskCommentsAndStrings(body, "python").match(/[A-Za-z_]\w*/g) ?? [];
    if (values.length > 0 && values.length === identifiers.length) return stringSet(values);
  }

  const array = new RegExp(`^[ \\t]*${escaped}[ \\t]*=[ \\t]*\\[([\\s\\S]*?)\\]`, "m");
  match = array.exec(source);
  if (match && isCodeMatch(masked, match)) return parseStringArray(match[1]!, "python");
  return null;
}

export function parseContractValue(
  symbol: string,
  source: string,
  language: SourceLanguage | string,
): ContractValue | null {
  const normalized = normalizeSourceLanguage(language);
  return normalized === "python"
    ? parsePython(symbol, source)
    : parseTypescript(symbol, source);
}
