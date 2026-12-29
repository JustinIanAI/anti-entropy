import {
  classifyDiffPath,
  detectPollution,
  parseDiff,
  summarizeDiff,
  type DiffBucketName,
  type DiffBuckets,
  type DiffFile,
  type Finding,
} from "@seg/core";
import {
  diffNameStatus,
  diffNumstat,
  listTreeEntries,
  readBlobBuffer,
  type GitTreeEntry,
} from "@seg/infra";
import { createDeterministicFinding } from "./diff-findings.js";
import type { TrustedConfig } from "./trusted-config.js";

export interface AnalyzeDiffRequest {
  cwd: string;
  diffBaseOid: string;
  targetOid: string;
  config: TrustedConfig;
  mechanicalCallerGlobs?: readonly string[];
}

export interface AnalyzedDiffFile extends DiffFile {
  bucket: DiffBucketName;
}

export interface DiffAnalysis {
  files: AnalyzedDiffFile[];
  diff_buckets: DiffBuckets;
  findings: Finding[];
  detector_errors: [];
}

function isPolicyPath(path: string | undefined): boolean {
  return path === ".seg" || path?.startsWith(".seg/") === true;
}

function evidenceFor(
  file: DiffFile,
  targetOid: string,
  diffBaseOid: string,
  targetEntries: Map<string, GitTreeEntry>,
  baseEntries: Map<string, GitTreeEntry>,
  preferOldPath = false,
): { path: string; revision: string; entry?: GitTreeEntry } {
  if (!preferOldPath) {
    const target = targetEntries.get(file.path);
    if (target) return { path: file.path, revision: targetOid, entry: target };
  }
  const oldPath = file.oldPath ?? file.path;
  return {
    path: oldPath,
    revision: diffBaseOid,
    entry: baseEntries.get(oldPath) ?? baseEntries.get(file.path),
  };
}

function configuredBehavioralGlobs(config: TrustedConfig): string[] | undefined {
  const value = config.architecture.project.behavioral_prose_globs;
  return Array.isArray(value)
    ? value.filter((glob): glob is string => typeof glob === "string")
    : undefined;
}

export function analyzeDiff(request: AnalyzeDiffRequest): DiffAnalysis {
  const { cwd, diffBaseOid, targetOid, config } = request;
  const classifyOptions = {
    behavioralGlobs: configuredBehavioralGlobs(config),
    mechanicalCallerGlobs: request.mechanicalCallerGlobs,
  };
  const parsed = parseDiff(
    diffNumstat(cwd, diffBaseOid, targetOid),
    diffNameStatus(cwd, diffBaseOid, targetOid),
  );
  const files = parsed.map((file) => ({ ...file, bucket: classifyDiffPath(file.path, classifyOptions) }));
  const diffBuckets = summarizeDiff(parsed, classifyOptions);
  const targetEntries = listTreeEntries(cwd, targetOid);
  const baseEntries = listTreeEntries(cwd, diffBaseOid);
  const findings: Finding[] = [];

  for (const file of files) {
    const touchesPolicy = isPolicyPath(file.path) || isPolicyPath(file.oldPath);
    if (touchesPolicy) {
      const evidence = evidenceFor(
        file,
        targetOid,
        diffBaseOid,
        targetEntries,
        baseEntries,
        !isPolicyPath(file.path) && isPolicyPath(file.oldPath),
      );
      findings.push(createDeterministicFinding(
        "gov.policy-or-baseline-mutation",
        `.seg policy or baseline mutation: ${file.oldPath ? `${file.oldPath} -> ` : ""}${file.path}`,
        evidence,
      ));
    }

    if (file.status === "deleted") continue;
    const evidence = evidenceFor(file, targetOid, diffBaseOid, targetEntries, baseEntries);
    if (evidence.revision !== targetOid || !evidence.entry || evidence.entry.type !== "blob") continue;
    const entry = evidence.entry;
    const symlink = entry.mode === "120000";
    const content = file.binary && !symlink ? undefined : readBlobBuffer(cwd, entry.oid);
    const signals = detectPollution({
      path: file.path,
      bucket: file.bucket,
      ...(symlink
        ? { linkTarget: content?.toString("utf8") ?? "" }
        : { content: content?.toString("utf8") }),
    });
    for (const signal of signals) {
      findings.push(createDeterministicFinding(
        "pollute.runtime-or-secret-tracked",
        `${signal.kind}: ${signal.message}`,
        { ...evidence, ...(signal.line ? { line: signal.line } : {}) },
      ));
    }
  }

  return {
    files,
    diff_buckets: diffBuckets,
    findings,
    detector_errors: [],
  };
}
