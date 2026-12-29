import { stableStringify } from "@seg/core/serialization";
import type {
  PreflightCapability, SignpostKind, EvidenceConfidence, UpstreamCapability,
} from "./preflight-contracts.js";
import {
  compareAsOf, gatewayRelevant, matchCapability, type PreflightQuery, type GatewayRule,
} from "./preflight-matching.js";
import type { PreflightArchitecture } from "./preflight-contracts.js";

export interface SignpostInput {
  kind: SignpostKind;
  subject: string;
  severity?: "info" | "warning";
  confidence?: EvidenceConfidence;
  refs: string[];
  action: string;
  sourceAsOf?: string;
}

export type AddSignpost = (input: SignpostInput) => void;

export function canonicalSignposts(
  capabilities: PreflightCapability[],
  query: PreflightQuery,
  defaultSourceAsOf: string,
  add: AddSignpost,
  gaps: Set<string>,
): void {
  const groups = new Map<string, Array<{ capability: PreflightCapability; paths: string[] }>>();
  for (const capability of [...capabilities].sort((left, right) => left.id.localeCompare(right.id))) {
    const match = matchCapability(capability, query);
    const flight = capability.in_flight;
    const flightMatch = flight ? matchCapability({
      ...capability,
      canonical_paths: flight.paths,
      owned_paths: [],
      exported_symbols: flight.symbols,
      topics: flight.topics,
    }, query) : null;
    if (!match && !flightMatch) continue;
    if (match) {
      const group = groups.get(capability.id) ?? [];
      group.push({ capability, paths: match.matchedPaths });
      groups.set(capability.id, group);
      if (!capability.canonical_owner && !capability.owner) gaps.add(`canonical_owner_missing:${capability.id}`);
    }
    if (flight) {
      const id = flight.change_id ?? flight.id ?? `${capability.id}:in_flight`;
      const blocked = flight.health === "blocked" || flight.status === "blocked";
      const ready = flight.health === "ready" || flight.status === "ready";
      add({
        kind: blocked ? "wait" : ready ? "reuse" : "wait",
        subject: id,
        severity: blocked ? "warning" : "info",
        confidence: blocked || ready ? "high" : "low",
        refs: [`capability:${capability.id}`, `in_flight:${id}`, ...(flight.refs ?? [])],
        action: blocked ? "Align with the blocked foundation before duplicating it."
          : ready ? "Reuse the ready in-flight foundation."
            : "Foundation state is unknown; align and verify instead of assuming absence.",
        sourceAsOf: flight.as_of ?? capability.as_of ?? defaultSourceAsOf,
      });
    }
  }

  for (const entries of groups.values()) {
    entries.sort((left, right) => stableStringify(left).localeCompare(stableStringify(right)));
  }

  const ownersByPath = new Map<string, Map<string, Set<string>>>();
  for (const [id, entries] of groups) {
    for (const path of new Set(entries.flatMap((entry) => entry.paths))) {
      const owners = ownersByPath.get(path) ?? new Map<string, Set<string>>();
      const owner = entries[0]?.capability.canonical_owner ?? entries[0]?.capability.owner ?? "unknown";
      const ids = owners.get(owner) ?? new Set<string>();
      ids.add(id);
      owners.set(owner, ids);
      ownersByPath.set(path, owners);
    }
  }

  for (const [id, entries] of [...groups].sort(([left], [right]) => left.localeCompare(right))) {
    const owners = new Set(entries.map(({ capability }) =>
      capability.canonical_owner ?? capability.owner ?? "unknown"));
    const first = entries[0]!.capability;
    const sourceAsOf = first.as_of ?? defaultSourceAsOf;
    if (owners.size > 1) {
      add({
        kind: "overlap", subject: `canonical:${id}`, severity: "warning", confidence: "high",
        refs: [`capability:${id}`, ...[...owners].sort().map((owner) => `canonical_owner:${owner}`)],
        action: "Reconcile the canonical owner before adding another parallel implementation.",
        sourceAsOf,
      });
      continue;
    }
    const pathConflict = entries.some(({ paths }) => paths.some((path) => {
      const ownerMap = ownersByPath.get(path);
      return [...(ownerMap?.values() ?? [])].some((ids) => ids.size > 0 && ![...ids].every((ownerId) => ownerId === id))
        && (ownerMap?.size ?? 0) > 1;
    }));
    if (pathConflict) continue;
    if (first.status !== "active" || first.kind === "polyfill" || first.downstream_polyfill) continue;
    const owner = [...owners][0];
    add({
      kind: "reuse", subject: id,
      refs: [`capability:${id}`, `canonical_owner:${owner}`,
        ...(first.canonical_paths ?? []).map((path) => `path:${path}`)],
      action: `Reuse the canonical owner ${owner} and its declared entrypoints.`,
      sourceAsOf,
    });
  }

  for (const [path, ownerMap] of [...ownersByPath].sort(([left], [right]) => left.localeCompare(right))) {
    const distinctIds = new Set([...ownerMap.values()].flatMap((ids) => [...ids]));
    if (ownerMap.size <= 1 || distinctIds.size <= 1) continue;
    add({
      kind: "overlap", subject: `canonical-path:${path}`, severity: "warning", confidence: "high",
      refs: [`path:${path}`, ...[...ownerMap.keys()].sort().map((owner) => `canonical_owner:${owner}`)],
      action: "Multiple canonical owners cover the same path; establish one authority.",
      sourceAsOf: defaultSourceAsOf,
    });
  }
}

