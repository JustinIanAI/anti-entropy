import { createHash } from "node:crypto";
import { stableStringify } from "@seg/core";
import type { SourceCollection, SourceCoverage, SourceError } from "@seg/infra";
import { InputError } from "./errors.js";
import { dedupeQueueChanges } from "./queue-sources.js";

export interface QueueChange {
  id: string;
  source_kind: "remote_pr" | "local_worktree";
  target_content_oid: string;
  role: "foundation" | "point_fix" | "consumer" | "independent" | "unknown";
  health: "ready" | "blocked" | "unknown";
  health_evidence_ref?: string;
  head_oid?: string;
  content_oid?: string | null;
  base_oid?: string | null;
  refs?: string[];
  as_of?: string;
  coverage?: SourceCoverage;
  repository?: string;
  pr_number?: number;
  worktree_path?: string;
  dirty?: boolean;
}

export interface QueueEdge {
  from: string;
  to: string;
  kind: "clone_candidate" | "depends_on" | "symbol_collision" | "topic_overlap" | "co_touch";
  refs: string[];
}

export interface QueueView {
  schema_version: "seg_queue_view_v1";
  snapshot_id: string;
  base_oid: string;
  as_of: string;
  coverage: "full" | "partial" | "stale" | "unavailable";
  missing: string[];
  changes: QueueChange[];
  edges: QueueEdge[];
  preserve: string[];
  sequence: string[];
  errors?: SourceError[];
}

export interface LocalQueueInput {
  base_oid?: string;
  as_of?: string;
  changes?: QueueChange[];
  edges?: QueueEdge[];
  preserve?: string[];
  sequence?: string[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function sequence(changes: readonly QueueChange[], edges: readonly QueueEdge[]): string[] {
  const ids = changes.map((change) => change.id).sort();
  const known = new Set(ids);
  const indegree = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map(ids.map((id) => [id, [] as string[]]));
  for (const edge of edges.filter((edge) => edge.kind === "depends_on")) {
    if (!known.has(edge.from) || !known.has(edge.to)) {
      throw new InputError("invalid_queue_edge", `unknown queue edge endpoint: ${edge.from} -> ${edge.to}`);
    }
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)!.push(edge.to);
  }
  const ready = ids.filter((id) => indegree.get(id) === 0);
  const result: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift()!;
    result.push(id);
    for (const target of outgoing.get(id)!.sort()) {
      const degree = indegree.get(target)! - 1;
      indegree.set(target, degree);
      if (degree === 0) ready.push(target);
    }
    ready.sort();
  }
  if (result.length !== ids.length) throw new InputError("queue_cycle", "dependency graph contains a cycle");
  return result;
}

export function inspectLocalQueue(input: {
  data?: LocalQueueInput;
  asOf?: string;
  now?: string;
  collection?: SourceCollection;
}): QueueView {
  const asOf = input.data?.as_of ?? input.asOf ?? input.now ?? new Date().toISOString();
  if (!input.data && !input.collection) {
    const base = "unresolved";
    const identity = createHash("sha256").update(stableStringify({ base, asOf })).digest("hex").slice(0, 20);
    return {
      schema_version: "seg_queue_view_v1",
      snapshot_id: `queue-${identity}`,
      base_oid: base,
      as_of: asOf,
      coverage: "unavailable",
      missing: ["open_pr_queue"],
      changes: [],
      edges: [],
      preserve: [],
      sequence: [],
    };
  }
  const data: LocalQueueInput = input.data ?? {
    changes: input.collection
      ? dedupeQueueChanges(input.collection.changes).map((change) => ({
          ...change,
          role: "unknown" as const,
          health: "unknown" as const,
        }))
      : [],
  };
  const changes = [...(data.changes ?? [])].sort((left, right) => left.id.localeCompare(right.id));
  if (new Set(changes.map((change) => change.id)).size !== changes.length) {
    throw new InputError("duplicate_queue_change", "queue change ids must be unique");
  }
  const edges = [...(data.edges ?? [])]
    .map((edge) => ({ ...edge, refs: unique(edge.refs) }))
    .sort((left, right) => left.from.localeCompare(right.from)
      || left.to.localeCompare(right.to) || left.kind.localeCompare(right.kind));
  const base = data.base_oid ?? (input.collection ? "unresolved" : "local-queue");
  const preserve = unique(data.preserve ?? []);
  const coverage = input.collection?.coverage ?? "full";
  const missing = unique(input.collection?.missing ?? []);
  const errors = input.collection?.errors ?? [];
  const identityInput = input.collection
    ? { base, asOf, changes, edges, preserve, coverage, missing, errors }
    : { base, asOf, changes, edges, preserve };
  const identity = createHash("sha256")
    .update(stableStringify(identityInput))
    .digest("hex").slice(0, 20);
  return {
    schema_version: "seg_queue_view_v1",
    snapshot_id: `queue-${identity}`,
    base_oid: base,
    as_of: asOf,
    coverage,
    missing,
    changes,
    edges,
    preserve,
    sequence: data.sequence ?? sequence(changes, edges),
    ...(input.collection ? { errors } : {}),
  };
}

export function createIntentPreflight(intent?: string) {
  return {
    schema_version: "seg_preflight_result_v1",
    analysis_status: "ready",
    mode: "intent_only",
    intent: intent ?? "",
    root_causes: [],
    foundations: [],
    guidance: {
      recommended_route: "reuse_canonical_owner",
      summary: "未提供 Git diff；仅执行意图级基础预检。编码前复用既有 canonical owner，队列与在途 foundation 未采集。",
    },
    data_completeness: {
      open_pr_queue: "unavailable",
      formal_graph: "unavailable",
      native_receipts: "off",
    },
  };
}

export function buildEmptyDigest(queue: QueueView): {
  schema_version: "seg_digest_build_v1";
  status: "unavailable";
  reason: "empty_queue";
  queue_snapshot_id: string;
  markdown: string;
} {
  return {
    schema_version: "seg_digest_build_v1",
    status: "unavailable",
    reason: "empty_queue",
    queue_snapshot_id: queue.snapshot_id,
    markdown: "## Queue digest\n\nStatus: unavailable (empty queue; no remote data was fetched).\n",
  };
}
