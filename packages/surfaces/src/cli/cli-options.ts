import { parseArgs } from "node:util";

export const USAGE = `seg <command> [options]

Commands:
  init [--cwd <dir>] [--project-id <owner/name>] [--format json|markdown]
  check [--target worktree|staged|head] [--base-oid <oid>] [--target-oid <oid>] [--level-b|--lang-level-b]
  preflight --intent <text> [--paths <a,b>] [--queue <queue.json>] [--as-of <RFC3339>]
  review-lens --pr <N> [--input <report.json|->] [--repo <owner/name>] [--format json|markdown-comment]
  verify-citations --input <verdict.json|-> --snapshot <report|snapshot.json> [--pr <N>] [--strict]
  queue inspect [--input <queue.json>|--github [--repo <owner/name>] [--worktrees]] [--as-of <RFC3339>]
  digest build [--input <queue.json|entries.json>] [--format json|markdown] [--since <RFC3339|14d|24h>] [--as-of <RFC3339>] [--min-occurrences <N>]
  plugin install --target <dir> [--host generic|claude|codex|antigravity|cursor] [--with-git-hooks]
  rule demote --rule <id> --reason <text> [--format json]
  rule feedback --input <file> [--report <report.json>] [--apply] [--as-of <RFC3339>] [--window-days <N>] [--cwd <dir>] [--format json]
    (default: dry-run; --apply writes <git-common-dir>/seg/rule-overrides.json)
  rule promote --rule <id> --evidence <file> [--cwd <dir>] [--format json]
  playbook list [--rule <id>] [--format json]
  playbook show --playbook <id> [--format json]
  self-test [--strict-self-check]
  review (alias for review-lens)
  --version
`;

export class UsageError extends Error {}

export function parseCliOptions(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      rule: { type: "string" },
      playbook: { type: "string" },
      reason: { type: "string" },
      format: { type: "string", default: "json" },
      snapshot: { type: "string" },
      input: { type: "string" },
      report: { type: "string" },
      evidence: { type: "string" },
      apply: { type: "boolean", default: false },
      "window-days": { type: "string" },
      queue: { type: "string" },
      config: { type: "string" },
      target: { type: "string" },
      "target-oid": { type: "string" },
      base: { type: "string" },
      "base-oid": { type: "string" },
      "config-base": { type: "string" },
      "expected-head": { type: "string" },
      "remote-head": { type: "string" },
      "remote-pr-head": { type: "string" },
      remote: { type: "string" },
      repository: { type: "string" },
      "captured-at": { type: "string" },
      "as-of": { type: "string" },
      since: { type: "string" },
      "min-occurrences": { type: "string" },
      github: { type: "boolean", default: false },
      worktrees: { type: "boolean", default: false },
      "github-api": { type: "string" },
      "github-token": { type: "string" },
      "native-receipt": { type: "string" },
      "receipt-diff-hash": { type: "string" },
      goal: { type: "string" },
      intent: { type: "string" },
      paths: { type: "string" },
      repo: { type: "string" },
      pr: { type: "string" },
      cwd: { type: "string" },
      "project-id": { type: "string" },
      host: { type: "string" },
      "with-git-hooks": { type: "boolean", default: false },
      "strict-self-check": { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      trial: { type: "boolean", default: false },
      "level-b": { type: "boolean", default: false },
      "lang-level-b": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
}

export type ParsedCli = ReturnType<typeof parseCliOptions>;
