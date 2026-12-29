import {
  compareGraphPaths,
  graphNodeIds,
  shortestPathsFrom,
  shortestCounterexamplePath,
  type DirectedGraph,
  type GraphPath,
} from "./graph.js";
import { setDifference } from "./sets.js";

export interface LayerPolicy {
  nodeLayers: Readonly<Record<string, string>>;
  allowedDependencies: Readonly<Record<string, readonly string[]>>;
}

export interface CounterexamplePath {
  path: string[];
  edges: string[];
}

export interface LayerViolation extends CounterexamplePath {
  code: "layer_dependency";
  fromLayer: string;
  toLayer: string;
}

export interface GatewayPolicy {
  entries: readonly string[];
  sinks: readonly string[];
  authorizedNodes: readonly string[];
}

export interface GatewayViolation extends CounterexamplePath {
  code: "gateway_bypass";
}

export interface CoverageViolation {
  code: "entrypoint_coverage";
  missing: string[];
}

export interface MonotonicityViolation {
  code: "new_violations";
  newViolations: string[];
}

export interface EnumMismatch {
  code: "enum_mismatch";
  producerOnly: string[];
  consumerOnly: string[];
}

export interface NumericLeViolation {
  code: "numeric_le";
  left: number;
  right: number;
}

function pathEvidence(path: GraphPath): CounterexamplePath {
  return { path: path.nodes, edges: path.edges };
}

export function findLayerViolation(graph: DirectedGraph, policy: LayerPolicy): LayerViolation | null {
  let best: LayerViolation | null = null;
  let bestPath: GraphPath | null = null;

  const nodeIds = graphNodeIds(graph);
  for (const source of nodeIds) {
    const fromLayer = policy.nodeLayers[source];
    if (!fromLayer) continue;
    const allowed = new Set(policy.allowedDependencies[fromLayer] ?? []);
    const paths = shortestPathsFrom(graph, source);

    for (const target of nodeIds) {
      const toLayer = policy.nodeLayers[target];
      if (!toLayer || toLayer === fromLayer || allowed.has(toLayer)) continue;
      const path = paths.get(target) ?? null;
      if (!path || (bestPath && compareGraphPaths(path, bestPath) >= 0)) continue;
      bestPath = path;
      best = { ...pathEvidence(path), code: "layer_dependency", fromLayer, toLayer };
    }
  }

  return best;
}

export function findGatewayBypass(graph: DirectedGraph, policy: GatewayPolicy): GatewayViolation | null {
  const path = shortestCounterexamplePath(graph, policy.entries, policy.sinks, {
    removedNodes: policy.authorizedNodes,
  });
  return path ? { ...pathEvidence(path), code: "gateway_bypass" } : null;
}

export function findEntrypointCoverageGaps(
  entries: Iterable<string>,
  scanned: Iterable<string>,
): CoverageViolation | null {
  const missing = setDifference(entries, scanned);
  return missing.length > 0 ? { code: "entrypoint_coverage", missing } : null;
}

export function findNewViolations(
  baseViolations: Iterable<string>,
  targetViolations: Iterable<string>,
): MonotonicityViolation | null {
  const added = setDifference(targetViolations, baseViolations);
  return added.length > 0 ? { code: "new_violations", newViolations: added } : null;
}

export function findEnumMismatch(
  producerValues: Iterable<string>,
  consumerValues: Iterable<string>,
): EnumMismatch | null {
  const producerOnly = setDifference(producerValues, consumerValues);
  const consumerOnly = setDifference(consumerValues, producerValues);
  return producerOnly.length > 0 || consumerOnly.length > 0
    ? { code: "enum_mismatch", producerOnly, consumerOnly }
    : null;
}

export function findNumericLeViolation(left: number, right: number): NumericLeViolation | null {
  return left <= right ? null : { code: "numeric_le", left, right };
}
