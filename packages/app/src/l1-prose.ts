import { dirname, posix } from "node:path";
import { TextDecoder } from "node:util";
import type { Finding } from "@seg/core";
import { readBlobBuffer, type GitTreeEntry } from "@seg/infra";
import { asRecord } from "./architecture-layers.js";
import { l1Finding, uniqueStrings } from "./l1-findings.js";
import type { L1SectionResult, AnalyzeL1GovernanceRequest } from "./l1-types.js";
import {
  adrStatus,
  extractProseReferences,
  markdownAnchors,
  type ProseReference,
} from "./prose-markdown.js";

const ROOT_INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md", "CODEX.md", "GEMINI.md"];
const decoder = new TextDecoder("utf-8", { fatal: true });

export function analyzeProse(
  request: AnalyzeL1GovernanceRequest,
  entries: Map<string, GitTreeEntry>,
): L1SectionResult {
  const findings: Finding[] = [];
  const notMeasured: string[] = [];
  const texts = new Map<string, string | undefined>();
  const directories = new Set<string>();
  for (const path of entries.keys()) {
    for (const parent of parentDirectories(path)) directories.add(parent);
  }

  const readText = (path: string): string | undefined => {
    if (texts.has(path)) return texts.get(path);
    const entry = entries.get(path);
    if (!entry) return undefined;
    try {
      const text = decoder.decode(readBlobBuffer(request.cwd, entry.oid));
      texts.set(path, text);
      return text;
    } catch {
      texts.set(path, undefined);
      notMeasured.push(`prose_target_not_measured:${path}`);
      return undefined;
    }
  };

  const markdownPaths = [...entries.keys()].filter((path) => path.endsWith(".md")).sort();
  const activeAdrs: string[] = [];
  for (const path of markdownPaths) {
    const text = readText(path);
    if (text === undefined) continue;
    const adr = isAdr(path) ? adrStatus(path, text) : "active";
    if (isAdr(path) && adr === "unknown") {
      notMeasured.push(`adr_status_not_measured:${path}`);
      continue;
    }
    if (adr === "historical") continue;
    if (isAdr(path)) activeAdrs.push(path);
    const extracted = extractProseReferences(text, path);
    notMeasured.push(...extracted.issues);
    const reported = new Set<string>();
    for (const reference of extracted.references) {
      const dead = checkReference(reference, path, entries, directories, readText, notMeasured);
      const key = `${reference.line}:${reference.target}:${reference.fragment ?? reference.codeLine ?? ""}`;
      if (dead && !reported.has(key)) {
        reported.add(key);
        findings.push(l1Finding(
          "prose.dead-code-or-spec-reference",
          `dead prose reference: ${reference.raw}`,
          { path, revision: request.targetOid, line: reference.line, entry: entries.get(path) },
          "prose_ast",
        ));
      }
    }
  }

  const settings = asRecord(request.config.budgets.prose_and_docs);
  const adrLimit = numberSetting(settings.active_adr_warn_count, 12);
  if (activeAdrs.length > adrLimit && activeAdrs[0]) {
    const path = activeAdrs[0];
    findings.push(l1Finding(
      "prose.active-adr-ceiling-warning",
      `active ADR count ${activeAdrs.length} exceeds warning threshold ${adrLimit}`,
      { path, revision: request.targetOid, line: 1, entry: entries.get(path) },
    ));
  }

  const byteLimit = numberSetting(settings.repo_root_agents_md_warn_bytes, 12_000);
  for (const path of ROOT_INSTRUCTIONS) {
    const entry = entries.get(path);
    if (!entry) continue;
    const text = readText(path);
    if (text === undefined) continue;
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > byteLimit) {
      findings.push(l1Finding(
        "prose.cold-start-budget-exceeded",
        `${path} is ${bytes} bytes; warning budget is ${byteLimit}`,
        { path, revision: request.targetOid, line: 1, entry },
      ));
    }
  }
  return { findings, not_measured: uniqueStrings(notMeasured) };
}

function checkReference(
  reference: ProseReference,
  sourcePath: string,
  entries: Map<string, GitTreeEntry>,
  directories: Set<string>,
  readText: (path: string) => string | undefined,
  notMeasured: string[],
): boolean {
  const target = reference.target === "" ? sourcePath : resolveReference(sourcePath, reference.target);
  if (target === undefined) return true;
  if (!entries.has(target) && !directories.has(target)) return true;
  if (reference.codeLine) {
    const text = readText(target);
    return text === undefined || reference.codeLine > text.split(/\r?\n/).length;
  }
  if (!reference.fragment) return false;
  if (target.endsWith(".md") || target === sourcePath) {
    const text = readText(target);
    if (text === undefined) return false;
    return !markdownAnchors(text).has(reference.fragment);
  }
  if (/\.(?:ts|tsx|js|jsx|mjs|cjs|py)$/.test(target)) {
    const text = readText(target);
    if (text === undefined) return false;
    if (!hasSymbol(text, target, reference.fragment)) return true;
  } else {
    notMeasured.push(`code_symbol_not_measured:${target}#${reference.fragment}`);
  }
  return false;
}

function hasSymbol(text: string, path: string, symbol: string): boolean {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (path.endsWith(".py")) {
    return new RegExp(`^(?:async\\s+)?(?:def|class)\\s+${escaped}\\b`, "m").test(text);
  }
  return new RegExp(
    `\\b(?:function|class|interface|type|enum|const|let|var)\\s+${escaped}\\b`
    + `|^\\s*(?:(?:public|private|protected|static|async|get|set|readonly)\\s+)*${escaped}\\s*\\(`,
    "m",
  ).test(text);
}

function resolveReference(sourcePath: string, target: string): string | undefined {
  const resolved = target.startsWith("/")
    ? posix.normalize(target.slice(1))
    : posix.normalize(posix.join(dirname(sourcePath), target));
  return resolved === ".." || resolved.startsWith("../") ? undefined : resolved;
}

function parentDirectories(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

function isAdr(path: string): boolean {
  return /(?:^|\/)adr\//.test(path) || /(?:^|\/)ADR[-\d]/.test(path);
}

function numberSetting(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}
