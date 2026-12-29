import type {
  GraphAnalysis, QueueChange, QueueEdge, QueueEdgeKind, QueueFoldGroup,
  QueueHunk, QueueRelationship,
} from "./queue-contracts.js";

const COMMON_TOPIC_TOKENS = new Set([
  "bug", "change", "changes", "cleanup", "error", "fix", "fixes", "handling",
  "improve", "improvement", "pr", "refactor", "retry", "update", "updates",
]);
const EDGE_KINDS = new Set<QueueEdgeKind>(["clone_candidate", "depends_on", "symbol_collision", "topic_overlap", "co_touch"]);

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function normalizeHunk(hunk: QueueHunk): QueueHunk {
  return {
    ...hunk,
    ...(hunk.symbols ? { symbols: sortedUnique(hunk.symbols) } : {}),
    ...(hunk.topics ? { topics: sortedUnique(hunk.topics) } : {}),
    ...(hunk.depends_on ? { depends_on: sortedUnique(hunk.depends_on) } : {}),
    ...(hunk.preserve ? { preserve: sortedUnique(hunk.preserve) } : {}),
  };
}

export function normalizeChange(change: QueueChange): QueueChange {
  const hunks = change.hunks?.map(normalizeHunk).sort((left, right) =>
    `${left.path}\0${left.start}\0${left.end}`.localeCompare(`${right.path}\0${right.start}\0${right.end}`));
  return {
    ...change,
    ...(change.refs ? { refs: sortedUnique(change.refs) } : {}),
    ...(change.files ? { files: sortedUnique(change.files) } : {}),
    ...(change.symbols ? { symbols: sortedUnique(change.symbols) } : {}),
    ...(change.topics ? { topics: sortedUnique(change.topics) } : {}),
    ...(change.depends_on ? { depends_on: sortedUnique(change.depends_on) } : {}),
    ...(hunks ? { hunks } : {}),
  };
}

function pathsOf(change: QueueChange): Set<string> {
  return new Set([...(change.files ?? []), ...(change.hunks ?? []).map((hunk) => hunk.path)]);
}

