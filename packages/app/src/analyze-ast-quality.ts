import {
  parseDiff,
  type AstOraclePort,
  type DetectorError,
  type Finding,
} from "@seg/core";
import {
  createTreeSitterAstOracle,
  diffNameStatus,
  diffNumstat,
  listTreeEntries,
  readTreeEntry,
} from "@seg/infra";
import { astFinding, appendEvidence } from "./ast-findings.js";
import { loadAstGitFile } from "./ast-loader.js";
import { detectNetAssertionDeletion } from "./ast-net-deletion.js";
import {
  createNgrams,
  jaccardSimilarity,
  lshCandidatePairs,
  minHashSignature,
  normalizeFunctionSkeleton,
} from "./ast-similarity.js";
import { inspectTestFile, isTestPath } from "./ast-test-quality.js";
import type {
  AnalyzeAstQualityRequest,
  AstPathChange,
  AstQualityAnalysis,
  AstSourceFile,
} from "./ast-types.js";
import { uniqueStrings } from "./l1-findings.js";

interface FunctionRecord {
  id: string;
  file: AstSourceFile;
  fn: AstSourceFile["parsed"]["functions"][number];
  grams: Set<string>;
  signature: number[];
}

const AST_PATH = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs|py)$/i;

function resolveChanges(request: AnalyzeAstQualityRequest, targetPaths: string[]): AstPathChange[] {
  if (request.changes) return [...request.changes];
  if (request.changedPaths) {
    return [...new Set(request.changedPaths)].map((path) => ({ path }));
  }
  if (!request.diffBaseOid) return targetPaths.map((path) => ({ path }));
  const diff = parseDiff(
    diffNumstat(request.cwd, request.diffBaseOid, request.targetOid),
    diffNameStatus(request.cwd, request.diffBaseOid, request.targetOid),
  );
  return diff.map((file) => ({ path: file.path, oldPath: file.oldPath, status: file.status }));
}

