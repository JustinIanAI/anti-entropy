import type { DiffBucketName } from "./numstat.js";

export type PollutionKind =
  | "runtime_tracked"
  | "credential_or_secret"
  | "absolute_path"
  | "self_bound_head_receipt"
  | "symlink_escape";

export interface PollutionSignal {
  kind: PollutionKind;
  message: string;
  line?: number;
}

export interface PollutionInput {
  path: string;
  bucket: DiffBucketName;
  content?: string;
  linkTarget?: string;
}

const RUNTIME_PREFIXES = [
  "node_modules/",
  "__pycache__/",
  ".pytest_cache/",
  ".mypy_cache/",
  ".ruff_cache/",
  ".turbo/",
  "coverage/",
  "runtime/",
  "receipts/",
  "reports/",
  "logs/",
  "tmp/",
  ".seg/cache/",
  ".seg/caches/",
  ".seg/runtime/",
  ".seg/state/",
  ".seg/receipts/",
  ".seg/reports/",
  ".seg/logs/",
];

function isRuntimePath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  if (RUNTIME_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  if (/\.schema\.json$/.test(normalized)) return false;
  return /\.(?:sqlite3?|db|db-wal|db-shm|log|pyc|pyo)$/.test(normalized)
    || /(?:^|\/)[^/]*receipt[^/]*\.json$/i.test(normalized);
}

function placeholder(value: string): boolean {
  return /(?:example|fake|dummy|placeholder|your[_-]|replace|redacted|test|changeme|<|\$\{|process\.env)/i.test(value);
}

function lineOf(content: string, offset: number): number {
  return content.slice(0, offset).split("\n").length;
}

export function symlinkEscapes(path: string, target: string): boolean {
  if (target.startsWith("/") || /^[A-Za-z]:[\\/]/.test(target) || target.startsWith("\\\\")) {
    return true;
  }
  const combined = `${path.split("/").slice(0, -1).join("/")}/${target}`;
  const parts: string[] = [];
  for (const part of combined.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return true;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return false;
}

export function detectPollution(input: PollutionInput): PollutionSignal[] {
  const signals: PollutionSignal[] = [];
  if (isRuntimePath(input.path)) {
    signals.push({ kind: "runtime_tracked", message: `runtime/cache/database/receipt artifact tracked: ${input.path}` });
  }
  if (input.linkTarget !== undefined && symlinkEscapes(input.path, input.linkTarget)) {
    signals.push({ kind: "symlink_escape", message: `tracked symlink escapes the repository: ${input.path}` });
  }
  if (!input.content) return signals;

  const content = input.content;
  const secretPatterns: RegExp[] = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g,
    /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
    /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key|password)\s*[:=]\s*["']([^"']{16,})["']/gi,
  ];
  for (const pattern of secretPatterns) {
    for (const match of content.matchAll(pattern)) {
      const value = match[1] ?? match[0];
      if (placeholder(value)) continue;
      signals.push({
        kind: "credential_or_secret",
        message: "high-confidence credential or private-key material in changed source",
        line: lineOf(content, match.index ?? 0),
      });
    }
  }

  if (["test_code", "spec_docs", "behavioral_prose"].includes(input.bucket)) {
    return signals;
  }

  const absolutePattern = /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\[^\\\s"']+)/g;
  for (const match of content.matchAll(absolutePattern)) {
    signals.push({
      kind: "absolute_path",
      message: "developer-machine absolute path leaked into tracked content",
      line: lineOf(content, match.index ?? 0),
    });
  }

  const receiptLike = /(^|\/)(?:receipts?|runtime|state)(?:\/|$)|receipt[^/]*\.json$/i.test(input.path);
  if (receiptLike) {
    const boundHead = /\bbound_head["']?\s*[:=]\s*["']?([0-9a-f]{40,64})["']?/g;
    for (const match of content.matchAll(boundHead)) {
      signals.push({
        kind: "self_bound_head_receipt",
        message: `tracked receipt carries bound_head ${match[1]}`,
        line: lineOf(content, match.index ?? 0),
      });
    }
  }
  return signals;
}
