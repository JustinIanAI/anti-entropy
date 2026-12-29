import { matchArchitectureGlob, type Finding } from "@seg/core";
import { appendEvidence, astFinding } from "./ast-findings.js";
import { securityAssertions, isTestPath } from "./ast-test-quality.js";
import type { AstPathChange, AstSourceFile } from "./ast-types.js";

export async function detectNetAssertionDeletion(input: {
  changes: readonly AstPathChange[];
  targetOid: string;
  baseOid: string;
  targetFiles: ReadonlyMap<string, AstSourceFile>;
  targetFailures: ReadonlyMap<string, string>;
  neverCutPatterns: readonly string[];
  loadBase: (path: string) => Promise<AstSourceFile | null | undefined>;
}): Promise<Finding[]> {
  const records: Array<{
    change: AstPathChange;
    basePath: string;
    base: AstSourceFile;
    target?: AstSourceFile;
    baseCount: number;
    targetCount: number;
  }> = [];
  let complete = true;

  for (const change of input.changes) {
    const basePath = change.oldPath ?? change.path;
    const protectedPath = isTestPath(change.path) || isTestPath(basePath)
      || input.neverCutPatterns.some((pattern) =>
        matchArchitectureGlob(change.path, pattern) || matchArchitectureGlob(basePath, pattern));
    if (!protectedPath) continue;

    const base = await input.loadBase(basePath);
    if (base === null) continue;
    if (base === undefined) {
      complete = false;
      continue;
    }
    const baseAssertions = securityAssertions(base.parsed, base.source);
    if (baseAssertions.length === 0) continue;

    const target = input.targetFiles.get(change.path);
    if (!target && input.targetFailures.has(change.path)) {
      complete = false;
      continue;
    }
    const targetAssertions = target ? securityAssertions(target.parsed, target.source) : [];
    records.push({
      change,
      basePath,
      base,
      target,
      baseCount: baseAssertions.length,
      targetCount: targetAssertions.length,
    });
  }

  const baseTotal = records.reduce((sum, record) => sum + record.baseCount, 0);
  const targetTotal = records.reduce((sum, record) => sum + record.targetCount, 0);
  if (!complete || baseTotal <= targetTotal) return [];

  const findings: Finding[] = [];
  for (const record of records) {
    const removed = record.baseCount - record.targetCount;
    if (removed <= 0) continue;
    const firstBase = securityAssertions(record.base.parsed, record.base.source)[0];
    const finding = astFinding({
      ruleId: "gov.never-cut-assertion-removed",
      title: `net deletion of ${removed} never_cut security/permission assertion(s): ${record.baseCount} -> ${record.targetCount}`,
      path: record.basePath,
      revision: input.baseOid,
      entry: record.base.entry,
      line: firstBase?.line ?? 1,
      kind: "code_symbol",
    });
    if (record.target) {
      const firstTarget = securityAssertions(record.target.parsed, record.target.source)[0];
      appendEvidence(finding, {
        role: "counter",
        kind: "code_symbol",
        uri: `git:${input.targetOid}:${record.change.path}`,
        revision: input.targetOid,
        locator: `${record.change.path}:${firstTarget?.line ?? 1}`,
        blob_oid: record.target.entry.oid,
      });
    } else {
      appendEvidence(finding, {
        role: "missing",
        kind: "file_range",
        uri: `git:${input.targetOid}:${record.change.path}`,
        revision: input.targetOid,
        locator: record.change.path,
      });
    }
    finding.preserve = ["Do not remove or weaken security/permission assertions without an equivalent replacement."];
    findings.push(finding);
  }
  return findings;
}
