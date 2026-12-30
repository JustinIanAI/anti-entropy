import {
  executeVerifyTree,
  runDetectorSafely,
  validateReportSemantics,
  type EvaluationReport,
  type Finding,
  type VerifyTreeNode,
} from "@seg/core";
import { readVerificationCache, runGit, writeVerificationCache } from "@seg/infra";
import { analyzeArchitecture } from "./analyze-architecture.js";
import { analyzeAstQuality } from "./analyze-ast-quality.js";
import type { AstQualityAnalysis, AstQualityOptions } from "./ast-types.js";
import type { ArchitectureAnalysis, AnalyzeArchitectureRequest } from "./architecture-types.js";
import { analyzeDiff, type DiffAnalysis } from "./analyze-diff.js";
import { analyzeL1Governance, type L1GovernanceAnalysis } from "./analyze-l1-governance.js";
import { analyzeLevelBGovernance, levelBCacheIdentity, type LevelBGovernanceAnalysis } from "./level-b-governance.js";
import type { LevelBTarget } from "@seg/core";
import {
  assembleEvaluationReport,
  type ReportCompleteness,
  type ReportReasoningInput,
} from "./report-assembler.js";
import type { TrustedConfig } from "./trusted-config.js";
import { createVerificationInputHash } from "./verification-cache-key.js";
import { createVerificationRuleState } from "./verification-rule-state.js";
import type { SnapshotBinding } from "@seg/core";
import { cacheSafeReport, withLiveCompleteness } from "./volatile-completeness.js";

export interface VerifySnapshotRequest {
  cwd: string;
  snapshot: SnapshotBinding;
  config: TrustedConfig;
  targetOid: string;
  changedPaths?: readonly string[];
  externalInputDigest?: string;
  pathAliases?: AnalyzeArchitectureRequest["pathAliases"];
  allowedAdapterImports?: readonly string[];
  scannedPaths?: readonly string[];
  mechanicalCallerGlobs?: readonly string[];
  capturedAt?: string;
  asOf?: string;
  retiredPaths?: readonly string[];
  retiredSymbols?: readonly LevelBTarget[];
  levelB?: boolean;
  astOptions?: AstQualityOptions;
  telemetry?: EvaluationReport["telemetry"];
  completeness?: ReportCompleteness;
  mode?: EvaluationReport["mode"];
  reasoning?: ReportReasoningInput;
  useCache?: boolean;
  detectors?: {
    diff?: () => DiffAnalysis;
    architecture?: () => ArchitectureAnalysis;
  };
}

const NODES: VerifyTreeNode[] = [
  { id: "input_guard", level: "L0", depends_on: [], required: true },
  { id: "diff_governance", level: "L0", depends_on: ["input_guard"], required: true },
  { id: "architecture_global", level: "L0", depends_on: ["input_guard"], required: true },
  { id: "l1_governance", level: "L1", depends_on: ["diff_governance"], required: true },
  { id: "ast_level_a", level: "L0", depends_on: ["diff_governance"], required: true },
];

function isCachedReport(value: unknown): value is EvaluationReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const report = value as Partial<EvaluationReport>;
  return report.schema_version === "seg_evaluation_report_v1"
    && typeof report.snapshot === "object"
    && typeof report.verify_tree_summary === "object"
    && Array.isArray(report.findings)
    && Array.isArray(report.detector_errors)
    && Array.isArray(report.missing)
    && Array.isArray(report.root_causes)
    && Array.isArray(report.ambiguous_obligations)
    && typeof report.data_completeness === "object"
    && validateReportSemantics(report as EvaluationReport).length === 0;
}

