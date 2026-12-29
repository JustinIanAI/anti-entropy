import { matchArchitectureGlob, type Finding, type LevelBOraclePort, type LevelBTarget } from "@seg/core";
import { createTreeSitterAstOracle, listTreeEntries, readBlobBuffer, type GitTreeEntry } from "@seg/infra";
import { isUnsupportedSourcePath, languageForPath } from "./level-b-ast.js";
import { analyzeLevelBSourceTree } from "./level-b-source.js";
import { analyzeLevelBVocab } from "./level-b-vocab.js";
import type { AnalyzeLevelBInput, LevelBSource, TwinGroupConfig } from "./level-b-types.js";
import type { TrustedConfig } from "./trusted-config.js";
import { l1Finding } from "./l1-findings.js";

let sharedOracle: LevelBOraclePort | undefined;

export interface LevelBGovernanceRequest {
  cwd: string;
  targetOid: string;
  config: TrustedConfig;
  enabled?: boolean;
  retiredSymbols?: readonly LevelBTarget[];
  oracle?: LevelBOraclePort;
  pathAliases?: AnalyzeLevelBInput["pathAliases"];
}

export interface LevelBGovernanceAnalysis {
  completeness: "full" | "partial" | "off";
  findings: Finding[];
  not_measured: string[];
  unresolved: Array<{ code: string; path?: string; group_id?: string }>;
  reference_count: number;
  vocabulary_drift_count: number;
}

export function levelBCacheIdentity(
  config: TrustedConfig,
  enabled: boolean,
  retiredSymbols?: readonly LevelBTarget[],
) {
  return {
    enabled,
    version: "seg-level-b-v1",
    retiredSymbols: retiredSymbols ?? [],
    capabilities: config.capabilities.capabilities,
    twinGroups: (config.architecture.formal_invariants as Record<string, unknown> | undefined)?.twin_groups ?? [],
  };
}

