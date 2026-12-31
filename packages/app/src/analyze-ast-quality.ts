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
  readBlobBuffersBatch,
  readTreeEntry,
} from "@seg/infra";
import {
  createCloneQueryIndex,
  matchFileAgainstQueries,
  registerChangedFunctions,
  type CloneQueryOptions,
} from "./ast-clone-query.js";
import { astFinding, appendEvidence } from "./ast-findings.js";
import { loadAstGitFile } from "./ast-loader.js";
import { detectNetAssertionDeletion } from "./ast-net-deletion.js";
import { inspectTestFile, isTestPath } from "./ast-test-quality.js";
import type {
  AnalyzeAstQualityRequest,
  AstPathChange,
  AstQualityAnalysis,
  AstSourceFile,
} from "./ast-types.js";
import { uniqueStrings } from "./l1-findings.js";

const AST_PATH = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs|py)$/i;

function languageFamily(path: string): "python" | "ecmascript" | null {
  if (/\.py$/i.test(path)) return "python";
  if (/\.tsx$/i.test(path)) return null;
  if (/\.(?:[cm]?ts|[cm]?jsx?)$/i.test(path)) return "ecmascript";
  return null;
}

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
  const astEntries = [...entries.entries()].filter(
    ([path, entry]) => entry.type === "blob" && AST_PATH.test(path),
  );
  const changes = resolveChanges(request, astEntries.map(([path]) => path));
  const changedPaths = new Set(changes.map((change) => change.path));
  const oldPathByTarget = new Map(changes.map((change) => [change.path, change.oldPath ?? change.path]));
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

  const options: CloneQueryOptions = {
    minJaccard: request.options?.minJaccard ?? 0.55,
    minOtherFiles: request.options?.minOtherFiles ?? 2,
    minGrams: request.options?.minGrams ?? 12,
    bands: request.options?.minHashBands ?? 16,
    rows: request.options?.minHashRows ?? 4,
  };

  const changedFiles = new Map<string, AstSourceFile>();
  const targetFailures = new Map<string, string>();
  const queryIndex = createCloneQueryIndex();
  const findings: Finding[] = [];
  let targetFilesCount = 0;
  let targetFunctionsCount = 0;
  let eligibleFunctions = 0;

  for (const [path, entry] of astEntries) {
    if (!changedPaths.has(path)) continue;
    const loaded = await loadAstGitFile({
      cwd: request.cwd,
      revision: request.targetOid,
      path,
      entry,
      oracle,
      notMeasured,
      onParseError,
    });
    if (loaded.errorCode) targetFailures.set(path, loaded.errorCode);
    if (!loaded.file) continue;

    const file = loaded.file;
    changedFiles.set(path, file);
    targetFilesCount += 1;
    targetFunctionsCount += file.parsed.functions.length;

    let beforeRaw: Set<string> | undefined;
    if (request.diffBaseOid) {
      const base = await loadBase(oldPathByTarget.get(path) ?? path);
      if (base) {
        beforeRaw = new Set(base.parsed.functions.map((fn) =>
          `${fn.name ?? ""}\0${base.source.slice(fn.node.startIndex, fn.node.endIndex)}`));
      }
    }
    eligibleFunctions += registerChangedFunctions(queryIndex, file, beforeRaw, options);

    if (isTestPath(file.path)) {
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
  }

  const neverCutPatterns = (request.config.architecture.layers ?? [])
    .filter((layer) => layer.never_cut === true)
    .flatMap((layer) => Array.isArray(layer.paths) ? layer.paths : []);
  if (request.diffBaseOid && neverCutPatterns.length > 0) {
    findings.push(...await detectNetAssertionDeletion({
      changes,
      targetOid: request.targetOid,
      baseOid: request.diffBaseOid,
      targetFiles: changedFiles,
      targetFailures,
      neverCutPatterns: neverCutPatterns.filter((pattern) => typeof pattern === "string"),
      loadBase,
    }));
  }

  if (queryIndex.queries.length > 0) {
    for (const file of changedFiles.values()) {
      matchFileAgainstQueries(file, queryIndex, options);
    }
  }
  changedFiles.clear();
  baseCache.clear();

  if (queryIndex.queries.length > 0) {
    const queryFamilies = new Set(
      queryIndex.queries.map((query) => languageFamily(query.path)).filter((family) => family !== null),
    );
    const unchangedEntries = astEntries.filter(([path]) => {
      if (changedPaths.has(path)) return false;
      const family = languageFamily(path);
      return family !== null && queryFamilies.has(family);
    });
    const BATCH_SIZE = 128;
    for (let index = 0; index < unchangedEntries.length; index += BATCH_SIZE) {
      const chunk = unchangedEntries.slice(index, index + BATCH_SIZE);
      const batch = readBlobBuffersBatch(request.cwd, chunk.map(([, entry]) => entry.oid));
      for (const [path, entry] of chunk) {
        const loaded = await loadAstGitFile({
          cwd: request.cwd,
          revision: request.targetOid,
          path,
          entry,
          blobBuffer: batch.get(entry.oid),
          oracle,
          notMeasured,
          onParseError,
        });
        if (!loaded.file) continue;
        targetFilesCount += 1;
        targetFunctionsCount += loaded.file.parsed.functions.length;
        matchFileAgainstQueries(loaded.file, queryIndex, options);
      }
    }
  }

  for (const query of queryIndex.queries) {
    const candidates = [...query.matches.values()].sort((left, right) =>
      right.similarity - left.similarity
      || left.path.localeCompare(right.path)
      || left.startLine - right.startLine);
    const otherPaths = new Set(candidates.map((candidate) => candidate.path));
    if (otherPaths.size < options.minOtherFiles) continue;

    const title = `AST clone candidate resembles ${candidates.length} function(s) across ${otherPaths.size} other file(s)`;
    const finding = astFinding({
      ruleId: "cluster.boilerplate-clone-wave",
      title,
      path: query.path,
      revision: request.targetOid,
      entry: query.entry,
      line: query.startLine,
      endLine: query.endLine,
      kind: "code_symbol",
    });
    finding.evidence[0]!.ast_jaccard = candidates[0]?.similarity;
    for (const candidate of candidates.slice(0, 12)) {
      appendEvidence(finding, {
        role: "supporting",
        kind: "code_symbol",
        uri: `git:${request.targetOid}:${candidate.path}`,
        revision: request.targetOid,
        locator: `${candidate.path}:${candidate.startLine}-${candidate.endLine}`,
        blob_oid: candidate.entry.oid,
        ast_jaccard: Number(candidate.similarity.toFixed(4)),
      });
    }
    finding.preserve = ["structural candidate only; not a claim of semantic equivalence"];
    findings.push(finding);
  }

  findings.sort((left, right) => left.evidence[0]?.locator.localeCompare(right.evidence[0]?.locator ?? "")
    || left.rule_id.localeCompare(right.rule_id));
  return {
    findings,
    not_measured: uniqueStrings(notMeasured),
    detector_errors: detectorErrors,
    stats: {
      target_files: targetFilesCount,
      target_functions: targetFunctionsCount,
      eligible_functions: eligibleFunctions,
      changed_files: changes.length,
    },
  };
}