export async function analyzeAstQuality(request: AnalyzeAstQualityRequest): Promise<AstQualityAnalysis> {
  const oracle: AstOraclePort = request.oracle ?? createTreeSitterAstOracle();
  const notMeasured: string[] = [];
  const detectorErrors: DetectorError[] = [];
  const oracleErrors = new Set<string>();
  const onParseError = (code: string, error: unknown, path: string, base: boolean) => {
    const detectorId = code === "unsupported_language" ? "ast_unsupported"
      : code === "syntax_error" ? "ast_parse"
        : code === "decode_error" ? "ast_decode" : "ast_oracle";
    const detail = error instanceof Error ? error.message : String(error);
    const message = detectorId === "ast_oracle"
      ? `${code}: ${detail}`
      : `${base ? "base" : "target"}:${path}:${code}: ${detail}`;
    const key = `${detectorId}:${message}`;
    if (oracleErrors.has(key)) return;
    oracleErrors.add(key);
    detectorErrors.push({ detector_id: detectorId, message });
  };

  const entries = listTreeEntries(request.cwd, request.targetOid);
  const targetFiles = new Map<string, AstSourceFile>();
  const targetFailures = new Map<string, string>();
  for (const [path, entry] of entries) {
    if (entry.type !== "blob" || !AST_PATH.test(path)) continue;
    const loaded = await loadAstGitFile({
      cwd: request.cwd,
      revision: request.targetOid,
      path,
      entry,
      oracle,
      notMeasured,
      onParseError,
    });
    if (loaded.file) targetFiles.set(path, loaded.file);
    if (loaded.errorCode) targetFailures.set(path, loaded.errorCode);
  }

  const changes = resolveChanges(request, [...targetFiles.keys()]);
  const changedPaths = new Set(changes.map((change) => change.path));
  const baseCache = new Map<string, Promise<AstSourceFile | null | undefined>>();
  const loadBase = (path: string): Promise<AstSourceFile | null | undefined> => {
    const cached = baseCache.get(path);
    if (cached) return cached;
    const promise = (async () => {
      if (!request.diffBaseOid || !AST_PATH.test(path)) return null;
      const entry = readTreeEntry(request.cwd, request.diffBaseOid, path);
      if (!entry || entry.type !== "blob") return null;
      const loaded = await loadAstGitFile({
        cwd: request.cwd,
        revision: request.diffBaseOid!,
        path,
        entry,
        oracle,
        notMeasured,
        base: true,
        onParseError,
      });
      return loaded.file;
    })();
    baseCache.set(path, promise);
    return promise;
  };

  const options = {
    minJaccard: request.options?.minJaccard ?? 0.55,
    minOtherFiles: request.options?.minOtherFiles ?? 2,
    minGrams: request.options?.minGrams ?? 12,
    bands: request.options?.minHashBands ?? 16,
    rows: request.options?.minHashRows ?? 4,
  };
  const records: FunctionRecord[] = [];
  for (const file of targetFiles.values()) {
    for (const fn of file.parsed.functions) {
      const tokens = normalizeFunctionSkeleton(fn, file.source);
      const grams = createNgrams(tokens);
      records.push({
        id: `${file.path}:${fn.node.startIndex}`,
        file,
        fn,
        grams,
        signature: minHashSignature(grams),
      });
    }
  }

  const indexed = records.filter((record) => record.grams.size >= options.minGrams);
  const adjacency = new Map<string, Array<{ other: FunctionRecord; similarity: number }>>();
  for (const [leftId, rightId] of lshCandidatePairs(indexed, options.bands, options.rows)) {
    const left = indexed.find((record) => record.id === leftId)!;
    const right = indexed.find((record) => record.id === rightId)!;
    if (left.file.path === right.file.path) continue;
    const similarity = jaccardSimilarity(left.grams, right.grams);
    if (similarity < options.minJaccard) continue;
    for (const [source, target] of [[left, right], [right, left]] as const) {
      adjacency.set(source.id, [...(adjacency.get(source.id) ?? []), { other: target, similarity }]);
    }
  }

  const findings: Finding[] = [];
  let eligibleFunctions = 0;
  for (const record of records) {
    if (!changedPaths.has(record.file.path)) continue;
    if (request.diffBaseOid) {
      const base = await loadBase(changes.find((change) => change.path === record.file.path)?.oldPath
        ?? record.file.path);
      if (base) {
        const before = new Set(base.parsed.functions.map((fn) =>
          `${fn.name ?? ""}\0${base.source.slice(fn.node.startIndex, fn.node.endIndex)}`));
        const raw = `${record.fn.name ?? ""}\0${record.file.source.slice(record.fn.node.startIndex, record.fn.node.endIndex)}`;
        if (before.has(raw)) continue;
      }
    }
    eligibleFunctions += 1;
    const candidates = (adjacency.get(record.id) ?? []).sort((left, right) =>
      right.similarity - left.similarity
      || left.other.file.path.localeCompare(right.other.file.path)
      || left.other.fn.node.startLine - right.other.fn.node.startLine);
    const otherPaths = new Set(candidates.map((candidate) => candidate.other.file.path));
    if (otherPaths.size < options.minOtherFiles) continue;

    const primary = record.file;
    const title = `AST clone candidate resembles ${candidates.length} function(s) across ${otherPaths.size} other file(s)`;
    const finding = astFinding({
      ruleId: "cluster.boilerplate-clone-wave",
      title,
      path: primary.path,
      revision: request.targetOid,
      entry: primary.entry,
      line: record.fn.node.startLine,
      endLine: record.fn.node.endLine,
      kind: "code_symbol",
    });
    finding.evidence[0]!.ast_jaccard = candidates[0]?.similarity;
    for (const candidate of candidates.slice(0, 12)) {
      const other = candidate.other;
      appendEvidence(finding, {
        role: "supporting",
        kind: "code_symbol",
        uri: `git:${request.targetOid}:${other.file.path}`,
        revision: request.targetOid,
        locator: `${other.file.path}:${other.fn.node.startLine}-${other.fn.node.endLine}`,
        blob_oid: other.file.entry.oid,
        ast_jaccard: Number(candidate.similarity.toFixed(4)),
      });
    }
    finding.preserve = ["structural candidate only; not a claim of semantic equivalence"];
    findings.push(finding);
  }

  for (const file of targetFiles.values()) {
    if (!changedPaths.has(file.path) || !isTestPath(file.path)) continue;
    for (const issue of inspectTestFile(file.parsed, file.source)) {
      findings.push(astFinding({
        ruleId: "verify.stateless-mock-or-empty-test",
        title: issue.title,
        path: file.path,
        revision: request.targetOid,
        entry: file.entry,
        line: issue.line,
        kind: "code_symbol",
      }));
    }
  }

  const neverCutPatterns = (request.config.architecture.layers ?? [])
    .filter((layer) => layer.never_cut === true)
    .flatMap((layer) => Array.isArray(layer.paths) ? layer.paths : []);
  if (request.diffBaseOid && neverCutPatterns.length > 0) {
    findings.push(...await detectNetAssertionDeletion({
      changes,
      targetOid: request.targetOid,
      baseOid: request.diffBaseOid,
      targetFiles,
      targetFailures,
      neverCutPatterns: neverCutPatterns.filter((pattern) => typeof pattern === "string"),
      loadBase,
    }));
  }

  findings.sort((left, right) => left.evidence[0]?.locator.localeCompare(right.evidence[0]?.locator ?? "")
    || left.rule_id.localeCompare(right.rule_id));
  return {
    findings,
    not_measured: uniqueStrings(notMeasured),
    detector_errors: detectorErrors,
    stats: {
      target_files: targetFiles.size,
      target_functions: records.length,
      eligible_functions: eligibleFunctions,
      changed_files: changes.length,
    },
  };
}
