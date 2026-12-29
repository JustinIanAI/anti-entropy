import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildConvergenceDigest,
  evaluateRulePromotion,
  projectReviewComment,
  promoteRule,
} from "@seg/app";
import { readRuleOverrides } from "@seg/infra";
import { digestEntry } from "../../fixtures/digest-report.js";

const EMPIRICAL_RULE = "prose.dead-code-or-spec-reference";
const FORMAL_RULE = "gov.policy-or-baseline-mutation";
const ROOT_RULE = "cluster.boilerplate-clone-wave";
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function evidence(overrides: Record<string, any> = {}) {
  return {
    schema_version: "seg_rule_promotion_evidence_v1",
    rule_id: EMPIRICAL_RULE,
    rule_version: "1.0.0",
    target: "advisory_review",
    channel: "empirical",
    evidence_class: "external_blind",
    manifest_sha256: "a".repeat(64),
    label_panel_hash: "b".repeat(64),
    engine_revision: "engine-test-revision",
    shadow: { evidence_class: "real_shadow", negative_prs: 59, false_positives: 0 },
    attestations: {
      independent_holdout: true,
      annotation_development_separated: true,
      blind_judge: true,
      annotator_count: 2,
    },
    metrics: {
      finding_precision: 0.95,
      pr_precision: 0.94,
      fpr: 0,
      negative_pr_count: 59,
      false_positive_negative_prs: 0,
      fpr_upper_bound: 1 - Math.pow(0.05, 1 / 59),
      hard_negative_failures: 0,
      obligation_overflows: 0,
    },
    ...overrides,
  };
}

function decide(value: unknown, ruleId = EMPIRICAL_RULE) {
  return evaluateRulePromotion({ ruleId, evidence: value }) as any;
}

describe("rule promotion evidence gates", () => {
  it("accepts valid empirical evidence and rejects synthetic, missing hashes, revision mismatch and missing attestation", () => {
    expect(decide(evidence())).toMatchObject({ eligible: true, lifecycle: "advisory_review" });
    expect(decide(evidence({ evidence_class: "synthetic_self_test" })).reason).toBe("external_evidence_required");
    expect(decide(evidence({ label_panel_hash: undefined })).reason).toBe("label_panel_hash_required");
    expect(decide(evidence({ shadow: undefined })).reason).toBe("real_shadow_evidence_required");
    expect(decide(evidence({ rule_version: "9.9.9" })).reason).toBe("rule_revision_mismatch");
    expect(decide(evidence({ rule_id: "other.rule" }), EMPIRICAL_RULE).reason).toBe("rule_id_mismatch");
    expect(decide(evidence({
      attestations: { independent_holdout: true, annotation_development_separated: false, blind_judge: true },
    })).reason).toBe("annotation_development_separated_attestation_required");
    expect(decide(evidence({
      attestations: { independent_holdout: false, annotation_development_separated: true, blind_judge: true, annotator_count: 2 },
    })).reason).toBe("independent_holdout_attestation_required");
    expect(decide(evidence({
      attestations: { independent_holdout: true, annotation_development_separated: true, blind_judge: true, annotator_count: 1 },
    })).reason).toBe("non_final_calibration_only");
    expect(decide(evidence({
      attestations: { independent_holdout: true, annotation_development_separated: true, blind_judge: true },
    })).reason).toBe("annotator_count_required");
  });

  it("enforces empirical precision, PR precision, strict FPR and the zero-event upper bound", () => {
    expect(decide(evidence({ metrics: { ...evidence().metrics, finding_precision: 0.919 } })).reason)
      .toBe("finding_precision_below_0.92");
    expect(decide(evidence({ metrics: { ...evidence().metrics, pr_precision: 0.899 } })).reason)
      .toBe("pr_precision_below_0.90");
    expect(decide(evidence({ metrics: { ...evidence().metrics, fpr: 0.05 } })).reason).toBe("fpr_not_below_0.05");
    expect(decide(evidence({ metrics: { ...evidence().metrics, negative_pr_count: 58 } })).reason)
      .toBe("fpr_upper_bound_not_below_0.05");
    expect(decide(evidence({ metrics: { ...evidence().metrics, fpr: 0.01, fpr_upper_bound: null } })).reason)
      .toBe("fpr_upper_bound_not_below_0.05");
    expect(decide(evidence({ metrics: { ...evidence().metrics, hard_negative_failures: 1 } })).reason)
      .toBe("hard_negative_failures_not_zero");
    expect(decide(evidence({ metrics: { ...evidence().metrics, obligation_overflows: 1 } })).reason)
      .toBe("obligation_overflows_not_zero");
    expect(decide(evidence({
      metrics: { ...evidence().metrics, negative_pr_count: undefined, fpr_upper_bound: 0.01 },
    })).reason).toBe("fpr_upper_bound_not_below_0.05");
  });

  it("recomputes nonzero FPR bounds from event counts instead of trusting supplied upper bounds", () => {
    const nonzero = {
      ...evidence().metrics,
      fpr: 0.01,
      negative_pr_count: 100,
      false_positive_negative_prs: 1,
      fpr_upper_bound: 0.046559811453538935,
    };
    expect(decide(evidence({ metrics: nonzero }))).toMatchObject({ eligible: true });
    expect(decide(evidence({ metrics: { ...nonzero, fpr_upper_bound: 0.01 } })).reason)
      .toBe("fpr_upper_bound_mismatch");
    expect(decide(evidence({ metrics: { ...nonzero, false_positive_negative_prs: undefined } })).reason)
      .toBe("fpr_false_positive_count_required");
    expect(decide(evidence({ metrics: { ...nonzero, fpr: 0.02 } })).reason)
      .toBe("fpr_count_mismatch");
    expect(decide(evidence({
      metrics: {
        ...nonzero,
        fpr: 0.049,
        negative_pr_count: 1000,
        false_positive_negative_prs: 49,
        fpr_upper_bound: 0.06175857882817408,
      },
    })).reason).toBe("fpr_upper_bound_not_below_0.05");
  });

  it("requires formal self-defense, legal variants and zero real-shadow negative FP", () => {
    const formal = evidence({
      rule_id: FORMAL_RULE,
      channel: "formal",
      evidence_class: "real_shadow",
      formal: {
        shortest_counterexample: true,
        input_self_defense: true,
        legal_variants: true,
        hard_negative_zero_fp: true,
        shadow_negative_prs: 20,
        shadow_false_positives: 0,
      },
    });
    expect(decide(formal, FORMAL_RULE)).toMatchObject({ eligible: true });
    expect(decide({ ...formal, formal: { ...formal.formal, input_self_defense: false } }, FORMAL_RULE).reason)
      .toBe("formal_self_defense_incomplete");
    expect(decide({ ...formal, formal: { ...formal.formal, legal_variants: false } }, FORMAL_RULE).reason)
      .toBe("formal_legal_variant_failures");
    expect(decide({ ...formal, formal: { ...formal.formal, shadow_false_positives: 1 } }, FORMAL_RULE).reason)
      .toBe("real_shadow_negative_false_positives_not_zero");
  });

  it("allows folding 0.85 only for advisory and 0.90 for convergence with zero preserve loss and full citation validity", () => {
    const root = (target: string, folding: number) => evidence({
      rule_id: ROOT_RULE,
      target,
      channel: "root_cause",
      metrics: {
        folding_accuracy: folding,
        citation_physical_validity: 1,
        preserve_missed: 0,
        preserve_erased: 0,
      },
    });
    expect(decide(root("advisory_review", 0.85), ROOT_RULE)).toMatchObject({ eligible: true });
    expect(decide(root("convergence_digest", 0.85), ROOT_RULE).reason).toBe("folding_full_below_0.90");
    expect(decide(root("convergence_digest", 0.9), ROOT_RULE)).toMatchObject({ eligible: true, lifecycle: "convergence_digest" });
    expect(decide(root("advisory_review", 0.84), ROOT_RULE).reason).toBe("folding_pilot_below_0.85");
    expect(decide({ ...root("advisory_review", 0.9), metrics: { ...root("advisory_review", 0.9).metrics, citation_physical_validity: 0.99 } }, ROOT_RULE).reason)
      .toBe("citation_validity_below_1");
    expect(decide({ ...root("advisory_review", 0.9), metrics: { ...root("advisory_review", 0.9).metrics, preserve_missed: 1 } }, ROOT_RULE).reason)
      .toBe("preserve_loss_not_zero");
  });

  it("promotes only after a valid decision and writes the common-dir override idempotently", () => {
    const cwd = mkdtempSync(join(tmpdir(), "seg-rule-promotion-"));
    directories.push(cwd);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
    const value = evidence();
    expect(() => promoteRule({ cwd, ruleId: EMPIRICAL_RULE, evidence: { ...value, evidence_class: "synthetic_self_test" } }))
      .toThrow("external_evidence_required");
    expect(readRuleOverrides(cwd)[EMPIRICAL_RULE]).toBeUndefined();

    const first = promoteRule({ cwd, ruleId: EMPIRICAL_RULE, evidence: value });
    expect(first).toMatchObject({ changed: true, lifecycle: "advisory_review" });
    expect(readRuleOverrides(cwd)[EMPIRICAL_RULE]).toMatchObject({ enabled: true, lifecycle: "advisory_review" });
    const second = promoteRule({ cwd, ruleId: EMPIRICAL_RULE, evidence: value });
    expect(second.changed).toBe(false);
  });
});

