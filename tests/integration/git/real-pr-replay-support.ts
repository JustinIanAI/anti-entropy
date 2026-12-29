import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  analyzeArchitecture, analyzeDiff, analyzeQueueEvidence, analyzeQueueSequence,
  assessScope, normalizeFunctionSkeleton, type CloneFunctionEvidence,
  type QueueChange, type TrustedConfig,
} from "@seg/app";
import { findEntrypointCoverageGaps, type AstOraclePort } from "@seg/core";

export interface PullEvidence {
  number: number;
  head_oid: string;
  base_oid: string | null;
  commits: number | null;
  additions: number | null;
  deletions: number | null;
  changed_files: number | null;
  local_availability: string;
}

export interface RepositoryEvidence {
  id: string;
  repository: string;
  pull_requests: PullEvidence[];
}

export const evidence = JSON.parse(readFileSync(
  resolve(import.meta.dirname, "../../fixtures/pr-evidence.json"), "utf8",
)) as { acquired_at: string; repositories: RepositoryEvidence[] };

const manifest = JSON.parse(readFileSync(
  resolve(import.meta.dirname, "../../fixtures/reference-manifest.json"), "utf8",
)) as { repositories: Array<{ id: string; path: string }> };

export function repositoryPath(id: string, root: string): string {
  const relative = manifest.repositories.find((repository) => repository.id === id)?.path;
  if (!relative) throw new Error(`missing repository mapping: ${id}`);
  return resolve(root, relative);
}

export function gitReadonly(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
    },
  }).trimEnd();
}

export function hasCommit(cwd: string, oid: string): boolean {
  try {
    execFileSync("git", ["-C", cwd, "cat-file", "-e", `${oid}^{commit}`], {
      stdio: "ignore",
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    });
    return true;
  } catch {
    return false;
  }
}

export function readBlob(cwd: string, oid: string, path: string): string | undefined {
  try {
    return gitReadonly(cwd, ["show", `${oid}:${path}`]);
  } catch {
    return undefined;
  }
}

export function neutralConfig(projectId: string): TrustedConfig {
  return {
    architecture: { schema_version: "seg_architecture_v1", project: { id: projectId }, layers: [] },
    capabilities: { schema_version: "seg_capabilities_v1", capabilities: [] },
    budgets: { schema_version: "seg_budgets_v1" },
  };
}

function hunkRanges(diff: string, paths: Set<string>): Map<string, Array<{ start: number; end: number }>> {
  const result = new Map<string, Array<{ start: number; end: number }>>();
  let path: string | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ b/")) {
      const candidate = line.slice(6);
      path = paths.has(candidate) ? candidate : undefined;
      continue;
    }
    if (!path || !line.startsWith("@@ ")) continue;
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    const ranges = result.get(path) ?? [];
    ranges.push({ start, end: start + Math.max(count, 1) - 1 });
    result.set(path, ranges);
  }
  return result;
}

async function addSymbols(
  cwd: string, head: string, change: QueueChange, oracle: AstOraclePort,
): Promise<{ count: number; cloneFunctions: CloneFunctionEvidence[] }> {
  let count = 0;
  const cloneFunctions: CloneFunctionEvidence[] = [];
  const seenFunctions = new Set<string>();
  for (const hunk of change.hunks ?? []) {
    if (!/\.(?:ts|mts|cts|js|mjs|cjs|py)$/.test(hunk.path)) continue;
    const source = readBlob(cwd, head, hunk.path);
    if (source === undefined) continue;
    try {
      const parsed = await oracle.parse({ path: hunk.path, source });
      const functions = parsed.functions.filter((fn) =>
        fn.node.startLine <= hunk.end && fn.node.endLine >= hunk.start);
      hunk.symbols = functions.filter((fn) => fn.name).map((fn) => fn.name!);
      count += new Set(hunk.symbols).size;
      for (const fn of functions) {
        const key = `${hunk.path}:${fn.node.startLine}:${fn.node.endLine}`;
        if (seenFunctions.has(key)) continue;
        seenFunctions.add(key);
        cloneFunctions.push({
          change_id: change.id,
          path: hunk.path,
          start_line: fn.node.startLine,
          end_line: fn.node.endLine,
          tokens: normalizeFunctionSkeleton(fn, source),
        });
      }
    } catch {
      // Hunks remain usable when a language cannot be resolved; no symbol is guessed.
    }
  }
  return { count, cloneFunctions };
}

