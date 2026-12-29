import { matchArchitectureGlob } from "@seg/core";
import { listTreeEntries, type GitTreeEntry } from "@seg/infra";
import { asList, asRecord, stringList } from "./architecture-layers.js";
import { l1Finding } from "./l1-findings.js";
import type { AnalyzeL1GovernanceRequest, L1SectionResult } from "./l1-types.js";

export function analyzeRetire(
  request: AnalyzeL1GovernanceRequest,
  entries: Map<string, GitTreeEntry>,
): L1SectionResult {
  const retiredPatterns: string[] = [...(request.retiredPaths ?? [])];
  const allowedPatterns: string[] = [];
  for (const value of asList(request.config.capabilities.capabilities)) {
    const capability = asRecord(value);
    for (const allowed of asList(capability.allowed_variants)) {
      if (typeof allowed === "string") allowedPatterns.push(allowed);
      else {
        const path = asRecord(allowed).path;
        if (typeof path === "string") allowedPatterns.push(path);
      }
    }
    if (capability.status !== "retired") continue;
    retiredPatterns.push(...stringList(capability.canonical_paths));
    retiredPatterns.push(...stringList(capability.owned_paths));
  }

  const baseEntries = request.diffBaseOid ? listTreeEntries(request.cwd, request.diffBaseOid) : undefined;
  const findings = [];
  for (const path of [...entries.keys()].sort()) {
    if (!retiredPatterns.some((pattern) => matches(pattern, path))) continue;
    if (allowedPatterns.some((pattern) => matches(pattern, path))) continue;
    if (baseEntries?.has(path)) continue;
    const entry = entries.get(path)!;
    findings.push(l1Finding(
      "retire.retired-path-reintroduced",
      `retired path reintroduced: ${path}`,
      { path, revision: request.targetOid, line: 1, entry },
      "formal_datalog",
    ));
  }
  return { findings, not_measured: [] };
}

function matches(pattern: string, path: string): boolean {
  if (!pattern) return false;
  return matchArchitectureGlob(path, pattern)
    || path === pattern.replace(/\/$/, "")
    || path.startsWith(`${pattern.replace(/\/$/, "")}/`);
}
