import type { Finding } from "@seg/core";
import type { DiffAnalysis } from "./analyze-diff.js";
import { createDeterministicFinding } from "./diff-findings.js";
import type { BudgetsConfig } from "./trusted-config.js";

export interface AssessScopeInput {
  buckets: DiffAnalysis["diff_buckets"];
  commits?: number;
  callerFilesMigrated?: number;
  netBoilerplateReduction?: number;
  deletedOldModules?: readonly string[];
  neverCutViolation?: boolean;
  budgets?: BudgetsConfig;
}

export interface ScopeAssessment {
  fast_lane: boolean;
  drift: boolean;
  exemption_applied: boolean;
  reasons: string[];
}

export function assessScope(input: AssessScopeInput): ScopeAssessment {
  const production = input.buckets.production_code;
  const fast = input.budgets?.fast_lane;
  const driftLimits = input.budgets?.scope_drift_alert;
  const convergence = input.budgets?.foundation_convergence_exemption;
  const reasons: string[] = [];

  const maxFiles = fast?.max_production_files ?? 10;
  const maxAdditions = fast?.max_production_net_additions ?? 500;
  const maxDeletions = fast?.max_production_deletions ?? 300;
  const fastLane = production.files <= maxFiles
    && production.additions <= maxAdditions
    && production.net_additions <= maxAdditions
    && production.deletions <= maxDeletions;

  const commits = input.commits ?? 0;
  const maxCommits = driftLimits?.max_commits_per_pr ?? 12;
  const maxNet = driftLimits?.max_production_net_additions ?? 1_500;
  const maxNonMechanical = driftLimits?.max_non_mechanical_files ?? 20;
  const nonMechanicalFiles = [
    input.buckets.production_code,
    input.buckets.behavioral_prose,
    input.buckets.test_code,
    input.buckets.spec_docs,
  ].reduce((total, bucket) => total + bucket.files, 0);

  const commitDrift = commits > maxCommits;
  const netDrift = production.net_additions > maxNet;
  const fileDrift = nonMechanicalFiles > maxNonMechanical;
  if (commitDrift) reasons.push("commits_exceeded");
  if (netDrift) reasons.push("production_net_additions_exceeded");
  if (fileDrift) reasons.push("non_mechanical_files_exceeded");
  if (input.neverCutViolation) reasons.push("never_cut_not_exemptible");

  const baseDrift = commitDrift || netDrift || fileDrift;
  const minCallers = convergence?.min_caller_files_migrated ?? 3;
  const requireReduction = convergence?.require_net_boilerplate_reduction ?? true;
  const reduction = input.netBoilerplateReduction ?? 0;
  const hasReduction = !requireReduction || reduction > 0;
  const convergenceEnabled = convergence?.enabled ?? true;
  const converged = convergenceEnabled
    && (input.callerFilesMigrated ?? 0) >= minCallers
    && hasReduction
    && (input.deletedOldModules?.length ?? 0) > 0;
  const exemptionApplied = converged && !input.neverCutViolation && baseDrift;
  if (exemptionApplied) reasons.push("foundation_convergence_exemption_applied");

  return {
    fast_lane: fastLane,
    drift: (baseDrift || Boolean(input.neverCutViolation)) && !exemptionApplied,
    exemption_applied: exemptionApplied,
    reasons,
  };
}

export function createScopeDriftFinding(input: {
  revision: string;
  assessment: ScopeAssessment;
}): Finding {
  const finding = createDeterministicFinding(
    "budget.pr-scope-circuit-breaker",
    `PR scope drift requires goal-alignment review: ${input.assessment.reasons.join(", ")}`,
    { path: ".", revision: input.revision },
  );
  return {
    ...finding,
    category: "E7",
    severity: "S1",
    analysis_method: "monotonic_diff",
  };
}