describe("rule lifecycle visibility", () => {
  function reportWithLifecycle(lifecycle: string) {
    const entry = digestEntry(1);
    entry.report.findings[0]!.rule_lifecycle = lifecycle as any;
    return entry.report;
  }

  it("hides shadow roots from PR expansion with a reason but retains all findings in the full report", () => {
    const report = reportWithLifecycle("shadow");
    const projection = projectReviewComment(report);
    expect(projection.root_causes).toEqual([]);
    expect(projection.omitted_root_cause_ids).toEqual([report.root_causes[0]!.root_cause_id]);
    expect(projection.omitted_root_causes?.[0]).toMatchObject({ reason: "rule_not_advisory" });
    expect(projection.markdown).toContain("rule_not_advisory");
    expect(report.findings).toHaveLength(1);
    expect(report.root_causes).toHaveLength(1);

    const advisory = projectReviewComment(reportWithLifecycle("advisory_review"));
    expect(advisory.root_causes).toHaveLength(1);
    expect(advisory.omitted_root_causes ?? []).toEqual([]);
  });

  it("aggregates only convergence_digest evidence and records rule_not_promoted exclusions", () => {
    const unpromoted = digestEntry(1);
    unpromoted.report.findings[0]!.rule_lifecycle = "advisory_review";
    const promoted = digestEntry(2);
    promoted.report.findings[0]!.rule_lifecycle = "convergence_digest";
    const digest = buildConvergenceDigest({
      as_of: "2026-12-29T00:00:00Z",
      min_occurrences_across_prs: 1,
      entries: [unpromoted, promoted],
    });
    expect(digest.evidence.map((item) => item.pr_number)).toEqual([2]);
    expect(digest.exclusions.some((item) => item.reason === "rule_not_promoted" && item.pr_number === 1)).toBe(true);
  });
});
