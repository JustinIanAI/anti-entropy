import { createHash } from "node:crypto";
import { stableStringify } from "@seg/core";
import type { SourceCollection, SourceError } from "@seg/infra";
import { InputError } from "@seg/app/errors";
import { analyzeQueueEvidence } from "./queue-evidence.js";
import { detectCloneCandidates } from "./clone-candidates.js";
import { analyzeQueueSequence } from "./queue-sequence.js";
import { dedupeQueueChanges } from "./queue-sources.js";
import type { LocalQueueInput, QueueChange, QueueView } from "./queue-contracts.js";

export type {
  LocalQueueInput, QueueChange, QueueEdge, QueueView, QueueRole, QueueHealth,
  QueueEdgeKind, QueueHunk, QueueRelationship, QueueReadiness, QueueClosureEntry,
  QueueFoldGroup, GraphAnalysis, CloneFunctionEvidence,
} from "./queue-contracts.js";

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export function inspectLocalQueue(input: {
  data?: LocalQueueInput;
  asOf?: string;
  now?: string;
  collection?: SourceCollection;
}): QueueView {
  const asOf = input.data?.as_of ?? input.asOf ?? input.now ?? new Date().toISOString();
  if (!input.data && !input.collection) {
    const baseOid = "unresolved";
    const identity = createHash("sha256").update(stableStringify({ base: baseOid, asOf })).digest("hex").slice(0, 20);
    return {
      schema_version: "seg_queue_view_v1",
      snapshot_id: `queue-${identity}`,
      base_oid: baseOid,
      as_of: asOf,
      coverage: "unavailable",
      missing: ["open_pr_queue"],
      changes: [],
      edges: [],
      preserve: [],
      sequence: [],
      mixed_status: "unknown",
      mixed_unknown_changes: [],
    };
  }

  const collectionChanges = input.collection
    ? dedupeQueueChanges(input.collection.changes as Parameters<typeof dedupeQueueChanges>[0]) as QueueChange[]
    : [];
  const evidenceById = new Map((input.data?.changes ?? []).map((change) => [change.id, change]));
  const collected = collectionChanges.map((change) => {
    const evidence = evidenceById.get(change.id);
    return {
      ...evidence,
      ...change,
      role: evidence?.role ?? "unknown",
      health: evidence?.health ?? "unknown",
    } as QueueChange;
  });
  const explicit = input.collection ? [] : (input.data?.changes ?? []).map((change) => ({
    ...change,
    role: change.role ?? "unknown",
    health: change.health ?? "unknown",
  }));
  const changes = input.collection ? collected : explicit;
  if (new Set(changes.map((change) => change.id)).size !== changes.length) {
    throw new InputError("duplicate_queue_change", "queue change ids must be unique");
  }

  const base = input.data?.base_oid ?? (input.collection ? "unresolved" : "local-queue");
  const cloneEdges = detectCloneCandidates(input.data?.clone_functions ?? []);
  const analysis = analyzeQueueEvidence({
    changes,
    edges: [...(input.data?.edges ?? []), ...cloneEdges],
    preserve: input.data?.preserve ?? [],
  });
  const sequenceAnalysis = analyzeQueueSequence(analysis.changes, analysis.edges, analysis.relationships);
  const sequence = input.data?.sequence ?? sequenceAnalysis.sequence;
  const coverage = input.collection?.coverage ?? "full";
  const missing = unique(input.collection?.missing ?? input.data?.missing ?? []);
  const errors: SourceError[] = input.collection?.errors ?? input.data?.errors ?? [];
  const dataGaps = unique([
    ...(input.data?.data_gaps ?? []), ...analysis.dataGaps, ...sequenceAnalysis.dataGaps,
  ]);
  const identityInput = input.collection
    ? { base, asOf, changes: analysis.changes, edges: analysis.edges, preserve: analysis.preserve, coverage, missing, errors, dataGaps }
    : { base, asOf, changes: analysis.changes, edges: analysis.edges, preserve: analysis.preserve, dataGaps };
  const identity = createHash("sha256").update(stableStringify(identityInput)).digest("hex").slice(0, 20);
  const mixedUnknownChanges = analysis.changes
    .filter((change) => typeof change.mixed !== "boolean")
    .map((change) => change.id);
  const labeledChanges = analysis.changes.length - mixedUnknownChanges.length;
  const mixedStatus = labeledChanges === 0
    ? "unknown"
    : mixedUnknownChanges.length > 0 ? "partial" : "full";

  return {
    schema_version: "seg_queue_view_v1",
    snapshot_id: `queue-${identity}`,
    base_oid: base,
    as_of: asOf,
    coverage,
    missing,
    changes: analysis.changes,
    edges: analysis.edges,
    preserve: analysis.preserve,
    sequence,
    relationships: analysis.relationships,
    readiness: sequenceAnalysis.readiness,
    parallel_groups: sequenceAnalysis.parallelGroups,
    transitive_closure: sequenceAnalysis.transitiveClosure,
    fold_groups: analysis.foldGroups,
    mixed_changes: analysis.mixedChanges,
    mixed_status: mixedStatus,
    mixed_unknown_changes: mixedUnknownChanges,
    data_gaps: dataGaps,
    ...(input.collection || input.data?.errors ? { errors } : {}),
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
