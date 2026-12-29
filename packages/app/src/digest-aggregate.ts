import type { EvaluationReport } from "@seg/core";
import {
  compareText,
  digestHash,
  normalizeCanonicalTarget,
  normalizeIdentityText,
  sortedStrings,
} from "./digest-stable.js";
import type {
  DigestEvidence,
  DigestExclusion,
  DigestGroup,
  DigestImpact,
  EligibleDigestEntry,
} from "./digest-types.js";

interface BlueprintSource {
  strategy: string;
  steps: string[];
  preserve: string[];
  assertions: string[];
}

interface GroupAccumulator {
  identity: {
    phenomenon: string;
    target: string;
    playbook: string;
    category: string;
  };
  evidence: DigestEvidence[];
  blueprints: BlueprintSource[];
}

export function aggregateEvidence(
  entries: EligibleDigestEntry[],
  minOccurrences: number,
): { groups: DigestGroup[]; evidence: DigestEvidence[]; exclusions: DigestExclusion[] } {
  const accumulators = new Map<string, GroupAccumulator>();
  const exclusions: DigestExclusion[] = [];
  for (const entry of entries) {
    for (const rootCause of entry.report.root_causes) {
      const findingIds = sortedStrings(rootCause.symptom_finding_ids);
      const promoted = entry.report.findings.some((finding) =>
        findingIds.includes(finding.finding_id) && finding.rule_lifecycle === "convergence_digest");
      if (!promoted) {
        exclusions.push({
          repository: entry.repository,
          pr_number: entry.prNumber,
          ...(entry.headOid ? { head_oid: entry.headOid } : {}),
          target_content_oid: entry.targetOid,
          captured_at: entry.capturedAt,
          reason: "rule_not_promoted",
          detail: rootCause.root_cause_id,
        });
        continue;
      }
      const phenomenon = normalizeIdentityText(rootCause.commercial_playbook_slot.phenomenon_signature);
      const target = normalizeCanonicalTarget(rootCause.remediation_blueprint.canonical_target);
      const playbook = rootCause.commercial_playbook_slot.playbook_id.trim();
      const category = rootCause.category.trim().toUpperCase();
      const identity = { phenomenon, target, playbook, category };
      const groupKey = digestHash(Object.values(identity));
      const accumulator = accumulators.get(groupKey) ?? { identity, evidence: [], blueprints: [] };
      const impact = summarizeImpact(entry.report, findingIds);
      const evidenceId = digestHash([
        groupKey, entry.repository, entry.prNumber, entry.headOid ?? "", entry.targetOid, rootCause.root_cause_id,
      ], 24);
      accumulator.evidence.push({
        evidence_id: evidenceId,
        group_key: groupKey,
        repository: entry.repository,
        pr_number: entry.prNumber,
        ...(entry.headOid ? { head_oid: entry.headOid } : {}),
        target_content_oid: entry.targetOid,
        captured_at: entry.capturedAt,
        root_cause_id: rootCause.root_cause_id,
        phenomenon_signature: phenomenon,
        canonical_target: target,
        playbook_id: playbook,
        category,
        severity: rootCause.severity,
        finding_ids: findingIds,
        finding_count: findingIds.length,
        impact,
      });
      accumulator.blueprints.push({
        strategy: rootCause.remediation_blueprint.strategy_summary,
        steps: [...rootCause.remediation_blueprint.ordered_steps],
        preserve: [...rootCause.remediation_blueprint.preserve],
        assertions: [rootCause.remediation_blueprint.formal_exit_assertion],
      });
      accumulators.set(groupKey, accumulator);
    }
  }

  const allEvidence: DigestEvidence[] = [];
  const groups = [...accumulators.values()].map((accumulator) => {
    const evidence = accumulator.evidence.sort((left, right) =>
      compareText(left.repository, right.repository)
      || left.pr_number - right.pr_number
      || compareText(left.evidence_id, right.evidence_id));
    allEvidence.push(...evidence);
    const pullRequests = sortedStrings(evidence.map((item) => `${item.repository}#${item.pr_number}`));
    const candidate = pullRequests.length >= minOccurrences;
    const group: DigestGroup = {
      digest_id: accumulatorKey(accumulator),
      phenomenon_signature: accumulator.identity.phenomenon,
      canonical_target: accumulator.identity.target,
      playbook_id: accumulator.identity.playbook,
      category: accumulator.identity.category,
      status: candidate ? "convergence_candidate" : "below_threshold",
      distinct_pr_count: pullRequests.length,
      pull_requests: pullRequests,
      evidence_ids: evidence.map((item) => item.evidence_id),
      impact: mergeImpact(evidence.map((item) => item.impact)),
    };
    if (candidate) group.blueprint = buildBlueprint(accumulator);
    return group;
  }).sort((left, right) =>
  compareText(left.phenomenon_signature, right.phenomenon_signature)
    || compareText(left.canonical_target, right.canonical_target)
    || compareText(left.playbook_id, right.playbook_id)
    || compareText(left.category, right.category));

  return { groups, evidence: allEvidence, exclusions };
}

function accumulatorKey(accumulator: GroupAccumulator): string {
  return digestHash(Object.values(accumulator.identity), 20);
}

function buildBlueprint(accumulator: GroupAccumulator): NonNullable<DigestGroup["blueprint"]> {
  const representative = [...accumulator.blueprints].sort((left, right) =>
    compareText(left.strategy, right.strategy)
    || compareText(JSON.stringify(left.steps), JSON.stringify(right.steps)))[0]!;
  return {
    canonical_target: accumulator.identity.target,
    strategy_summary: representative.strategy,
    ordered_steps: representative.steps,
    preserve: sortedStrings(accumulator.blueprints.flatMap((item) => item.preserve)),
    formal_exit_assertions: sortedStrings(accumulator.blueprints.flatMap((item) => item.assertions)),
    playbook_id: accumulator.identity.playbook,
    execution_mode: "blueprint_only/no code mutation/no ticket created",
  };
}

function summarizeImpact(report: EvaluationReport, findingIds: string[]): DigestImpact {
  const selected = report.findings.filter((finding) => findingIds.includes(finding.finding_id));
  const paths = selected.flatMap((finding) => finding.evidence.map((evidence) => {
    if (evidence.path) return evidence.path;
    return evidence.locator?.replace(/:\d+(?::\d+)?(?:-\d+)?$/, "") ?? "";
  }));
  const severities: Record<string, number> = {};
  for (const finding of selected) severities[finding.severity] = (severities[finding.severity] ?? 0) + 1;
  return {
    rules: sortedStrings(selected.map((finding) => finding.rule_id)),
    paths: sortedStrings(paths.filter(Boolean)),
    buckets: sortedStrings(Object.entries(report.diff_buckets)
      .filter(([, bucket]) => bucket.files > 0)
      .map(([name]) => name)),
    severities,
    finding_count: findingIds.length,
  };
}

function mergeImpact(impacts: DigestImpact[]): DigestImpact {
  const severities: Record<string, number> = {};
  for (const impact of impacts) {
    for (const [severity, count] of Object.entries(impact.severities)) {
      severities[severity] = (severities[severity] ?? 0) + count;
    }
  }
  return {
    rules: sortedStrings(impacts.flatMap((impact) => impact.rules)),
    paths: sortedStrings(impacts.flatMap((impact) => impact.paths)),
    buckets: sortedStrings(impacts.flatMap((impact) => impact.buckets)),
    severities,
    finding_count: impacts.reduce((sum, impact) => sum + impact.finding_count, 0),
  };
}
