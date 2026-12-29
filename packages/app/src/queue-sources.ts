import type { CollectedChange, SourceCollection } from "@seg/infra";

export type { CollectedChange } from "@seg/infra";

function sameContent(left: CollectedChange, right: CollectedChange): boolean {
  const leftContent = left.content_oid ?? left.target_content_oid;
  const rightContent = right.content_oid ?? right.target_content_oid;
  return Boolean(leftContent && rightContent && leftContent === rightContent);
}

function duplicates(left: CollectedChange, right: CollectedChange): boolean {
  if (left.id === right.id) return true;
  if (left.source_kind === "remote_pr" && right.source_kind === "remote_pr") return false;
  if (sameContent(left, right)) return true;
  if (left.head_oid !== right.head_oid) return false;
  if (left.source_kind === "remote_pr" || right.source_kind === "remote_pr") {
    const local = left.source_kind === "local_worktree" ? left : right;
    return local.dirty === false;
  }
  return left.dirty === false && right.dirty === false;
}

function withRefs(change: CollectedChange, refs: Iterable<string>): CollectedChange {
  return { ...change, refs: [...new Set([...change.refs, ...refs])] };
}

export function combineSourceCollections(asOf: string, collections: readonly SourceCollection[]): SourceCollection {
  const changes = dedupeQueueChanges(collections.flatMap((collection) => collection.changes));
  const errors = collections.flatMap((collection) => collection.errors);
  const missing = [...new Set(collections.flatMap((collection) => collection.missing))].sort();
  const usable = collections.some((collection) => collection.coverage === "full"
    || collection.coverage === "partial" || collection.coverage === "stale");
  let coverage: SourceCollection["coverage"];
  if (collections.length === 0) coverage = "unavailable";
  else if (collections.some((collection) => collection.coverage === "unavailable")) {
    coverage = usable ? "partial" : "unavailable";
  } else if (collections.some((collection) => collection.coverage === "partial")) coverage = "partial";
  else if (collections.some((collection) => collection.coverage === "stale")) coverage = "stale";
  else coverage = "full";
  if (missing.length > 0 && coverage === "full") coverage = "partial";
  if (changes.length > 0 && coverage === "unavailable") coverage = "partial";
  return { as_of: asOf, coverage, changes, errors, missing };
}

export function dedupeQueueChanges(changes: readonly CollectedChange[]): CollectedChange[] {
  const groups: CollectedChange[] = [];
  for (const change of changes) {
    const index = groups.findIndex((existing) => duplicates(existing, change));
    if (index < 0) {
      groups.push({ ...change, refs: [...new Set(change.refs)] });
      continue;
    }
    const existing = groups[index]!;
    const refs = [...existing.refs, ...change.refs];
    if (change.source_kind === "remote_pr" && existing.source_kind === "local_worktree") {
      groups[index] = {
        ...existing,
        ...change,
        content_oid: existing.content_oid,
        dirty: existing.dirty,
        refs: [...new Set(refs)],
      };
    } else {
      groups[index] = withRefs(existing, refs);
    }
  }
  return groups;
}