function symbolsOf(change: QueueChange, paths: Set<string>): Set<string> {
  const symbols = new Set<string>();
  const onlyPath = paths.size === 1 ? [...paths][0] : undefined;
  for (const symbol of change.symbols ?? []) {
    symbols.add(!/[#:]/.test(symbol) && onlyPath ? `${onlyPath}#${symbol}` : symbol);
  }
  for (const hunk of change.hunks ?? []) {
    for (const symbol of hunk.symbols ?? []) {
      symbols.add(/[#:]/.test(symbol) ? symbol : `${hunk.path}#${symbol}`);
    }
  }
  return symbols;
}

export function normalizeTopic(value: string): string | undefined {
  const normalized = value.normalize("NFKC").toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
  const tokens = normalized.split(" ").filter(Boolean);
  if (tokens.length < 2 || !tokens.some((token) => !COMMON_TOPIC_TOKENS.has(token))) return undefined;
  return normalized;
}

function topicsOf(change: QueueChange): Set<string> {
  const topics = new Set<string>();
  for (const topic of [...(change.topics ?? []), ...(change.hunks ?? []).flatMap((hunk) => hunk.topics ?? [])]) {
    const normalized = normalizeTopic(topic);
    if (normalized) topics.add(normalized);
  }
  return topics;
}

function intersect(left: Set<string>, right: Set<string>): string[] {
  return [...left].filter((value) => right.has(value)).sort();
}

function hunkRanges(change: QueueChange, path: string): QueueHunk[] {
  return (change.hunks ?? []).filter((hunk) => hunk.path === path);
}

function completeRanges(hunks: QueueHunk[]): boolean {
  return hunks.length > 0 && hunks.every((hunk) =>
    Number.isInteger(hunk.start) && Number.isInteger(hunk.end) && hunk.start >= 0 && hunk.end >= hunk.start);
}

function rangesOverlap(left: QueueHunk[], right: QueueHunk[]): boolean {
  return left.some((a) => right.some((b) => a.start <= b.end && b.start <= a.end));
}

export function analyzeQueueEvidence(input: {
  changes: QueueChange[];
  edges?: QueueEdge[];
  preserve?: string[];
}): GraphAnalysis {
  const changes = input.changes.map(normalizeChange).sort((left, right) => left.id.localeCompare(right.id));
  const byId = new Map(changes.map((change) => [change.id, change]));
  const edgeMap = new Map<string, QueueEdge>();
  const activePairs = new Set<string>();
  const dependentPairs = new Set<string>();
  const dataGaps: string[] = [];
  const pairKey = (left: string, right: string) => [left, right].sort().join("\0");

  function addEdge(from: string, to: string, kind: QueueEdgeKind, refs: string[], preserveOrientation = false): void {
    const directional = kind === "depends_on" || preserveOrientation;
    const [source, target] = directional ? [from, to] : [from, to].sort();
    if (!byId.has(source) || !byId.has(target)) {
      dataGaps.push(`unknown_edge_endpoint:${source}->${target}:${kind}`);
      // Missing dependency edges still drive sequence readiness and its specific gap.
      if (kind !== "depends_on") return;
    }
    const key = `${source}\0${target}\0${kind}`;
    const existing = edgeMap.get(key);
    edgeMap.set(key, {
      from: source, to: target, kind,
      refs: sortedUnique([...(existing?.refs ?? []), ...refs]),
    });
    activePairs.add(pairKey(source, target));
    if (kind === "depends_on") dependentPairs.add(pairKey(source, target));
  }

  for (const edge of input.edges ?? []) {
    if (EDGE_KINDS.has(edge.kind)) {
      addEdge(edge.from, edge.to, edge.kind, edge.refs?.length ? edge.refs : [`explicit:${edge.kind}`], true);
    }
  }
  const evidence = new Map<string, { paths: Set<string>; symbols: Set<string>; topics: Set<string> }>();
  for (const change of changes) {
    const paths = pathsOf(change);
    evidence.set(change.id, { paths, symbols: symbolsOf(change, paths), topics: topicsOf(change) });
    for (const dependency of change.depends_on ?? []) {
      addEdge(dependency, change.id, "depends_on", [`dependency:${dependency}`]);
    }
    for (const other of changes) {
      if (other.id !== change.id && change.base_oid && other.head_oid === change.base_oid) {
        addEdge(other.id, change.id, "depends_on", [`in_flight_base:${change.base_oid}`]);
      }
    }
  }

  for (let i = 0; i < changes.length; i += 1) {
    for (let j = i + 1; j < changes.length; j += 1) {
      const left = changes[i]!;
      const right = changes[j]!;
      const a = evidence.get(left.id)!;
      const b = evidence.get(right.id)!;
      for (const path of intersect(a.paths, b.paths)) addEdge(left.id, right.id, "co_touch", [`path:${path}`]);
      for (const symbol of intersect(a.symbols, b.symbols)) {
        addEdge(left.id, right.id, "symbol_collision", [`symbol:${symbol}`]);
      }
      for (const topic of intersect(a.topics, b.topics)) addEdge(left.id, right.id, "topic_overlap", [`topic:${topic}`]);
    }
  }

  const edgesByPair = new Map<string, QueueEdge[]>();
  for (const edge of edgeMap.values()) {
    const key = pairKey(edge.from, edge.to);
    edgesByPair.set(key, [...(edgesByPair.get(key) ?? []), edge]);
  }

  const relationships: QueueRelationship[] = [];
  const generatedPreserve: string[] = [];
  for (const key of [...activePairs].sort()) {
    const [leftId, rightId] = key.split("\0");
    if (!leftId || !rightId || !byId.has(leftId) || !byId.has(rightId)) continue;
    const left = byId.get(leftId)!;
    const right = byId.get(rightId)!;
    const a = evidence.get(leftId)!;
    const b = evidence.get(rightId)!;
    const sharedPaths = intersect(a.paths, b.paths);
    const sharedSymbols = intersect(a.symbols, b.symbols);
    const pairEdges = edgesByPair.get(key) ?? [];
    const refs = sortedUnique(pairEdges.flatMap((edge) => edge.refs));
    const dependent = dependentPairs.has(key);
    let relationship: QueueRelationship["relationship"] = "unknown";
    let conflict: QueueRelationship["conflict"] = "unknown";

    if (sharedSymbols.length > 0) {
      relationship = "conflict";
      conflict = "symbol_collision";
    } else if (sharedPaths.some((path) => rangesOverlap(hunkRanges(left, path), hunkRanges(right, path))
      && completeRanges(hunkRanges(left, path)) && completeRanges(hunkRanges(right, path)))) {
      relationship = "conflict";
      conflict = "hunk_overlap";
    } else if (sharedPaths.length > 0) {
      const sufficientlyIndependent = sharedPaths.every((path) => {
        const leftRanges = hunkRanges(left, path);
        const rightRanges = hunkRanges(right, path);
        const dependencyFree = [...leftRanges, ...rightRanges].every((hunk) => !hunk.depends_on?.length);
        return completeRanges(leftRanges) && completeRanges(rightRanges)
          && dependencyFree && !rangesOverlap(leftRanges, rightRanges);
      });
      if (sufficientlyIndependent) {
        relationship = dependent ? "depends_on" : "orthogonal";
        conflict = "none";
        for (const [change, other] of [[left, right], [right, left]] as const) {
          const paths = sharedPaths.filter((path) => hunkRanges(change, path).length > 0
            && completeRanges(hunkRanges(change, path)) && completeRanges(hunkRanges(other, path)));
          for (const path of paths) {
            for (const hunk of hunkRanges(change, path)) {
              generatedPreserve.push(`${change.id}/${path}:${hunk.start}-${hunk.end}#orthogonal`);
            }
          }
        }
      } else {
        dataGaps.push(`relationship_evidence:${leftId}:${rightId}`);
      }
    } else if (dependent) {
      relationship = "depends_on";
    } else if (pairEdges.some((edge) => edge.kind === "topic_overlap")) {
      relationship = "topic_overlap";
    } else if (pairEdges.some((edge) => edge.kind === "clone_candidate")) {
      relationship = "clone_candidate";
    }

    relationships.push({ from: leftId, to: rightId, relationship, conflict, refs });
  }

  for (const change of changes) {
    for (const hunk of change.hunks ?? []) {
      if (hunk.independent) {
        generatedPreserve.push(...(hunk.preserve ?? []));
        if (!hunk.preserve?.length) {
          generatedPreserve.push(`${change.id}/${hunk.path}:${hunk.start}-${hunk.end}#independent`);
        }
      }
    }
  }

  const foldGroups: QueueFoldGroup[] = [];
  for (const [field, kind] of [["root_id", "shared_root"], ["foundation_id", "foundation"]] as const) {
    const groups = new Map<string, string[]>();
    for (const change of changes) {
      if (!change[field]) continue;
      groups.set(change[field]!, [...(groups.get(change[field]!) ?? []), change.id]);
    }
    for (const [key, ids] of groups) foldGroups.push({ kind, key, change_ids: sortedUnique(ids) });
  }

  return {
    changes,
    edges: [...edgeMap.values()].sort((left, right) =>
      `${left.from}\0${left.to}\0${left.kind}`.localeCompare(`${right.from}\0${right.to}\0${right.kind}`)),
    relationships: relationships.sort((left, right) => `${left.from}\0${left.to}`.localeCompare(`${right.from}\0${right.to}`)),
    preserve: sortedUnique([...(input.preserve ?? []), ...generatedPreserve]),
    dataGaps: sortedUnique(dataGaps),
    foldGroups: foldGroups.sort((left, right) => `${left.kind}\0${left.key}`.localeCompare(`${right.kind}\0${right.key}`)),
    mixedChanges: changes.filter((change) => change.mixed === true).map((change) => change.id),
  };
}