export function gatewaySignposts(
  architecture: PreflightArchitecture | undefined,
  query: PreflightQuery,
  defaultSourceAsOf: string,
  add: AddSignpost,
): void {
  const invariants = architecture?.formal_invariants as { non_bypass_gateways?: GatewayRule[] } | undefined;
  const rules = Array.isArray(invariants?.non_bypass_gateways) ? invariants.non_bypass_gateways : [];
  for (const rule of [...rules].sort((left, right) => left.id.localeCompare(right.id))) {
    if (!gatewayRelevant(rule, architecture?.layers ?? [], query)) continue;
    add({
      kind: "reuse", subject: rule.id, confidence: query.paths.length ? "high" : "medium",
      refs: [`invariant:${rule.id}`, ...rule.must_pass_through.map((path) => `gateway:${path}`)],
      action: `Route the protected sink through the mandatory gateway: ${rule.must_pass_through.join(", ")}.`,
      sourceAsOf: defaultSourceAsOf,
    });
  }
}

export function polyfillSignposts(
  capabilities: PreflightCapability[],
  query: PreflightQuery,
  upstream: UpstreamCapability[],
  asOf: string,
  defaultSourceAsOf: string,
  add: AddSignpost,
  gaps: Set<string>,
): void {
  for (const capability of [...capabilities].sort((left, right) => left.id.localeCompare(right.id))) {
    if (capability.kind !== "polyfill" && !capability.downstream_polyfill) continue;
    if (!matchCapability(capability, query)) continue;
    const target = capability.target_upstream;
    const visibleUpstream = upstream.filter((entry) => !entry.as_of || Date.parse(entry.as_of) <= Date.parse(asOf));
    const upstreamMatch = target ? visibleUpstream.filter((entry) => entry.capability_id === target.capability_id
      && (!target.namespace || !entry.namespace || entry.namespace === target.namespace))
      .sort((left, right) => compareAsOf(left.as_of ?? "", right.as_of ?? "")
        || stableStringify(left).localeCompare(stableStringify(right))).at(-1) : undefined;
    const declared = capability.retire_when?.upstream_declared_and_ready === true;
    const parity = capability.retire_when?.parity_suite_passed === true;
    const ready = Boolean(target && declared && parity && upstreamMatch?.status === "active");
    const sourceAsOf = capability.as_of ?? defaultSourceAsOf;
    const targetRef = target ? `target_upstream:${target.namespace ? `${target.namespace}/` : ""}${target.capability_id}` : "target_upstream:missing";
    const refs = [
      `capability:${capability.id}`, targetRef,
      `upstream_declared_and_ready:${declared}`, `parity_suite_passed:${parity}`,
    ];
    if (ready && upstreamMatch) {
      add({
        kind: "migrate", subject: `polyfill:${capability.id}`, confidence: "high", refs,
        action: "Upstream and parity retirement conditions are ready; migrate consumers and remove the downstream polyfill.",
        sourceAsOf,
      });
      continue;
    }
    if (!upstreamMatch) gaps.add(`upstream_not_ready:${target?.capability_id ?? capability.id}`);
    if (!parity) gaps.add(`polyfill_parity_not_passed:${capability.id}`);
    add({
      kind: "wait", subject: `polyfill:${capability.id}`,
      severity: parity ? "info" : "warning",
      confidence: target && upstreamMatch && parity ? "high" : "low",
      refs,
      action: "Keep the polyfill until the declared upstream is active and parity evidence passes; do not remove it yet.",
      sourceAsOf,
    });
  }
}
