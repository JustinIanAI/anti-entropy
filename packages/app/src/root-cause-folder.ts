import { createHash } from "node:crypto";
import type {
  ExecutionRecord,
  Finding,
  GraphEdge,
  RootCause,
} from "@seg/core";

export interface ReasoningHunk {
  hunk_id: string;
  path: string;
  symbol?: string;
  depends_on?: readonly string[];
  related_finding_ids?: readonly string[];
  independent?: boolean;
  preserve?: string | readonly string[];
}

export interface FoundationEvidence {
  foundation_id: string;
  target: string;
  paths?: readonly string[];
  finding_ids?: readonly string[];
  health?: string;
  status?: string;
}

export interface FoldRootCausesInput {
  findings: readonly Finding[];
  records?: readonly ExecutionRecord<unknown>[];
  graph?: { nodes?: readonly string[]; edges: readonly GraphEdge[] };
  queueEdges?: readonly GraphEdge[];
  hunks?: readonly ReasoningHunk[];
  foundations?: readonly FoundationEvidence[];
  preserve?: readonly string[];
}

export interface FoldedRootCauses {
  findings: Finding[];
  root_causes: RootCause[];
  preserve: string[];
}

const SEVERITY_ORDER: Record<RootCause["severity"], number> = { S0: 0, S1: 1, S2: 2, S3: 3 };
const FOLDABLE_SINGLETONS = new Set(["budget.pr-scope-circuit-breaker"]);

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function hunkPreserve(hunk: ReasoningHunk): string[] {
  if (!hunk.preserve) return [];
  return typeof hunk.preserve === "string" ? [hunk.preserve] : [...hunk.preserve];
}

function findingPath(finding: Finding): string | undefined {
  const locator = finding.evidence[0]?.locator;
  if (!locator) return undefined;
  const range = locator.match(/^(.+?):\d+(?:-\d+)?$/);
  return range?.[1] ?? locator.split(":")[0];
}

function distances(start: string, edges: readonly GraphEdge[]): Map<string, number> {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const targets = adjacency.get(edge.from) ?? [];
    targets.push(edge.to);
    adjacency.set(edge.from, targets);
  }
  const result = new Map<string, number>([[start, 0]]);
  const queue = [start];
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index]!;
    const nextDistance = result.get(node)! + 1;
    for (const target of (adjacency.get(node) ?? []).sort()) {
      if (result.has(target)) continue;
      result.set(target, nextDistance);
      queue.push(target);
    }
  }
  return result;
}

function commonTarget(paths: readonly string[], edges: readonly GraphEdge[]): string | undefined {
  if (paths.length === 0 || edges.length === 0) return undefined;
  const maps = paths.map((path) => distances(path, edges));
  const candidates = [...maps[0]!.keys()].filter((node) => maps.every((map) => map.has(node)));
  return candidates.sort((left, right) => {
    const score = (node: string) => {
      const values = maps.map((map) => map.get(node)!);
      return {
        maximum: Math.max(...values),
        total: values.reduce((sum, value) => sum + value, 0),
      };
    };
    const leftScore = score(left);
    const rightScore = score(right);
    return leftScore.maximum - rightScore.maximum
      || leftScore.total - rightScore.total
      || left.localeCompare(right);
  })[0];
}

function matchingFoundation(
  findings: readonly Finding[],
  foundations: readonly FoundationEvidence[] = [],
): FoundationEvidence | undefined {
  const ids = new Set(findings.map((finding) => finding.finding_id));
  const paths = new Set(findings.map(findingPath).filter((path): path is string => Boolean(path)));
  return [...foundations].sort((left, right) => left.foundation_id.localeCompare(right.foundation_id))
    .find((foundation) => {
      if (foundation.finding_ids?.some((id) => ids.has(id))) return true;
      if (!foundation.paths || foundation.paths.length === 0) return false;
      return foundation.paths.some((path) => paths.has(path));
    });
}

function rootId(input: { rule: string; category: string; target: string; signature: string }): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([input.rule, input.category, input.target, input.signature]))
    .digest("hex")
    .slice(0, 20);
  return `RC-${digest}`;
}