export async function verifySnapshot(request: VerifySnapshotRequest): Promise<EvaluationReport> {
  const { snapshot, config, targetOid } = request;
  let reasoning = request.reasoning;
  if (reasoning?.commits === undefined && snapshot.diff_base_oid) {
    try {
      const commits = Number.parseInt(
        runGit(request.cwd, ["rev-list", "--count", `${snapshot.diff_base_oid}..${targetOid}`]),
        10,
      );
      if (Number.isFinite(commits)) reasoning = { ...reasoning, commits };
    } catch {
    }
  }
  const cacheEnabled = request.useCache !== false && request.detectors === undefined;
  const inputHash = createVerificationInputHash({
    changedPaths: request.changedPaths ?? [],
    externalInputDigest: request.externalInputDigest ?? snapshot.pr_goal_anchor,
    options: {
      pathAliases: request.pathAliases,
      allowedAdapterImports: request.allowedAdapterImports,
      scannedPaths: request.scannedPaths,
      mechanicalCallerGlobs: request.mechanicalCallerGlobs,
      asOf: request.asOf ?? request.capturedAt ?? snapshot.captured_at,
      retiredPaths: request.retiredPaths,
      levelB: levelBCacheIdentity(config, request.levelB === true, request.retiredSymbols),
      astOptions: request.astOptions ?? null,
      reasoning: reasoning ?? null,
    },
  });
  const { ruleOverrides, cacheKey } = createVerificationRuleState(request.cwd, {
    snapshot, inputHash, targetOid, config,
  });
  let cacheIssues: string[] = [];

  if (cacheEnabled) {
    try {
      const cached = readVerificationCache(request.cwd, cacheKey);
      cacheIssues = cached.issues;
      if (cached.hit && isCachedReport(cached.value)) {
        const cachedReport = { ...cached.value };
        delete cachedReport.telemetry;
        return withLiveCompleteness({
          ...cachedReport,
          snapshot: {
            ...cachedReport.snapshot,
            captured_at: request.capturedAt ?? snapshot.captured_at,
          },
          ...(request.telemetry ? { telemetry: request.telemetry } : {}),
        }, request.completeness);
      }
    } catch (error) {
      cacheIssues.push(`cache_read_error:${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (!snapshot.config_base_oid || !snapshot.diff_base_oid || !snapshot.target_content_oid) {
    return assembleEvaluationReport({
      snapshot,
      records: [],
      notMeasured: cacheIssues,
      capturedAt: request.capturedAt,
      telemetry: request.telemetry,
      completeness: request.completeness,
      mode: request.mode,
      reasoning,
      budgets: config.budgets,
      ruleOverrides,
    });
  }

  let diff: DiffAnalysis | undefined;
  let architecture: ArchitectureAnalysis | undefined;
  let l1: L1GovernanceAnalysis | undefined;
  let levelB: LevelBGovernanceAnalysis | undefined;
  let ast: AstQualityAnalysis | undefined;
  const execution = await executeVerifyTree<Finding>(NODES, {
    changedPaths: request.changedPaths ?? [],
    externalInputDigest: request.externalInputDigest ?? snapshot.pr_goal_anchor,
    roots: ["input_guard"],
  }, async (node) => {
    if (node.id === "input_guard") return { outcome: "fact" as const, findings: [] };

    if (node.id === "diff_governance") {
      const run = await runDetectorSafely("diff_governance", () => {
        diff = request.detectors?.diff
          ? request.detectors.diff()
          : analyzeDiff({
              cwd: request.cwd,
              diffBaseOid: snapshot.diff_base_oid!,
              targetOid,
              config,
              mechanicalCallerGlobs: request.mechanicalCallerGlobs,
            });
        return diff.findings;
      });
      if (run.outcome === "error") throw new Error(run.error);
      return { outcome: "fact" as const, findings: run.findings };
    }

    if (node.id === "l1_governance") {
      l1 = analyzeL1Governance({
        cwd: request.cwd,
        targetOid,
        diffBaseOid: snapshot.diff_base_oid!,
        config,
        asOf: request.asOf ?? request.capturedAt ?? snapshot.captured_at,
        retiredPaths: request.retiredPaths,
      });
      levelB = await analyzeLevelBGovernance({
        cwd: request.cwd,
        targetOid,
        config,
        enabled: request.levelB === true,
        pathAliases: request.pathAliases,
        retiredSymbols: request.retiredSymbols,
      });
      const notMeasured = [...l1.not_measured, ...levelB.not_measured];
      return {
        outcome: notMeasured.length > 0 || l1.detector_errors.length > 0
          ? "insufficient" as const
          : "fact" as const,
        findings: [...l1.findings, ...levelB.findings],
        not_measured: notMeasured,
      };
    }

    if (node.id === "ast_level_a") {
      ast = await analyzeAstQuality({
        cwd: request.cwd,
        targetOid,
        diffBaseOid: snapshot.diff_base_oid!,
        config,
        ...(diff?.files ? { changes: diff.files } : { changedPaths: request.changedPaths }),
        options: request.astOptions,
      });
      return {
        outcome: ast.not_measured.length > 0 || ast.detector_errors.length > 0
          ? "insufficient" as const
          : "fact" as const,
        findings: ast.findings,
        not_measured: ast.not_measured,
      };
    }

    const run = await runDetectorSafely("architecture_global", () => {
      architecture = request.detectors?.architecture
        ? request.detectors.architecture()
        : analyzeArchitecture({
            cwd: request.cwd,
            targetOid,
            config,
            pathAliases: request.pathAliases,
            allowedAdapterImports: request.allowedAdapterImports,
            scannedPaths: request.scannedPaths,
          });
      return architecture.findings;
    });
    if (run.outcome === "error") throw new Error(run.error);
    return {
      outcome: architecture?.not_measured.length ? "insufficient" as const : "fact" as const,
      findings: run.findings,
      not_measured: architecture?.not_measured ?? [],
    };
  });

  const buildReport = (extraIssues: readonly string[]) => assembleEvaluationReport({
    snapshot,
    records: execution.records,
    requiredNodeIds: NODES.map((node) => node.id),
    diff,
    architecture,
    ast,
    findings: [...(l1?.findings ?? []), ...(levelB?.findings ?? []), ...(ast?.findings ?? [])],
    detectorErrors: [
      ...execution.detector_errors,
      ...(l1?.detector_errors ?? []),
      ...(ast?.detector_errors ?? []),
    ],
    notMeasured: [
      ...execution.not_measured,
      ...(l1?.not_measured ?? []),
      ...(levelB?.not_measured ?? []),
      ...(ast?.not_measured ?? []),
      ...cacheIssues,
      ...(config.optional_missing.includes("capabilities") ? ["capabilities_catalog"] : []),
      ...extraIssues,
    ],
    capturedAt: request.capturedAt,
    telemetry: request.telemetry,
    completeness: {
      ...request.completeness,
      lang_level_b: levelB?.completeness ?? request.completeness?.lang_level_b ?? "off",
    },
    mode: request.mode,
    reasoning: {
      ...reasoning,
      graph: reasoning?.graph ?? architecture?.graph,
    },
    budgets: config.budgets,
    ruleOverrides,
  });
  const report = buildReport([]);

  if (cacheEnabled) {
    try {
      const cacheReport = cacheSafeReport(report);
      delete cacheReport.telemetry;
      const write = writeVerificationCache(request.cwd, cacheKey, cacheReport);
      if (write.issues.length > 0) return withLiveCompleteness(buildReport(write.issues), request.completeness);
    } catch (error) {
      return withLiveCompleteness(
        buildReport([`cache_write_error:${error instanceof Error ? error.message : String(error)}`]),
        request.completeness,
      );
    }
  }
  return withLiveCompleteness(report, request.completeness);
}
