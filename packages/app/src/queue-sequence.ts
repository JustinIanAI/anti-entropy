import type {
  QueueChange, QueueClosureEntry, QueueEdge, QueueReadiness, QueueRelationship,
} from "./queue-contracts.js";

export interface SequenceAnalysis {
  sequence: string[];
  readiness: QueueReadiness[];
  parallelGroups: string[][];
  transitiveClosure: QueueClosureEntry[];
  dataGaps: string[];
}

const ROLE_PRIORITY: Record<QueueChange["role"], number> = {
  foundation: 0,
  independent: 1,
  point_fix: 2,
  consumer: 3,
  unknown: 4,
};

function rolePriority(change: QueueChange): number {
  return ROLE_PRIORITY[change.role] ?? ROLE_PRIORITY.unknown;
}

function firstDependencyIssue(
  id: string,
  dependencies: Map<string, Set<string>>,
  readiness: Map<string, QueueReadiness>,
): QueueReadiness | undefined {
  for (const dependency of [...(dependencies.get(id) ?? [])].sort()) {
    const status = readiness.get(dependency);
    if (status?.status === "unknown") {
      return { id, status: "unknown", reason: `dependency_unknown:${dependency}` };
    }
    if (status?.status === "blocked") {
      return { id, status: "blocked", reason: `dependency_blocked:${dependency}` };
    }
  }
  return undefined;
}

export function analyzeQueueSequence(
  changes: QueueChange[],
  edges: QueueEdge[],
  relationships: QueueRelationship[],
): SequenceAnalysis {
  const ids = new Set(changes.map((change) => change.id));
  const byId = new Map(changes.map((change) => [change.id, change]));
  const dependencies = new Map<string, Set<string>>(changes.map((change) => [change.id, new Set()]));
  const dependents = new Map<string, Set<string>>(changes.map((change) => [change.id, new Set()]));
  const dataGaps = new Set<string>();

  for (const edge of edges) {
    if (edge.kind !== "depends_on" || !ids.has(edge.to)) continue;
    dependencies.get(edge.to)!.add(edge.from);
    if (ids.has(edge.from)) dependents.get(edge.from)!.add(edge.to);
  }
  for (const [id, deps] of dependencies) {
    for (const dependency of deps) {
      if (!ids.has(dependency)) dataGaps.add(`missing_dependency:${id}->${dependency}`);
    }
  }

  const indegree = new Map<string, number>();
  for (const [id, deps] of dependencies) {
    indegree.set(id, [...deps].filter((dependency) => ids.has(dependency)).length);
  }
  const queue = [...ids].filter((id) => indegree.get(id) === 0).sort();
  const topological: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    topological.push(id);
    for (const dependent of [...(dependents.get(id) ?? [])].sort()) {
      const next = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, next);
      if (next === 0) {
        queue.push(dependent);
        queue.sort();
      }
    }
  }

  function reachesSelf(start: string): boolean {
    const visited = new Set<string>();
    const stack = [...(dependents.get(start) ?? [])];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (id === start) return true;
      if (visited.has(id)) continue;
      visited.add(id);
      stack.push(...(dependents.get(id) ?? []));
    }
    return false;
  }

  const cyclic = new Set<string>();
  for (const id of ids) {
    if (!topological.includes(id) && reachesSelf(id)) {
      cyclic.add(id);
      dataGaps.add(`dependency_cycle:${id}`);
    }
  }

  const conflictWith = new Map<string, string>();
  for (const relationship of relationships) {
    if (relationship.relationship !== "conflict") continue;
    for (const [id, other] of [[relationship.from, relationship.to], [relationship.to, relationship.from]] as const) {
      const current = conflictWith.get(id);
      conflictWith.set(id, current && current < other ? current : other);
    }
  }

  function ownReadiness(id: string): QueueReadiness | undefined {
    const change = byId.get(id)!;
    const missing = [...(dependencies.get(id) ?? [])].sort().find((dependency) => !ids.has(dependency));
    if (missing) return { id, status: "unknown", reason: `missing_dependency:${missing}` };
    if (change.health === "blocked") return { id, status: "blocked", reason: "health_blocked" };
    if (change.health !== "ready") return { id, status: "unknown", reason: "health_unknown" };
    if (conflictWith.has(id)) {
      return { id, status: "blocked", reason: `relationship_conflict:${conflictWith.get(id)}` };
    }
    return undefined;
  }

  const readiness = new Map<string, QueueReadiness>();
  for (const id of topological) {
    const own = ownReadiness(id) ?? firstDependencyIssue(id, dependencies, readiness);
    readiness.set(id, own ?? { id, status: "ready", reason: "dependencies_ready" });
  }
  for (const id of cyclic) {
    readiness.set(id, ownReadiness(id) ?? { id, status: "blocked", reason: "dependency_cycle" });
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...ids].sort()) {
      if (readiness.has(id)) continue;
      const own = ownReadiness(id) ?? firstDependencyIssue(id, dependencies, readiness);
      if (own) {
        readiness.set(id, own);
        changed = true;
      }
    }
  }
  for (const id of ids) {
    if (!readiness.has(id)) readiness.set(id, { id, status: "blocked", reason: "dependency_cycle" });
  }

  const closure: QueueClosureEntry[] = [];
  for (const source of [...ids].sort()) {
    const visited = new Set<string>([source]);
    const pending = [...(dependents.get(source) ?? [])].sort().map((id) => ({ id, path: [source, id] }));
    while (pending.length > 0) {
      const { id, path } = pending.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      if (path.length >= 3) {
        closure.push({ from: source, to: id, kind: "depends_on", path, refs: ["transitive_depends_on"] });
      }
      for (const next of [...(dependents.get(id) ?? [])].sort()) {
        pending.push({ id: next, path: [...path, next] });
      }
    }
  }

  const remaining = new Map<string, number>();
  for (const [id, deps] of dependencies) {
    if (readiness.get(id)?.status !== "ready") continue;
    remaining.set(id, [...deps].filter((dependency) => readiness.get(dependency)?.status === "ready").length);
  }
  const emitted = new Set<string>();
  const parallelGroups: string[][] = [];
  while (true) {
    const candidates = [...(remaining.keys())].filter((id) => !emitted.has(id) && remaining.get(id) === 0);
    if (candidates.length === 0) break;
    const priority = Math.min(...candidates.map((id) => rolePriority(byId.get(id)!)));
    const group = candidates.filter((id) => rolePriority(byId.get(id)!) === priority).sort();
    parallelGroups.push(group);
    for (const id of group) {
      emitted.add(id);
      for (const dependent of dependents.get(id) ?? []) {
        if (remaining.has(dependent)) remaining.set(dependent, (remaining.get(dependent) ?? 1) - 1);
      }
    }
  }
  const readySequence = parallelGroups.flat();
  const deferred = [...ids].filter((id) => !emitted.has(id)).sort();
  const sequence = [...readySequence, ...deferred];

  return {
    sequence,
    readiness: [...readiness.values()].sort((left, right) => left.id.localeCompare(right.id)),
    parallelGroups,
    transitiveClosure: closure.sort((left, right) =>
      `${left.from}\0${left.to}\0${left.path.join("\0")}`.localeCompare(`${right.from}\0${right.to}\0${right.path.join("\0")}`)),
    dataGaps: [...dataGaps].sort(),
  };
}
