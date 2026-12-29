import {
  runDetectorSafely,
  validateDag,
  validateReportSemantics,
  type EvaluationReport,
  type Finding,
} from "@seg/core";
import { analyzeAstQuality } from "./analyze-ast-quality.js";
import { assembleEvaluationReport } from "./report-assembler.js";
import { inspectSnapshot } from "./snapshot.js";
import { createVerificationInputHash } from "./verification-cache-key.js";
import {
  createSelfTestRepo,
  replaceArchitectureWithSymlink,
  weakenedAuthTest,
} from "./self-test-fixtures.js";

export interface SelfTestCheck {
  id: string;
  status: "PASS" | "FAIL";
  detail?: string;
}

export interface SelfTestResult {
  schema_version: "seg_self_test_result_v1";
  status: "ok" | "failed";
  checks: SelfTestCheck[];
}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function withRepo<T>(
  withAuthTest: boolean,
  operation: (repo: ReturnType<typeof createSelfTestRepo>) => Promise<T> | T,
): Promise<T> {
  const repo = createSelfTestRepo(withAuthTest);
  try {
    return await operation(repo);
  } finally {
    repo.cleanup();
  }
}

function snapshotRequest(repo: ReturnType<typeof createSelfTestRepo>, targetOid: string) {
  return {
    cwd: repo.cwd,
    configBaseOid: targetOid,
    baseOid: repo.base,
    targetKind: "commit" as const,
    targetOid,
  };
}

function validReport(): EvaluationReport {
  return assembleEvaluationReport({
    snapshot: {
      snapshot_id: "snapshot-self-test",
      repository: "seg/self-test",
      config_base_oid: "a".repeat(40),
      diff_base_oid: "b".repeat(40),
      target_kind: "commit",
      target_content_oid: "c".repeat(40),
      captured_at: "2026-12-29T00:00:00Z",
    },
    records: [],
  });
}

function finding(id: string): Finding {
  return {
    finding_id: id,
    fingerprint: `seg-fp1-${"a".repeat(40)}`,
    rule_id: "cluster.boilerplate-clone-wave",
    rule_version: "1.0.0",
    rule_lifecycle: "advisory_review",
    tree_level: "L2",
    category: "E2",
    secondary_categories: [],
    severity: "S2",
    basis: "structural_candidate",
    analysis_method: "deterministic_la",
    title: "self-test",
    evidence: [],
    preserve: [],
  };
}

const PROBES: Array<{ id: string; run: () => Promise<void> }> = [
  {
    id: "bad_schema",
    run: () => withRepo(false, (repo) => {
      repo.write(".seg/architecture.yaml", "schema_version: seg_unknown_v9\n");
      const head = repo.commit("bad schema");
      const result = inspectSnapshot(snapshotRequest(repo, head));
      requireCondition(!result.ok, "unknown schema was accepted");
    }),
  },
  {
    id: "bad_oid",
    run: () => withRepo(false, (repo) => {
      const result = inspectSnapshot({ ...snapshotRequest(repo, repo.base), targetOid: "not-an-oid" });
      requireCondition(!result.ok && result.report.analysis_status === "input_error", "bad OID was accepted");
    }),
  },
  {
    id: "symlink_seg",
    run: () => withRepo(false, (repo) => {
      replaceArchitectureWithSymlink(repo);
      const head = repo.commit("symlink config");
      const result = inspectSnapshot(snapshotRequest(repo, head));
      requireCondition(!result.ok && JSON.stringify(result).includes("symlink"), "symlink escape was not rejected");
    }),
  },
  {
    id: "malformed_dag",
    run: async () => {
      const errors = validateDag([
        { id: "a", depends_on: ["b", "missing"] },
        { id: "b", depends_on: ["a"] },
      ]);
      requireCondition(errors.some((error) => error.includes("cycle"))
        && errors.some((error) => error.includes("unknown node")), "malformed DAG was accepted");
    },
  },
  {
    id: "report_reference",
    run: async () => {
      const report = validReport();
      const symptom = finding("orphan");
      symptom.folded_into_root_cause_id = "RC-missing";
      report.findings = [symptom];
      requireCondition(validateReportSemantics(report).some((error) => error.includes("RC-missing")), "orphan root reference was accepted");
    },
  },
  {
    id: "obligation_10kb",
    run: async () => {
      const report = validReport();
      report.ambiguous_obligations = [{
        obligation_id: "OBL-TOO-BIG",
        tree_node_id: "L1.scope-goal-alignment",
        question_for_host_llm: "界".repeat(4_000),
        goal_alignment_check: "self-test",
        slice_bytes: 12_000,
        candidate_locators: ["src/a.ts"],
      }];
      requireCondition(validateReportSemantics(report).join("\n").includes("OBL-TOO-BIG"), "oversized obligation was accepted");
    },
  },
  {
    id: "never_cut_deletion",
    run: () => withRepo(true, async (repo) => {
      repo.write("tests/security/auth.test.ts", weakenedAuthTest());
      const target = repo.commit("weaken permission assertion");
      const inspected = inspectSnapshot(snapshotRequest(repo, repo.base));
      requireCondition(inspected.ok, "valid security baseline was rejected");
      if (!inspected.ok) return;
      const analysis = await analyzeAstQuality({
        cwd: repo.cwd,
        targetOid: target,
        diffBaseOid: repo.base,
        config: inspected.config,
        changedPaths: ["tests/security/auth.test.ts"],
      });
      requireCondition(analysis.findings.some((item) => item.rule_id === "gov.never-cut-assertion-removed"), "net assertion deletion was not detected");
    }),
  },
  {
    id: "detector_exception",
    run: async () => {
      const result = await runDetectorSafely("self_test", () => { throw new Error("injected"); });
      requireCondition(result.outcome === "error" && result.error?.includes("injected"), "detector exception was hidden");
    },
  },
  {
    id: "deterministic_cache",
    run: async () => {
      const input = { changedPaths: ["b", "a"], options: { stable: true } };
      requireCondition(createVerificationInputHash(input) === createVerificationInputHash({ ...input, changedPaths: ["a", "b"] }), "cache hash depends on path order");
    },
  },
];

export function summarizeSelfTest(checks: SelfTestCheck[]): SelfTestResult {
  return {
    schema_version: "seg_self_test_result_v1",
    status: checks.some((check) => check.status === "FAIL") ? "failed" : "ok",
    checks,
  };
}

export function selfTestExitCode(result: SelfTestResult, strict: boolean): number {
  return strict && result.status === "failed" ? 1 : 0;
}

export async function runSelfTest(): Promise<SelfTestResult> {
  const checks: SelfTestCheck[] = [];
  for (const probe of PROBES) {
    try {
      await probe.run();
      checks.push({ id: probe.id, status: "PASS" });
    } catch (error) {
      checks.push({
        id: probe.id,
        status: "FAIL",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return summarizeSelfTest(checks);
}