export async function diffReplay(
  cwd: string, pull: PullEvidence, oracle: AstOraclePort, withHunks = false,
): Promise<{
  metrics: Record<string, unknown>;
  change: QueueChange;
  cloneFunctions: CloneFunctionEvidence[];
}> {
  const base = pull.base_oid!;
  const head = pull.head_oid;
  const diffBase = gitReadonly(cwd, ["merge-base", base, head]);
  const config = neutralConfig(`offline-replay/${pull.number}`);
  const analysis = analyzeDiff({ cwd, diffBaseOid: diffBase, targetOid: head, config });
  const totals = Object.values(analysis.diff_buckets).reduce((sum, bucket) => ({
    additions: sum.additions + bucket.additions,
    deletions: sum.deletions + bucket.deletions,
  }), { additions: 0, deletions: 0 });
  const commits = Number(gitReadonly(cwd, ["rev-list", "--count", `${base}..${head}`]));
  const scope = assessScope({ buckets: analysis.diff_buckets, commits, budgets: config.budgets });
  const paths = new Set(analysis.files.map((file) => file.path));
  const change: QueueChange = {
    id: `pr-${pull.number}`,
    source_kind: "open_pr",
    target_content_oid: head,
    base_oid: base,
    role: "point_fix",
    health: "unknown",
    files: [...paths],
    refs: [`fixed:${head}`],
  };
  let symbolCount = 0;
  let hunkCount = 0;
  let cloneFunctions: CloneFunctionEvidence[] = [];
  if (withHunks) {
    const diff = gitReadonly(cwd, ["diff", "--no-ext-diff", "--no-textconv", "--unified=0", diffBase, head, "--"]);
    const ranges = hunkRanges(diff, paths);
    change.hunks = [...ranges].flatMap(([path, hunks]) => hunks.map((range) => ({ path, ...range })));
    hunkCount = change.hunks.length;
    const symbols = await addSymbols(cwd, head, change, oracle);
    symbolCount = symbols.count;
    cloneFunctions = symbols.cloneFunctions;
  }
  const metrics = {
    commits,
    diff_base_oid: diffBase,
    files: analysis.files.length,
    additions: totals.additions,
    deletions: totals.deletions,
    api_file_delta: pull.changed_files === null ? null : analysis.files.length - pull.changed_files,
    api_addition_delta: pull.additions === null ? null : totals.additions - pull.additions,
    api_deletion_delta: pull.deletions === null ? null : totals.deletions - pull.deletions,
    fast_lane: scope.fast_lane,
    drift: scope.drift,
    exemption_applied: scope.exemption_applied,
    scope_reasons: scope.reasons,
    findings: analysis.findings.length,
    diff_buckets: analysis.diff_buckets,
    hunk_count: hunkCount,
    symbol_count: symbolCount,
  };
  return { metrics, change, cloneFunctions };
}

export function architectureReplay(cwd: string, pull: PullEvidence, oracle: AstOraclePort): Record<string, unknown> {
  const analysis = analyzeArchitecture({
    cwd, targetOid: pull.head_oid, config: neutralConfig(`offline-arch/${pull.number}`),
  }, oracle);
  const coverage = analysis.entrypoint_coverage;
  const packageJson = JSON.parse(readBlob(cwd, pull.head_oid, "package.json") ?? "null");
  const bin = packageJson?.bin;
  const declared = typeof bin === "string" ? [bin]
    : bin && typeof bin === "object" ? Object.values(bin).filter((value): value is string => typeof value === "string") : [];
  const normalize = (path: string) => path.replace(/^\.\//, "");
  const entrypoints = new Set(coverage.entrypoints.map(normalize));
  const binMissing = declared.map(normalize).filter((path) => !entrypoints.has(path));
  const binEntries = coverage.entrypoints.filter((path) => /(^|\/)bin\//.test(path));
  const formalGap = findEntrypointCoverageGaps(coverage.entrypoints, coverage.scanned);
  return {
    tree_files: analysis.files.length,
    scanned_files: analysis.scanned_files.length,
    entrypoints: coverage.entrypoints.length,
    entrypoint_missing: coverage.missing.length,
    entrypoint_missing_paths: coverage.missing,
    entrypoint_ratio: coverage.ratio,
    declared_bin: declared.length,
    declared_bin_missing: binMissing.length,
    bin_directory_entrypoints: binEntries.length,
    formal_gap: formalGap ? 1 : 0,
    not_measured: analysis.not_measured.length,
    violations: analysis.violations.length,
    config_files: [".seg/architecture.yaml", ".seg/capabilities.yaml", ".seg/budgets.yaml"]
      .filter((path) => readBlob(cwd, pull.head_oid, path) !== undefined).length,
  };
}

export function queueReplay(changes: QueueChange[]) {
  const edges = [{
    from: "pr-12359", to: "pr-12462", kind: "depends_on" as const,
    refs: ["replay:synthetic-direct-topology"],
  }];
  const first = analyzeQueueEvidence({ changes, edges });
  const second = analyzeQueueEvidence({ changes, edges });
  const sequence = analyzeQueueSequence(first.changes, first.edges, first.relationships);
  const counts: Record<string, number> = {};
  for (const relationship of first.relationships) {
    counts[relationship.relationship] = (counts[relationship.relationship] ?? 0) + 1;
  }
  return {
    changes: first.changes.length,
    files: new Set(changes.flatMap((change) => change.files ?? [])).size,
    hunks: changes.reduce((sum, change) => sum + (change.hunks?.length ?? 0), 0),
    edges: first.edges.length,
    direct_edge_present: first.edges.some((edge) => edge.from === "pr-12359" && edge.to === "pr-12462"),
    deterministic: JSON.stringify(first) === JSON.stringify(second),
    sequence_deterministic: JSON.stringify(sequence) === JSON.stringify(
      analyzeQueueSequence(second.changes, second.edges, second.relationships)),
    relationships: counts,
    preserve: first.preserve.length,
    unknown: first.relationships.filter((item) => item.relationship === "unknown").length,
    data_gaps: first.dataGaps.length + sequence.dataGaps.length,
  };
}

export function writeSummary(path: string | undefined, summary: unknown): void {
  if (path) writeFileSync(path, `${JSON.stringify(summary, null, 2)}\n`);
}
