import { stableStringify } from "@seg/core/serialization";
import { compareAsOf } from "./preflight-matching.js";
import type { EvidenceCoverage, PreflightEvent, PreflightRequest } from "./preflight-contracts.js";
import type { LocalQueueInput, QueueChange, QueueEdge } from "./queue-contracts.js";

export interface SelectedQueueEvidence {
  data: LocalQueueInput;
  present: boolean;
  coverage: EvidenceCoverage;
  sourceAsOf?: string;
  missing: string[];
}

function time(value: string | undefined): number {
  return value ? Date.parse(value) : Number.NaN;
}

function visibleChanges(changes: QueueChange[] | undefined, asOf: string): QueueChange[] {
  return (changes ?? []).filter((change) => !change.as_of || time(change.as_of) <= time(asOf));
}

function visibleEdges(edges: QueueEdge[] | undefined, ids: Set<string>): QueueEdge[] {
  return (edges ?? []).filter((edge) => ids.has(edge.from) && ids.has(edge.to));
}

export function selectQueueEvidence(request: PreflightRequest, asOf: string): SelectedQueueEvidence {
  const candidates = [
    ...(request.queue ? [{ as_of: request.queue.as_of ?? asOf, queue: request.queue }] : []),
    ...(request.queueSnapshots ?? []),
  ].filter((snapshot) => time(snapshot.as_of) <= time(asOf)).sort((left, right) => compareAsOf(left.as_of, right.as_of)
    || stableStringify(left.queue).localeCompare(stableStringify(right.queue)));
  const selected = candidates.at(-1);
  const selectedChanges = visibleChanges(selected?.queue.changes, asOf);
  const byId = new Map(selectedChanges.map((change) => [change.id, change]));
  const observedAt = new Map(selectedChanges.map((change) => [change.id, change.as_of ?? selected?.as_of ?? ""]));

  const events = (request.events ?? []).filter((event) => time(event.as_of) <= time(asOf))
    .sort((left, right) => compareAsOf(left.as_of, right.as_of)
      || left.event_id.localeCompare(right.event_id)
      || stableStringify(left.change).localeCompare(stableStringify(right.change)));
  for (const event of events) {
    const previous = observedAt.get(event.change.id);
    if (previous && time(previous) > time(event.as_of)) continue;
    byId.set(event.change.id, { ...event.change, as_of: event.as_of });
    observedAt.set(event.change.id, event.as_of);
  }

  const changes = [...byId.values()].sort((left, right) => left.id.localeCompare(right.id));
  const ids = new Set(changes.map((change) => change.id));
  const raw = selected?.queue as (LocalQueueInput & { coverage?: string; missing?: string[] }) | undefined;
  const hasEvents = events.length > 0;
  const present = Boolean(selected || hasEvents);
  const coverage = (raw?.coverage === "full" || raw?.coverage === "partial"
    || raw?.coverage === "stale" || raw?.coverage === "unavailable")
    ? raw.coverage
    : selected ? "full" : hasEvents ? "partial" : "unavailable";
  const data: LocalQueueInput = {
    as_of: asOf,
    changes,
    edges: visibleEdges(selected?.queue.edges, ids),
    preserve: selected?.queue.preserve ?? [],
    sequence: selected?.queue.sequence,
  };
  return {
    data,
    present,
    coverage,
    sourceAsOf: selected?.as_of,
    missing: raw?.missing ?? [],
  };
}