function makeRoot(input: {
  findings: readonly Finding[];
  rule: string;
  target: string;
  foundation?: FoundationEvidence;
  preserves: readonly string[];
}): RootCause {
  const scope = input.rule === "budget.pr-scope-circuit-breaker";
  const category = scope ? "E7" : "E2";
  const signature = input.foundation
    ? "cross-module-primitive-clone-with-in-flight-foundation"
    : scope ? "pr-scope-goal-drift" : "cross-module-primitive-clone-wave";
  const severity = input.findings
    .map((finding) => finding.severity)
    .sort((left, right) => SEVERITY_ORDER[left] - SEVERITY_ORDER[right])[0] ?? "S2";
  const symptomIds = unique(input.findings.map((finding) => finding.finding_id));
  const target = input.foundation?.target ?? input.target;
  const explanation = input.foundation
    ? `Matching in-flight foundation ${input.foundation.foundation_id} targets ${target}; downstream symptoms should not be mistaken for independent owners.`
    : `The shared dependency evidence converges ${symptomIds.length} symptoms on ${target}.`;
  const exitAssertion = scope
    ? "PR goal alignment is confirmed and unrelated scope is split or explicitly accepted"
    : `owner_count(${target}) == 1 && callers_migrated_to(${target}) == all`;
  const id = rootId({ rule: input.rule, category, target, signature });

  return {
    root_cause_id: id,
    level: !scope && (input.foundation || !target.startsWith("missing-owner:"))
      ? "L0_ARCHITECTURE"
      : "L1_MODULE_CONTRACT",
    category,
    severity,
    title: scope
      ? "PR scope expansion requires goal-alignment review"
      : "Repeated primitive implementations share one convergence owner",
    causal_explanation: explanation,
    symptom_finding_ids: symptomIds,
    remediation_blueprint: {
      canonical_target: target,
      strategy_summary: scope
        ? "Keep the PR non-blocking; confirm the declared goal and split unrelated changes before later convergence."
        : "Preserve independent fixes and converge duplicated callers onto the canonical owner in a separate migration slice.",
      ordered_steps: [
        "Review the preserved hunks and keep unrelated behavior unchanged.",
        ...(input.foundation
          ? [`Resolve or explicitly re-sequence foundation ${input.foundation.foundation_id}.`]
          : [`Establish ${target} as the single authoritative implementation owner.`]),
        "Migrate callers and remove superseded copies in a dedicated convergence change.",
      ],
      preserve: unique(input.preserves),
      formal_exit_assertion: exitAssertion,
    },
    commercial_playbook_slot: {
      phenomenon_signature: signature,
      playbook_id: scope
        ? "seg-pro.scope-goal-alignment"
        : "seg-pro.converge-scattered-io-primitive",
      execution_mode: "blueprint_only_no_code_mutation",
    },
  };
}

export function foldRootCauses(input: FoldRootCausesInput): FoldedRootCauses {
  const independentIds = new Set<string>();
  for (const hunk of input.hunks ?? []) {
    if (hunk.independent) {
      for (const id of hunk.related_finding_ids ?? []) independentIds.add(id);
    }
  }

  const findings = input.findings.map((finding) => ({ ...finding, preserve: [...finding.preserve] }));
  const byId = new Map(findings.map((finding) => [finding.finding_id, finding]));
  for (const hunk of input.hunks ?? []) {
    for (const finding of findings) {
      const related = hunk.related_finding_ids?.includes(finding.finding_id)
        || (!hunk.related_finding_ids?.length && findingPath(finding) === hunk.path);
      if (related) finding.preserve = unique([...finding.preserve, ...hunkPreserve(hunk)]);
    }
  }

  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const foldable = finding.rule_id.startsWith("cluster.")
      || FOLDABLE_SINGLETONS.has(finding.rule_id);
    if (!foldable || independentIds.has(finding.finding_id)) continue;
    const key = finding.rule_id;
    const group = groups.get(key) ?? [];
    group.push(finding);
    groups.set(key, group);
  }

  const roots: RootCause[] = [];
  const allPreserve = [...(input.preserve ?? [])];
  for (const hunk of input.hunks ?? []) {
    if (hunk.independent) allPreserve.push(...hunkPreserve(hunk));
  }

  for (const [rule, group] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    if (rule.startsWith("cluster.") && group.length < 2) continue;
    const paths = unique(group.map(findingPath).filter((path): path is string => Boolean(path)));
    const edges = [...(input.graph?.edges ?? []), ...(input.queueEdges ?? [])];
    const graphTarget = commonTarget(paths, edges);
    const foundation = matchingFoundation(group, input.foundations);
    const target = foundation?.target ?? graphTarget ?? (rule === "budget.pr-scope-circuit-breaker"
      ? "missing-owner:pr-goal-boundary"
      : "missing-owner:shared-primitive");
    const groupPreserve = group.flatMap((finding) => finding.preserve);
    const root = makeRoot({
      findings: group,
      rule,
      target,
      ...(foundation ? { foundation } : {}),
      preserves: [...allPreserve, ...groupPreserve],
    });
    roots.push(root);
    for (const symptom of group) {
      const finding = byId.get(symptom.finding_id)!;
      finding.folded_into_root_cause_id = root.root_cause_id;
    }
  }

  roots.sort((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    || left.root_cause_id.localeCompare(right.root_cause_id));
  return { findings, root_causes: roots, preserve: unique(allPreserve) };
}
