import type { EvaluationReport } from "@seg/core";

export interface DigestReportOptions {
  pr: number;
  capturedAt?: string;
  targetOid?: string;
  rootCauseId?: string;
  phenomenon?: string;
  canonicalTarget?: string;
  playbookId?: string;
  category?: string;
  ruleId?: string;
  path?: string;
}

export function oid(value: string): string {
  const normalized = value.replace(/[^0-9a-f]/gi, "").toLowerCase();
  return (normalized || "1").padEnd(40, "0").slice(0, 40);
}

export function makeDigestReport(options: DigestReportOptions): EvaluationReport {
  const {
    pr,
    capturedAt = "2026-12-20T00:00:00.000Z",
    targetOid = oid(`target-${pr}`),
    rootCauseId = `RC-SYMPTOM-${pr}`,
    phenomenon = "cross-module-primitive-clone",
    canonicalTarget = "src/runtime/safe_io.ts",
    playbookId = "seg-pro.converge-io-primitive",
    category = "E2",
    ruleId = "cluster.boilerplate-clone-wave",
    path = "src/feature/store.ts",
  } = options;
  const findingId = `SEG-${pr}-001`;
  return {
    schema_version: "seg_evaluation_report_v1",
    engine_version: "1.0.0",
    bypass_contract: "non_blocking_exit_0",
    mode: "advisory_review",
    analysis_status: "entropy_detected",
    snapshot: {
      snapshot_id: `snap-${pr}-${capturedAt}`,
      repository: "acme/widgets",
      config_base_oid: oid("base"),
      diff_base_oid: oid("diff"),
      target_kind: "remote_pr_head",
      target_content_oid: targetOid,
      captured_at: capturedAt,
    },
    verify_tree_summary: {
      total_nodes: 3,
      pruned_clean_nodes: 1,
      verified_fact_nodes: 1,
      ambiguous_slice_nodes: 1,
    },
    foundation_exemption_applied: false,
    diff_buckets: {
      production_code: { files: 2, additions: 20, deletions: 2, net_additions: 18 },
      behavioral_prose: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
      test_code: { files: 1, additions: 12, deletions: 0, net_additions: 12 },
      spec_docs: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
      mechanical_caller_migration: { files: 0, additions: 0, deletions: 0, net_additions: 0 },
    },
    data_completeness: {
      git_trees: "full",
      formal_graph: "full",
      lang_level_a: "full",
      lang_level_b: "off",
      open_pr_queue: "full",
      native_receipts: "off",
      entrypoint_coverage_ratio: 1,
      not_measured: [],
    },
    missing: [],
    root_causes: [{
      root_cause_id: rootCauseId,
      level: "L0_ARCHITECTURE",
      category,
      severity: "S1",
      title: "Scattered implementation",
      causal_explanation: "Multiple PRs copied the same primitive.",
      symptom_finding_ids: [findingId],
      remediation_blueprint: {
        canonical_target: canonicalTarget,
        strategy_summary: "Converge callers behind one authority.",
        ordered_steps: [
          "Phase 1: preserve current caller behavior and characterize existing tests.",
          "Phase 2: migrate callers to the canonical target in a separate slice.",
          "Phase 3: remove obsolete copies after the exit assertion passes.",
        ],
        preserve: ["src/feature/store.ts:10-20#orthogonal-retry-fix"],
        formal_exit_assertion: "SingleAuthority(safe_io) == 1 && CallersWithoutSafeIO == 0",
      },
      commercial_playbook_slot: {
        phenomenon_signature: phenomenon,
        playbook_id: playbookId,
        execution_mode: "blueprint_only_no_code_mutation",
      },
    }],
    findings: [{
      finding_id: findingId,
      fingerprint: "seg-fp1-8b3d41e9a02c771f",
      rule_id: ruleId,
      rule_version: "1.0.0",
      rule_lifecycle: "convergence_digest",
      tree_level: "L2",
      folded_into_root_cause_id: rootCauseId,
      category,
      secondary_categories: [],
      severity: "S1",
      basis: "structural_candidate",
      analysis_method: "deterministic_la",
      title: "Clone candidate",
      evidence: [{
        evidence_id: `EV-${pr}-001`,
        role: "supporting",
        kind: "code_symbol",
        uri: `sym://${path}#copy`,
        revision: targetOid,
        locator: `${path}:10-20`,
        path,
      }],
      preserve: [],
    }],
    ambiguous_obligations: [],
    detector_errors: [],
    guidance: { recommended_route: "emit_review_comment", summary: "Advisory only" },
  };
}

export function digestEntry(pr: number, options: Omit<DigestReportOptions, "pr"> = {}) {
  return {
    pr_number: pr,
    repository: "acme/widgets",
    head_oid: oid(`head-${pr}`),
    report: makeDigestReport({ ...options, pr }),
  };
}
