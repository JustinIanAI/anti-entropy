import type { SourceLanguage } from "./paths.js";

export interface SourceCall {
  text: string;
  line: number;
  index: number;
}

export function maskCommentsOnly(source: string, language: SourceLanguage): string {
  return maskSource(source, language, true);
}

export function maskCommentsAndStrings(source: string, language: SourceLanguage): string {
  return maskSource(source, language, false);
}

function maskSource(source: string, language: SourceLanguage, preserveStrings: boolean): string {
  const masked = source.split("");
  let state: "code" | "line-comment" | "block-comment" | "string" = "code";
  let quote = "";
  let triple = false;

  const blank = (index: number) => {
    if (source[index] !== "\n" && source[index] !== "\r") masked[index] = " ";
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];

    if (state === "line-comment") {
      blank(index);
      if (char === "\n") state = "code";
      continue;
    }
    if (state === "block-comment") {
      blank(index);
      if (char === "*" && next === "/") {
        blank(index + 1);
        index += 1;
        state = "code";
      }
      continue;
    }
    if (state === "string") {
      if (!preserveStrings) blank(index);
      if (char === "\\" && next !== undefined) {
        if (!preserveStrings) blank(index + 1);
        index += 1;
        continue;
      }
      const delimiter = triple ? quote.repeat(3) : quote;
      if (source.startsWith(delimiter, index)) {
        if (!preserveStrings) {
          for (let offset = 0; offset < delimiter.length; offset += 1) blank(index + offset);
        }
        index += delimiter.length - 1;
        state = "code";
      }
      continue;
    }

    if (language === "python" && char === "#") {
      blank(index);
      state = "line-comment";
      continue;
    }
    if (language !== "python" && char === "/" && next === "/") {
      blank(index);
      blank(index + 1);
      index += 1;
      state = "line-comment";
      continue;
    }
    if (language !== "python" && char === "/" && next === "*") {
      blank(index);
      blank(index + 1);
      index += 1;
      state = "block-comment";
      continue;
    }
    if (char === "'" || char === '"' || (language !== "python" && char === "`")) {
      quote = char;
      triple = language === "python" && source.startsWith(char.repeat(3), index);
      const delimiterLength = triple ? 3 : 1;
      if (!preserveStrings) {
        for (let offset = 0; offset < delimiterLength; offset += 1) blank(index + offset);
      }
      index += delimiterLength - 1;
      state = "string";
    }
  }

  return masked.join("");
}

export function isCodeMatch(masked: string, match: RegExpExecArray): boolean {
  const leadingWhitespace = match[0].search(/\S/);
  if (leadingWhitespace < 0) return false;
  const index = match.index + leadingWhitespace;
  return masked[index] !== " " && masked[index] !== "\n" && masked[index] !== "\t";
}

export function sourceLine(source: string, index: number): number {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (source[cursor] === "\n") line += 1;
  }
  return line;
}

const NON_CALLS = new Set([
  "if", "for", "while", "switch", "catch", "with", "function", "return", "typeof", "new",
]);

export function extractSourceCalls(source: string, language: SourceLanguage): SourceCall[] {
  const masked = maskCommentsAndStrings(source, language);
  const calls: SourceCall[] = [];
  const pattern = /[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\(/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(source)) !== null) {
    if (!isCodeMatch(masked, match)) continue;
    const callee = /^[A-Za-z_$][\w$]*/.exec(match[0])?.[0] ?? "";
    if (NON_CALLS.has(callee)) continue;
    const before = masked.slice(Math.max(0, match.index - 16), match.index);
    if (/\bfunction\s*$/.test(before)) continue;

    const open = match.index + match[0].lastIndexOf("(");
    let depth = 0;
    let close = -1;
    for (let index = open; index < masked.length; index += 1) {
      if (masked[index] === "(") depth += 1;
      if (masked[index] === ")") {
        depth -= 1;
        if (depth === 0) {
          close = index;
          break;
        }
      }
    }
    const end = close < 0 ? Math.min(source.length, open + 200) : close + 1;
    calls.push({
      text: source.slice(match.index, end),
      line: sourceLine(source, match.index),
      index: match.index,
    });
  }

  return calls;
}
