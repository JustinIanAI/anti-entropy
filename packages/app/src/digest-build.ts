import { aggregateEvidence } from "./digest-aggregate.js";
import { selectEligibleEntries } from "./digest-eligibility.js";
import { renderDigestMarkdown } from "./digest-render.js";
import { compareExclusions, digestHash } from "./digest-stable.js";
import { resolveTimeRange } from "./digest-time.js";
import type { ConvergenceDigest, DigestBuildOptions } from "./digest-types.js";
import { InputError } from "./errors.js";

export function buildConvergenceDigest(input: unknown, options: DigestBuildOptions = {}): ConvergenceDigest {
  const object = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown>
    : undefined;
  const range = resolveTimeRange(object ?? {}, options);
  const configuredMin: unknown = options.minOccurrences !== undefined
    ? options.minOccurrences
    : object?.min_occurrences_across_prs;
  const minOccurrences = (configuredMin === undefined ? 2 : configuredMin) as number;
  if (!Number.isInteger(minOccurrences) || minOccurrences < 1) {
    throw new InputError("invalid_min_occurrences", "invalid_min_occurrences: min_occurrences_across_prs must be an integer >= 1");
  }

  if (!Array.isArray(input) && !Array.isArray(object?.entries)) {
    if (Array.isArray(object?.changes)) {
      return unavailable(object.changes.length === 0 ? "empty_queue" : "missing_report_evidence", range, minOccurrences);
    }
    if (object !== undefined) throw new InputError("invalid_digest_input", "entries must be an array");
    throw new InputError("invalid_digest_input", "digest input must be an entries array or an object containing entries");
  }
  const rawEntries = Array.isArray(input) ? input : object!.entries as unknown[];
  if (rawEntries.length === 0) return unavailable("no_data", range, minOccurrences);

  const { selected, exclusions } = selectEligibleEntries(rawEntries, range);
  const { groups, evidence, exclusions: rootExclusions } = aggregateEvidence(selected, minOccurrences);
  exclusions.push(...rootExclusions);
  exclusions.sort(compareExclusions);
  const base = {
    schema_version: "seg_convergence_digest_v1" as const,
    as_of: range.asOf,
    ...(range.since !== undefined ? { since: range.since } : {}),
    ...(range.sinceMs !== undefined ? { since_cutoff: new Date(range.sinceMs).toISOString() } : {}),
    min_occurrences_across_prs: minOccurrences,
    groups,
    evidence,
    exclusions,
  };
  if (selected.length === 0) {
    const digest: ConvergenceDigest = {
      ...base,
      status: "unavailable",
      reason: "no_eligible_entries",
      markdown: "",
    };
    digest.markdown = renderDigestMarkdown(digest);
    return digest;
  }
  const digestId = digestHash(evidence.map((item) => [
    item.group_key, item.repository, item.pr_number, item.head_oid ?? "", item.target_content_oid,
  ]), 20);
  const digest: ConvergenceDigest = { ...base, status: "ok", digest_id: digestId, markdown: "" };
  digest.markdown = renderDigestMarkdown(digest);
  return digest;
}

function unavailable(
  reason: "no_data" | "empty_queue" | "missing_report_evidence",
  range: ReturnType<typeof resolveTimeRange>,
  minOccurrences: number,
): ConvergenceDigest {
  const digest: ConvergenceDigest = {
    schema_version: "seg_convergence_digest_v1",
    status: "unavailable",
    reason,
    as_of: range.asOf,
    ...(range.since !== undefined ? { since: range.since } : {}),
    ...(range.sinceMs !== undefined ? { since_cutoff: new Date(range.sinceMs).toISOString() } : {}),
    min_occurrences_across_prs: minOccurrences,
    groups: [],
    evidence: [],
    exclusions: [],
    markdown: "",
  };
  digest.markdown = renderDigestMarkdown(digest);
  return digest;
}