export async function analyzeLevelBGovernance(request: LevelBGovernanceRequest): Promise<LevelBGovernanceAnalysis> {
  const targets = request.retiredSymbols ?? capabilityTargets(request.config);
  const groups = twinGroups(request.config);
  if (request.enabled === false) {
    return {
      completeness: "off", findings: [], reference_count: 0, vocabulary_drift_count: 0,
      unresolved: [],
      not_measured: [
        ...(targets.length > 0 ? ["retire.symbol-residual-reference:level_b_off"] : []),
        ...(groups.length > 0 ? ["vocab.cross-runtime-twin-drift:level_b_off"] : []),
      ],
    };
  }

  const entries = listTreeEntries(request.cwd, request.targetOid);
  const blobCache = new Map<string, string>();
  const sources: LevelBSource[] = [];
  const unsupported: Array<{ code: string; path: string }> = [];
  for (const entry of entries.values()) {
    if (entry.type !== "blob") continue;
    if (!languageForPath(entry.path)) {
      if (isUnsupportedSourcePath(entry.path)) unsupported.push({ code: "unsupported_language", path: entry.path });
      continue;
    }
    let source = blobCache.get(entry.oid);
    if (source === undefined) {
      source = readBlobBuffer(request.cwd, entry.oid).toString("utf8");
      blobCache.set(entry.oid, source);
    }
    sources.push({ path: entry.path, source, oid: entry.oid });
  }
  const oracle = request.oracle ?? (sharedOracle ??= createTreeSitterAstOracle());
  const references = await analyzeLevelBSourceTree({ sources, targets, oracle, pathAliases: request.pathAliases });
  const vocabulary = groups.length > 0
    ? await analyzeLevelBVocab({ sources, groups, oracle, pathAliases: request.pathAliases })
    : { drift: [], unresolved: [] };
  const findings: Finding[] = [];
  const allowed = allowedPaths(request.config);
  for (const reference of references.references) {
    if (allowed.some((pattern) => matchArchitectureGlob(pattern, reference.path))) continue;
    const entry = entries.get(reference.path);
    const finding = l1Finding(
      "retire.symbol-residual-reference",
      `residual reference to retired symbol ${reference.symbol}`,
      {
        path: reference.path, revision: request.targetOid, line: reference.line,
        ...(entry ? { entry } : {}), role: "supporting",
      },
      "deterministic_lb",
    );
    finding.evidence[0] = {
      ...finding.evidence[0]!,
      target_oid: request.targetOid,
      path: reference.path,
      line: reference.line,
      symbol: reference.symbol,
      resolved_target: reference.resolved_target,
    };
    findings.push(finding);
  }
  for (const drift of vocabulary.drift) {
    const entry = entries.get(drift.path);
    const finding = l1Finding(
      "vocab.cross-runtime-twin-drift",
      `cross-runtime twin drift ${drift.group_id}; dead_literals=${drift.dead_literals.join(",") || "none"}; producer_only=${drift.producer_only.join(",") || "none"}`,
      { path: drift.path, revision: request.targetOid, line: drift.line, ...(entry ? { entry } : {}) },
      "deterministic_lb",
    );
    finding.evidence[0] = {
      ...finding.evidence[0]!,
      target_oid: request.targetOid,
      path: drift.path,
      line: drift.line,
    };
    findings.push(finding);
  }
  const notMeasured: string[] = [];
  if (targets.length > 0 && (references.unresolved.length > 0 || unsupported.length > 0)) {
    notMeasured.push("retire.symbol-residual-reference:unresolved_files");
  }
  for (const unresolved of vocabulary.unresolved) {
    notMeasured.push(`vocab.cross-runtime-twin-drift:insufficient:${unresolved.group_id}:${unresolved.code}`);
  }
  return {
    completeness: references.unresolved.length > 0 || unsupported.length > 0 || vocabulary.unresolved.length > 0 ? "partial" : "full",
    findings,
    not_measured: [...new Set(notMeasured)].sort(),
    unresolved: [
      ...references.unresolved.map((item) => ({ code: item.code, path: item.path })),
      ...unsupported,
      ...vocabulary.unresolved.map((item) => ({ code: item.code, path: item.path, group_id: item.group_id })),
    ],
    reference_count: references.references.length,
    vocabulary_drift_count: vocabulary.drift.length,
  };
}

function capabilityTargets(config: TrustedConfig): LevelBTarget[] {
  const targets: LevelBTarget[] = [];
  for (const raw of config.capabilities.capabilities) {
    if (!raw || typeof raw !== "object") continue;
    const capability = raw as Record<string, unknown>;
    if (capability.status !== "retiring" && capability.status !== "retired") continue;
    const paths = stringList(capability.canonical_paths);
    for (const symbol of stringList(capability.exported_symbols)) {
      targets.push({ symbol, ...(paths.length > 0 ? { canonical_paths: paths } : {}) });
    }
  }
  return targets;
}

function allowedPaths(config: TrustedConfig): string[] {
  const paths: string[] = [];
  for (const raw of config.capabilities.capabilities) {
    if (!raw || typeof raw !== "object") continue;
    const capability = raw as Record<string, unknown>;
    for (const variant of Array.isArray(capability.allowed_variants) ? capability.allowed_variants : []) {
      if (typeof variant === "string") paths.push(variant);
      else if (variant && typeof variant === "object") {
        const path = (variant as Record<string, unknown>).path;
        if (typeof path === "string") paths.push(path);
      }
    }
  }
  return paths;
}

function twinGroups(config: TrustedConfig): TwinGroupConfig[] {
  const formal = config.architecture.formal_invariants as Record<string, unknown> | undefined;
  const groups = formal?.twin_groups;
  if (!Array.isArray(groups)) return [];
  return groups.filter((raw): raw is Record<string, unknown> => Boolean(raw && typeof raw === "object")).map((raw) => ({
    id: String(raw.id ?? "unnamed"),
    producers: stringList(raw.producers),
    consumers: stringList(raw.consumers),
    allowed_variants: stringList(raw.allowed_variants),
  }));
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
