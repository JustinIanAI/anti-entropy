import { matchArchitectureGlob, normalizeTreePath } from "@seg/core/architecture-paths";
import type { PreflightCapability } from "./preflight-contracts.js";
import type { QueueChange } from "./queue-contracts.js";

export function compareAsOf(left: string, right: string): number {
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
    return leftTime - rightTime;
  }
  return left.localeCompare(right);
}

const WEAK_WORDS = new Set([
  "a", "an", "and", "the", "for", "with", "without", "reuse", "use", "using", "add", "adding",
  "change", "changes", "modify", "update", "implement", "implementation", "fix", "fixed", "handling",
]);

export interface PreflightQuery {
  intent: string;
  paths: string[];
  tokens: Set<string>;
  hasQuery: boolean;
}

export function buildQuery(intent: string | undefined, paths: string[]): PreflightQuery {
  const text = intent?.trim() ?? "";
  return {
    intent: text,
    paths: paths.map(normalizeTreePath).sort(),
    tokens: tokenize(text),
    hasQuery: Boolean(text || paths.length),
  };
}

export function tokenize(value: string): Set<string> {
  return new Set(value.normalize("NFKC").toLowerCase().split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !WEAK_WORDS.has(token)));
}

export function pathMatches(path: string, pattern: string): boolean {
  const left = normalizeTreePath(path);
  const right = normalizeTreePath(pattern);
  if (!left || !right) return false;
  if (matchArchitectureGlob(left, right)) return true;
  const directory = right.replace(/\/$/, "");
  return !/[*{}?]/.test(directory) && left.startsWith(`${directory}/`);
}

export function pathsOverlap(left: string[], right: string[]): boolean {
  return left.some((candidate) => right.some((existing) =>
    pathMatches(candidate, existing) || pathMatches(existing, candidate)));
}

export interface CapabilityMatch {
  matchedPaths: string[];
  confidence: "high" | "medium";
}

export function matchCapability(capability: PreflightCapability, query: PreflightQuery): CapabilityMatch | null {
  if (!query.hasQuery) return null;
  const canonicalPaths = [...(capability.canonical_paths ?? []), ...(capability.owned_paths ?? [])];
  const matchedPaths = canonicalPaths.filter((pattern) =>
    query.paths.some((path) => pathMatches(path, pattern)));
  if (matchedPaths.length) return { matchedPaths, confidence: "high" };

  if ((capability.exported_symbols ?? []).some((symbol) => query.intent.includes(symbol))) {
    return { matchedPaths: [], confidence: "high" };
  }
  const tokens = tokenize([
    capability.id,
    capability.name ?? "",
    ...(capability.topics ?? []),
  ].join(" "));
  const overlap = [...tokens].filter((token) => query.tokens.has(token)).length;
  if (tokens.size > 0 && overlap >= Math.min(2, tokens.size)) {
    return { matchedPaths: [], confidence: "medium" };
  }
  return null;
}

export function changeRelevant(change: QueueChange, query: PreflightQuery): boolean {
  if (!query.hasQuery) return true;
  if (pathsOverlap(query.paths, change.files ?? [])) return true;
  const changePaths = (change.hunks ?? []).map((hunk) => hunk.path);
  if (pathsOverlap(query.paths, changePaths)) return true;
  if ((change.symbols ?? []).some((symbol) => query.intent.includes(symbol))) return true;
  for (const topic of change.topics ?? []) {
    const tokens = tokenize(topic);
    const overlap = [...tokens].filter((token) => query.tokens.has(token)).length;
    if (tokens.size > 0 && overlap >= Math.min(2, tokens.size)) return true;
  }
  return false;
}

export interface GatewayRule {
  id: string;
  from_layers: string[];
  protected_sink_pattern?: string;
  must_pass_through: string[];
}

export function gatewayRelevant(rule: GatewayRule, layers: Array<{ id: string; paths: string[] }>, query: PreflightQuery): boolean {
  if (query.paths.length) {
    return layers.some((layer) => rule.from_layers.includes(layer.id)
      && query.paths.some((path) => layer.paths.some((pattern) => pathMatches(path, pattern))));
  }
  if (query.intent.toLowerCase().includes("gateway")) return true;
  if (!rule.protected_sink_pattern) return false;
  try {
    return new RegExp(rule.protected_sink_pattern, "i").test(query.intent);
  } catch {
    return false;
  }
}
