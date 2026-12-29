export interface GraphEdge {
  from: string;
  to: string;
  id?: string;
}

export interface DirectedGraph {
  nodes?: readonly string[];
  edges: readonly GraphEdge[];
}

export interface GraphPath {
  nodes: string[];
  edges: string[];
}

export interface PathSearchOptions {
  removedNodes?: readonly string[];
}

export type RelationPair = [from: string, to: string];

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function edgeLabel(edge: GraphEdge): string {
  return edge.id ?? `${edge.from}->${edge.to}`;
}

export function compareGraphPaths(left: GraphPath, right: GraphPath): number {
  if (left.nodes.length !== right.nodes.length) return left.nodes.length - right.nodes.length;
  for (let index = 0; index < left.nodes.length; index += 1) {
    const comparison = compareStrings(left.nodes[index]!, right.nodes[index]!);
    if (comparison !== 0) return comparison;
  }
  for (let index = 0; index < left.edges.length; index += 1) {
    const comparison = compareStrings(left.edges[index]!, right.edges[index]!);
    if (comparison !== 0) return comparison;
  }
  return 0;
}

export function graphNodeIds(graph: DirectedGraph): string[] {
  const nodes = new Set(graph.nodes ?? []);
  for (const edge of graph.edges) {
    nodes.add(edge.from);
    nodes.add(edge.to);
  }
  return [...nodes].sort(compareStrings);
}

function adjacency(graph: DirectedGraph): Map<string, GraphEdge[]> {
  const result = new Map<string, GraphEdge[]>();
  for (const edge of graph.edges) {
    const edges = result.get(edge.from) ?? [];
    edges.push(edge);
    result.set(edge.from, edges);
  }
  for (const edges of result.values()) {
    edges.sort(
      (left, right) =>
        compareStrings(left.to, right.to) || compareStrings(edgeLabel(left), edgeLabel(right)),
    );
  }
  return result;
}

export function transitiveClosure(graph: DirectedGraph): RelationPair[] {
  const outgoing = adjacency(graph);
  const pairs: RelationPair[] = [];

  for (const source of graphNodeIds(graph)) {
    const reached = new Set<string>();
    const stack = [...(outgoing.get(source) ?? [])];
    while (stack.length > 0) {
      const edge = stack.pop()!;
      if (reached.has(edge.to)) continue;
      reached.add(edge.to);
      stack.push(...(outgoing.get(edge.to) ?? []));
    }
    for (const target of [...reached].sort(compareStrings)) pairs.push([source, target]);
  }

  return pairs;
}

export function shortestCounterexamplePath(
  graph: DirectedGraph,
  sources: readonly string[],
  sinks: readonly string[],
  options: PathSearchOptions = {},
): GraphPath | null {
  const outgoing = adjacency(graph);
  const removed = new Set(options.removedNodes ?? []);
  const targets = new Set(sinks);
  const initial = [...new Set(sources)]
    .filter((source) => !removed.has(source))
    .sort(compareStrings)
    .map((source): GraphPath => ({ nodes: [source], edges: [] }));
  const queue: GraphPath[] = initial;
  const visited = new Set(initial.map((path) => path.nodes[0]!));

  while (queue.length > 0) {
    queue.sort(compareGraphPaths);
    const current = queue.shift()!;
    const node = current.nodes[current.nodes.length - 1]!;
    if (targets.has(node)) return current;

    for (const edge of outgoing.get(node) ?? []) {
      if (removed.has(edge.to) || visited.has(edge.to)) continue;
      visited.add(edge.to);
      queue.push({
        nodes: [...current.nodes, edge.to],
        edges: [...current.edges, edgeLabel(edge)],
      });
    }
  }

  return null;
}

export function shortestPathsFrom(graph: DirectedGraph, source: string): Map<string, GraphPath> {
  const outgoing = adjacency(graph);
  const initial: GraphPath = { nodes: [source], edges: [] };
  const queue: GraphPath[] = [initial];
  const paths = new Map<string, GraphPath>([[source, initial]]);
  while (queue.length > 0) {
    queue.sort(compareGraphPaths);
    const current = queue.shift()!;
    const node = current.nodes[current.nodes.length - 1]!;
    for (const edge of outgoing.get(node) ?? []) {
      if (paths.has(edge.to)) continue;
      const next = {
        nodes: [...current.nodes, edge.to],
        edges: [...current.edges, edgeLabel(edge)],
      };
      paths.set(edge.to, next);
      queue.push(next);
    }
  }
  return paths;
}

export function shortestPath(
  graph: DirectedGraph,
  source: string,
  target: string,
  options: PathSearchOptions = {},
): GraphPath | null {
  return shortestCounterexamplePath(graph, [source], [target], options);
}

export function isReachable(
  graph: DirectedGraph,
  source: string,
  target: string,
  options: PathSearchOptions = {},
): boolean {
  return shortestPath(graph, source, target, options) !== null;
}
