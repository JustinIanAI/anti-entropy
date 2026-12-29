export interface DagNode {
  id: string;
  depends_on: readonly string[];
}

export function validateDag(nodes: readonly DagNode[]): string[] {
  const errors: string[] = [];
  const byId = new Map<string, DagNode>();
  for (const node of nodes) {
    if (byId.has(node.id)) errors.push(`DAG contains duplicate node id: ${node.id}`);
    byId.set(node.id, node);
  }

  for (const node of nodes) {
    for (const dependency of node.depends_on) {
      if (!byId.has(dependency)) {
        errors.push(`DAG node ${node.id} depends on unknown node: ${dependency}`);
      }
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string, path: string[]): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      const cycleStart = path.indexOf(id);
      errors.push(`DAG contains cycle: ${[...path.slice(cycleStart), id].join(" -> ")}`);
      return;
    }
    visiting.add(id);
    const node = byId.get(id);
    if (node) {
      for (const dependency of node.depends_on) {
        if (byId.has(dependency)) visit(dependency, [...path, id]);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };

  for (const node of nodes) visit(node.id, []);
  return [...new Set(errors)];
}
