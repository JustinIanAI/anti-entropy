import { createHash } from "node:crypto";
import { InputError } from "@seg/app/errors";
import { inspectLocalQueue } from "./local-queue.js";
import {
  buildQuery, changeRelevant, compareAsOf, type PreflightQuery,
} from "./preflight-matching.js";
import {
  canonicalSignposts, gatewaySignposts, polyfillSignposts, type AddSignpost, type SignpostInput,
} from "./preflight-rules.js";
import type {
  PreflightRequest, PreflightResult, PreflightSignpost,
} from "./preflight-contracts.js";
import { selectQueueEvidence } from "./preflight-timeline.js";
import type { QueueView } from "./queue-contracts.js";

function signpostId(kind: string, subject: string): string {
  const digest = createHash("sha256").update(`${kind}\0${subject}`).digest("hex").slice(0, 16);
  return `preflight:${kind}:${digest}`;
}

function latest(left: string | undefined, right: string): string {
  return left && compareAsOf(left, right) >= 0 ? left : right;
}

function unorderedPairKey(left: string, right: string): string {
  return left < right ? `${left}\0${right}` : `${right}\0${left}`;
}

export class PreflightService {
  private readonly now: () => string;

  constructor(options: { now?: () => string } = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  inspect(request: PreflightRequest): PreflightResult {
    const asOf = request.asOf ?? this.now();
    if (!Number.isFinite(Date.parse(asOf))) throw new InputError("invalid_as_of", "asOf must be a valid RFC3339 timestamp");
    const paths = [...new Set(request.paths ?? [])].sort();
    const query = buildQuery(request.intent, paths);
    const selected = selectQueueEvidence(request, asOf);
    const queue = selected.present ? inspectLocalQueue({ data: selected.data, asOf }) : undefined;
    const gaps = new Set<string>();
    const snapshotTime = request.snapshot?.captured_at ?? request.snapshot?.as_of;
    const snapshot = snapshotTime && Date.parse(snapshotTime) > Date.parse(asOf) ? undefined : request.snapshot;
    const capabilities = (request.capabilities ?? [])
      .filter((capability) => !capability.as_of || Date.parse(capability.as_of) <= Date.parse(asOf))
      .map((capability) => capability.in_flight?.as_of && Date.parse(capability.in_flight.as_of) > Date.parse(asOf)
        ? { ...capability, in_flight: undefined } : capability);
    const sourceAsOf = snapshot?.captured_at ?? snapshot?.as_of ?? selected.sourceAsOf ?? asOf;
    const contextRefs = new Set(request.contextRefs ?? []);
    if (snapshot?.snapshot_id) contextRefs.add(`snapshot:${snapshot.snapshot_id}`);
    if (snapshot?.config_base_oid) contextRefs.add(`config_base:${snapshot.config_base_oid}`);
    const signposts = new Map<string, PreflightSignpost>();
    const add: AddSignpost = (input) => this.addSignpost(signposts, input, sourceAsOf, [...contextRefs]);

    canonicalSignposts(capabilities, query, sourceAsOf, add, gaps);
    gatewaySignposts(request.architecture, query, sourceAsOf, add);
    polyfillSignposts(capabilities, query, request.upstreamCatalog ?? [], asOf, sourceAsOf, add, gaps);

    const foundations = this.queueSignposts(queue, query, sourceAsOf, add, gaps);
    for (const capability of capabilities) {
      const id = capability.in_flight?.change_id ?? capability.in_flight?.id;
      if (id) foundations.add(id);
    }
    for (const gap of queue?.data_gaps ?? []) gaps.add(gap);

    const coverage = this.coverage(request, selected.coverage, paths, gaps, asOf, selected.missing);
    if (signposts.size === 0) {
      add({
        kind: "none", subject: "no-matching-signpost", confidence: gaps.size ? "low" : "medium",
        refs: [`as_of:${asOf}`, `coverage:open_pr_queue:${coverage.open_pr_queue}`,
          `coverage:capabilities:${coverage.capabilities}`, `coverage:base_graph:${coverage.formal_graph}`],
        action: "No matching signpost was measured; this does not prove that unknown foundations or conflicts are absent.",
      });
    }
    const ordered = [...signposts.values()].sort((left, right) => left.kind.localeCompare(right.kind)
      || left.subject.localeCompare(right.subject) || left.id.localeCompare(right.id));
    const kinds = new Set(ordered.map((item) => item.kind));
    const route = kinds.has("wait") ? "align_with_foundation"
      : kinds.has("overlap") ? "review_overlap"
        : kinds.has("migrate") ? "migrate_downstream_polyfill"
          : "reuse_canonical_owner";
    const { as_of: _asOf, ...rest } = coverage;
    const hasEvidence = Boolean(paths.length || request.queue || request.queueSnapshots?.length
      || request.events?.length || request.capabilities || request.upstreamCatalog
      || request.architecture || request.snapshot);
    return {
      schema_version: "seg_preflight_result_v1",
      analysis_status: "ready",
      mode: hasEvidence ? "evidence_assisted" : "intent_only",
      intent: request.intent ?? "",
      paths,
      as_of: asOf,
      non_blocking: true,
      root_causes: [],
      foundations: [...foundations].sort(),
      preserve: [...(queue?.preserve ?? [])].sort(),
      source_refs: [...contextRefs].sort(),
      guidance: {
        recommended_route: route,
        summary: !hasEvidence
          ? "未提供 Git diff；仅执行意图级基础预检。编码前复用既有 canonical owner，队列与在途 foundation 未采集。"
          : `Preflight is advisory and non-blocking: ${ordered.length} deterministic signpost(s); unknown evidence remains explicit.`,
      },
      signposts: ordered,
      coverage,
      data_completeness: { ...rest, native_receipts: "off" },
    };
  }

  private addSignpost(
    target: Map<string, PreflightSignpost>, input: SignpostInput, defaultSource: string, contextRefs: string[],
  ): void {
    const id = signpostId(input.kind, input.subject);
    const previous = target.get(id);
    const refs = [...new Set([...(previous?.evidence_refs ?? []), ...input.refs, ...contextRefs])].sort();
    const confidenceRank = { low: 0, medium: 1, high: 2 } as const;
    target.set(id, {
      id,
      kind: input.kind,
      subject: input.subject,
      severity: previous?.severity === "warning" || input.severity === "warning" ? "warning" : "info",
      confidence: previous && confidenceRank[previous.confidence] > confidenceRank[input.confidence ?? "medium"]
        ? previous.confidence : input.confidence ?? "medium",
      evidence_refs: refs,
      action: previous && previous.action < input.action ? previous.action : input.action,
      source_as_of: latest(previous?.source_as_of, input.sourceAsOf ?? defaultSource),
      blocking: false,
    });
  }

  private queueSignposts(
    queue: QueueView | undefined, query: PreflightQuery, sourceAsOf: string,
    add: AddSignpost, gaps: Set<string>,
  ): Set<string> {
    const foundations = new Set<string>();
    if (!queue) return foundations;
    const changes = new Map(queue.changes.map((change) => [change.id, change]));
    const readiness = new Map((queue.readiness ?? []).map((item) => [item.id, item]));
    const relevance = new Map<string, boolean>();
    const relevant = (id: string): boolean => {
      const cached = relevance.get(id);
      if (cached !== undefined) return cached;
      const value = changeRelevant(changes.get(id)!, query);
      relevance.set(id, value);
      return value;
    };
    const relationships = new Map<string, NonNullable<QueueView["relationships"]>[number]>();
    for (const relationship of queue.relationships ?? []) {
      const key = unorderedPairKey(relationship.from, relationship.to);
      if (!relationships.has(key)) relationships.set(key, relationship);
    }
    for (const change of [...queue.changes].sort((left, right) => left.id.localeCompare(right.id))) {
      if (change.role !== "foundation" || !relevant(change.id)) continue;
      foundations.add(change.id);
      const state = readiness.get(change.id);
      const blocked = change.health === "blocked" || state?.status === "blocked";
      const ready = change.health === "ready" && state?.status === "ready";
      const unknown = !blocked && !ready;
      if (unknown) gaps.add(`foundation_health_unknown:${change.id}`);
      const reason = state?.reason ?? (unknown ? "health_unknown" : state?.status ?? "ready");
      add({
        kind: blocked || unknown ? "wait" : "reuse", subject: change.id,
        severity: blocked ? "warning" : "info", confidence: blocked || ready ? "high" : "low",
        refs: [`change:${change.id}`, `health:${change.health ?? "unknown"}`, `readiness:${reason}`,
          ...(change.refs ?? [])],
        action: blocked ? "Align with the blocked foundation before duplicating it."
          : unknown ? "Foundation state is unknown; align and verify instead of assuming absence."
            : "Reuse the ready foundation and keep its declared boundary.",
        sourceAsOf: change.as_of ?? sourceAsOf,
      });
    }

    const pairs = new Map<string, { from: string; to: string; refs: Set<string> }>();
    for (const edge of queue.edges) {
      if (edge.kind !== "topic_overlap" && edge.kind !== "co_touch") continue;
      const from = edge.from < edge.to ? edge.from : edge.to;
      const to = edge.from < edge.to ? edge.to : edge.from;
      if (query.hasQuery && !relevant(from) && !relevant(to)) continue;
      if (changes.get(from)?.role === "foundation" || changes.get(to)?.role === "foundation") continue;
      const key = `${from}\0${to}`;
      const pair = pairs.get(key) ?? { from, to, refs: new Set<string>() };
      for (const ref of edge.refs) pair.refs.add(ref);
      pairs.set(key, pair);
    }
    for (const pair of [...pairs.values()].sort((left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to))) {
      const relationship = relationships.get(`${pair.from}\0${pair.to}`);
      if (relationship) pair.refs.add(`relationship:${relationship.relationship}:${relationship.conflict}`);
      const anchors = queue.preserve.filter((anchor) => anchor.startsWith(`${pair.from}/`) || anchor.startsWith(`${pair.to}/`));
      const pairChanges = [changes.get(pair.from), changes.get(pair.to)];
      const observed = pairChanges.map((change) => change?.as_of).filter(Boolean).sort().at(-1);
      add({
        kind: "overlap", subject: `pair:${pair.from}:${pair.to}`, severity: "warning",
        confidence: relationship?.conflict === "unknown" ? "medium" : "high",
        refs: [...pair.refs],
        action: `Review duplicate topic/co-touch overlap and reuse boundaries; preserve orthogonal hunks${anchors.length ? `: ${anchors.join(", ")}` : " only where evidence is complete"}.`,
        sourceAsOf: observed ?? sourceAsOf,
      });
    }
    return foundations;
  }

  private coverage(
    request: PreflightRequest, queue: string, paths: string[], gaps: Set<string>, asOf: string,
    queueMissing: string[],
  ): PreflightResult["coverage"] {
    const missing = new Set<string>(queueMissing);
    if (queue === "unavailable") missing.add("open_pr_queue");
    if (queue === "partial") missing.add("open_pr_queue_complete");
    if (queue === "stale") missing.add("fresh_open_pr_queue");
    if (!request.capabilities) missing.add("capability_catalog");
    if (!request.architecture) missing.add("base_architecture_graph");
    if (!request.upstreamCatalog) missing.add("upstream_catalog");
    if (!paths.length) missing.add("candidate_paths");
    const notMeasured = new Set<string>([...gaps, ...queueMissing]);
    notMeasured.add("git_diff");
    if (queue !== "full") notMeasured.add("in_flight_foundation_absence");
    if (!request.capabilities) notMeasured.add("canonical_owner_uniqueness");
    if (!request.architecture) notMeasured.add("mandatory_gateway_routes");
    if (!request.upstreamCatalog) notMeasured.add("upstream_polyfill_readiness");
    return {
      as_of: asOf, open_pr_queue: queue as PreflightResult["coverage"]["open_pr_queue"],
      formal_graph: request.architecture ? "full" : "unavailable",
      base_graph: request.architecture ? "full" : "unavailable",
      capabilities: request.capabilities ? "full" : "unavailable",
      upstream_catalog: request.upstreamCatalog ? "full" : "unavailable",
      candidate_paths: paths.length ? "full" : "unavailable", git_diff: "unavailable",
      missing: [...missing].sort(), not_measured: [...notMeasured].sort(),
    };
  }
}

export function createIntentPreflight(intent?: string, asOf = new Date().toISOString()): PreflightResult {
  return new PreflightService({ now: () => asOf }).inspect({ intent, asOf });
}
