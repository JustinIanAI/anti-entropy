import type { DetectorOutcome, NodeState } from "../contracts/types.js";
import { matchArchitectureGlob } from "../architecture/paths.js";
import { validateDag } from "./dag.js";

export interface VerifyTreeNode {
  id: string;
  level: "L0" | "L1" | "L2";
  depends_on: readonly string[];
  required?: boolean;
  scopes?: readonly string[];
}

export interface ExecutionRecord<T = unknown> {
  node_id: string;
  level: "L0" | "L1" | "L2";
  state: NodeState;
  outcome: DetectorOutcome | "pruned";
  findings: T[];
  not_measured: string[];
  error?: string;
}

export interface VerifyTreeSummary {
  total_nodes: number;
  pruned_clean_nodes: number;
  verified_fact_nodes: number;
  ambiguous_slice_nodes: number;
}

export interface DetectorError {
  detector_id: string;
  message: string;
}

export interface ExecuteVerifyTreeInput {
  changedPaths: readonly string[];
  externalInputDigest?: string;
  roots?: readonly string[];
}

export interface VerifyNodeDetection<T> {
  outcome: Exclude<DetectorOutcome, "error">;
  findings: T[];
  not_measured?: readonly string[];
}

export interface VerifyTreeExecution<T = unknown> {
  records: ExecutionRecord<T>[];
  summary: VerifyTreeSummary;
  detector_errors: DetectorError[];
  not_measured: string[];
  external_input_digest?: string;
}

export function validateVerifyTree(
  nodes: readonly VerifyTreeNode[],
  roots?: readonly string[],
): string[] {
  const dagErrors = validateDag(nodes);
  if (dagErrors.length > 0) return dagErrors;

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const rootIds = roots ?? nodes.filter((node) => node.depends_on.length === 0).map((node) => node.id);
  const errors: string[] = [];
  for (const root of rootIds) {
    if (!byId.has(root)) errors.push(`VerifyTree root is not a node: ${root}`);
  }
  if (errors.length > 0) return errors;

  const dependents = new Map<string, string[]>();
  for (const node of nodes) {
    for (const dependency of node.depends_on) {
      dependents.set(dependency, [...(dependents.get(dependency) ?? []), node.id]);
    }
  }
  const reachable = new Set<string>();
  const visit = (id: string) => {
    if (reachable.has(id)) return;
    reachable.add(id);
    for (const dependent of dependents.get(id) ?? []) visit(dependent);
  };
  for (const root of rootIds) visit(root);
  for (const node of nodes) {
    if (!reachable.has(node.id)) errors.push(`VerifyTree node is not reachable from root: ${node.id}`);
  }
  return errors;
}

function scopeMatches(scope: string, path: string): boolean {
  const normalizedScope = scope.replaceAll("\\", "/").replace(/\/$/, "");
  if (normalizedScope === path || path.startsWith(`${normalizedScope}/`)) return true;
  return /[*{}?]/.test(normalizedScope) && matchArchitectureGlob(path, normalizedScope);
}

export function selectVerifyTreeNodes(
  nodes: readonly VerifyTreeNode[],
  changedPaths: readonly string[],
): Set<string> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const selected = new Set(nodes.filter((node) => {
    if (node.required === true) return true;
    const scopes = node.scopes ?? [];
    return changedPaths.some((path) => scopes.some((scope) => scopeMatches(scope, path)));
  }).map((node) => node.id));
  const includeDependencies = (id: string) => {
    for (const dependency of byId.get(id)?.depends_on ?? []) {
      if (selected.has(dependency)) continue;
      selected.add(dependency);
      includeDependencies(dependency);
    }
  };
  for (const id of [...selected]) includeDependencies(id);
  return selected;
}

function orderedNodes(nodes: readonly VerifyTreeNode[]): VerifyTreeNode[] {
  const remaining = new Map(nodes.map((node, index) => [node.id, { node, index }]));
  const completed = new Set<string>();
  const ordered: VerifyTreeNode[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()]
      .filter(({ node }) => node.depends_on.every((dependency) => completed.has(dependency)))
      .sort((left, right) => left.node.level.localeCompare(right.node.level) || left.index - right.index);
    const next = ready[0];
    if (!next) throw new Error("VerifyTree topological ordering stalled");
    ordered.push(next.node);
    completed.add(next.node.id);
    remaining.delete(next.node.id);
  }
  return ordered;
}

function summarize<T>(records: readonly ExecutionRecord<T>[]): VerifyTreeSummary {
  return {
    total_nodes: records.length,
    pruned_clean_nodes: records.filter((record) => record.state === "CLEAN").length,
    verified_fact_nodes: records.filter((record) => record.state === "VERIFIED_FACT").length,
    ambiguous_slice_nodes: records.filter((record) => record.state === "AMBIGUOUS_SLICE").length,
  };
}

export async function executeVerifyTree<T>(
  nodes: readonly VerifyTreeNode[],
  input: ExecuteVerifyTreeInput,
  detector: (
    node: VerifyTreeNode,
    context: ExecuteVerifyTreeInput,
  ) => Promise<VerifyNodeDetection<T>> | VerifyNodeDetection<T>,
): Promise<VerifyTreeExecution<T>> {
  const errors = validateVerifyTree(nodes, input.roots);
  if (errors.length > 0) throw new Error(`invalid VerifyTree: ${errors.join("; ")}`);
  const selected = selectVerifyTreeNodes(nodes, input.changedPaths);
  const records: ExecutionRecord<T>[] = [];
  const detectorErrors: DetectorError[] = [];
  const notMeasured = new Set<string>();

  for (const node of orderedNodes(nodes)) {
    if (!selected.has(node.id)) {
      records.push({
        node_id: node.id,
        level: node.level,
        state: "CLEAN",
        outcome: "pruned",
        findings: [],
        not_measured: [],
      });
      continue;
    }

    try {
      const detection = await detector(node, input);
      const measured = [...(detection.not_measured ?? [])];
      measured.forEach((issue) => notMeasured.add(issue));
      records.push({
        node_id: node.id,
        level: node.level,
        state: detection.outcome === "fact" ? "VERIFIED_FACT" : "AMBIGUOUS_SLICE",
        outcome: detection.outcome,
        findings: detection.findings,
        not_measured: measured,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      detectorErrors.push({ detector_id: node.id, message });
      notMeasured.add(`detector_error:${node.id}`);
      records.push({
        node_id: node.id,
        level: node.level,
        state: "AMBIGUOUS_SLICE",
        outcome: "error",
        findings: [],
        not_measured: [`detector_error:${node.id}`],
        error: message,
      });
    }
  }

  return {
    records,
    summary: summarize(records),
    detector_errors: detectorErrors,
    not_measured: [...notMeasured],
    ...(input.externalInputDigest ? { external_input_digest: input.externalInputDigest } : {}),
  };
}
