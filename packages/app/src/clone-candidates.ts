import {
  createNgrams,
  jaccardSimilarity,
  lshCandidatePairs,
  minHashSignature,
} from "./ast-similarity.js";
import type { CloneFunctionEvidence, QueueEdge } from "./queue-contracts.js";

interface FunctionRecord {
  id: string;
  evidence: CloneFunctionEvidence;
  grams: Set<string>;
  signature: number[];
}

export interface CloneCandidateOptions {
  minJaccard?: number;
  minGrams?: number;
  bands?: number;
  rows?: number;
}

const MAX_REFS_PER_PAIR = 12;

function compareEvidence(left: CloneFunctionEvidence, right: CloneFunctionEvidence): number {
  return left.change_id.localeCompare(right.change_id)
    || left.path.localeCompare(right.path)
    || left.start_line - right.start_line
    || left.end_line - right.end_line;
}

function anchor(evidence: CloneFunctionEvidence): string {
  return `${evidence.path}:${evidence.start_line}-${evidence.end_line}`;
}

export function detectCloneCandidates(
  evidence: readonly CloneFunctionEvidence[],
  options: CloneCandidateOptions = {},
): QueueEdge[] {
  const minJaccard = options.minJaccard ?? 0.55;
  const minGrams = options.minGrams ?? 12;
  const bands = options.bands ?? 16;
  const rows = options.rows ?? 4;
  const indexed: FunctionRecord[] = [...evidence]
    .sort(compareEvidence)
    .map((item, index) => {
      const grams = createNgrams(item.tokens);
      return {
        id: `function-${index}`,
        evidence: item,
        grams,
        signature: minHashSignature(grams),
      };
    })
    .filter((record) => record.grams.size >= minGrams);
  const byId = new Map(indexed.map((record) => [record.id, record]));
  const pairs = new Map<string, { from: string; to: string; refs: Set<string> }>();

  for (const [leftId, rightId] of lshCandidatePairs(indexed, bands, rows)) {
    const leftRecord = byId.get(leftId)!;
    const rightRecord = byId.get(rightId)!;
    let left = leftRecord.evidence;
    let right = rightRecord.evidence;
    if (left.change_id === right.change_id) continue;
    if (left.change_id > right.change_id) [left, right] = [right, left];
    const similarity = jaccardSimilarity(leftRecord.grams, rightRecord.grams);
    if (similarity < minJaccard) continue;

    const key = `${left.change_id}\0${right.change_id}`;
    const pair = pairs.get(key) ?? { from: left.change_id, to: right.change_id, refs: new Set<string>() };
    pair.refs.add(`ast:${anchor(left)}~${anchor(right)}@${similarity.toFixed(4)}`);
    pairs.set(key, pair);
  }

  return [...pairs.values()]
    .map((pair) => ({
      from: pair.from,
      to: pair.to,
      kind: "clone_candidate" as const,
      refs: [...pair.refs].sort().slice(0, MAX_REFS_PER_PAIR),
    }))
    .sort((left, right) => left.from.localeCompare(right.from)
      || left.to.localeCompare(right.to)
      || left.kind.localeCompare(right.kind));
}
