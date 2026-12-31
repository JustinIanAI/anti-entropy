import type { GitTreeEntry, IndexedFunctionCandidate, IndexedFunctionRecord } from "@seg/infra";
import {
  createNgrams,
  hashGramsSorted,
  jaccardSimilarity,
  lshBandKeys,
  minHashSignature,
  normalizeFunctionSkeleton,
  sortedUint32Jaccard,
} from "./ast-similarity.js";
import type { AstSourceFile } from "./ast-types.js";

export interface CandidateMatch {
  path: string;
  entry: GitTreeEntry;
  startLine: number;
  endLine: number;
  similarity: number;
}

export interface QueryFunction {
  path: string;
  entry: GitTreeEntry;
  startLine: number;
  endLine: number;
  grams: Set<string>;
  gramHashes: Uint32Array;
  matches: Map<string, CandidateMatch>;
}

export interface CloneQueryOptions {
  minJaccard: number;
  minOtherFiles: number;
  minGrams: number;
  bands: number;
  rows: number;
}

export interface CloneQueryIndex {
  queries: QueryFunction[];
  buckets: Map<string, QueryFunction[]>;
}

export function createCloneQueryIndex(): CloneQueryIndex {
  return { queries: [], buckets: new Map() };
}

export function registerChangedFunctions(
  index: CloneQueryIndex,
  file: AstSourceFile,
  beforeRaw: ReadonlySet<string> | undefined,
  options: CloneQueryOptions,
): number {
  let eligible = 0;
  for (const fn of file.parsed.functions) {
    if (beforeRaw) {
      const raw = `${fn.name ?? ""}\0${file.source.slice(fn.node.startIndex, fn.node.endIndex)}`;
      if (beforeRaw.has(raw)) continue;
    }
    eligible += 1;
    const grams = createNgrams(normalizeFunctionSkeleton(fn, file.source));
    if (grams.size < options.minGrams) continue;
    const query: QueryFunction = {
      path: file.path,
      entry: file.entry,
      startLine: fn.node.startLine,
      endLine: fn.node.endLine,
      grams,
      gramHashes: hashGramsSorted(grams),
      matches: new Map(),
    };
    index.queries.push(query);
    for (const key of lshBandKeys(minHashSignature(grams), options.bands, options.rows)) {
      let bucket = index.buckets.get(key);
      if (!bucket) {
        bucket = [];
        index.buckets.set(key, bucket);
      }
      bucket.push(query);
    }
  }
  return eligible;
}

export function matchFileAgainstQueries(
  file: AstSourceFile,
  index: CloneQueryIndex,
  options: CloneQueryOptions,
  collectRecords = false,
): IndexedFunctionRecord[] {
  const records: IndexedFunctionRecord[] = [];
  for (const fn of file.parsed.functions) {
    const grams = createNgrams(normalizeFunctionSkeleton(fn, file.source));
    if (grams.size < options.minGrams) continue;
    const signature = minHashSignature(grams);
    const bandKeys = lshBandKeys(signature, options.bands, options.rows);
    if (collectRecords) {
      const hashes = hashGramsSorted(grams);
      records.push({
        startIndex: fn.node.startIndex,
        startLine: fn.node.startLine,
        endLine: fn.node.endLine,
        gramHashes: new Uint8Array(hashes.buffer, hashes.byteOffset, hashes.byteLength),
        bandKeys,
      });
    }
    const seen = new Set<QueryFunction>();
    const candidateId = `${file.path}:${fn.node.startIndex}`;
    for (const key of bandKeys) {
      const bucket = index.buckets.get(key);
      if (!bucket) continue;
      for (const query of bucket) {
        if (seen.has(query) || query.path === file.path || query.matches.has(candidateId)) continue;
        seen.add(query);
        const similarity = jaccardSimilarity(query.grams, grams);
        if (similarity < options.minJaccard) continue;
        query.matches.set(candidateId, {
          path: file.path,
          entry: file.entry,
          startLine: fn.node.startLine,
          endLine: fn.node.endLine,
          similarity,
        });
      }
    }
  }
  return records;
}

function bytesToUint32Array(bytes: Uint8Array): Uint32Array {
  if (bytes.byteOffset % 4 === 0 && bytes.byteLength % 4 === 0) {
    return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Uint32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

export function matchIndexedCandidates(
  candidates: readonly IndexedFunctionCandidate[],
  entriesByOid: ReadonlyMap<string, readonly [string, GitTreeEntry][]>,
  index: CloneQueryIndex,
  options: CloneQueryOptions,
): void {
  for (const candidate of candidates) {
    const targets = entriesByOid.get(candidate.blobOid);
    if (!targets || targets.length === 0) continue;
    const candidateHashes = bytesToUint32Array(candidate.gramHashes);
    const seenQueries = new Set<QueryFunction>();
    for (const key of candidate.matchedBandKeys) {
      const bucket = index.buckets.get(key);
      if (!bucket) continue;
      for (const query of bucket) {
        if (seenQueries.has(query)) continue;
        seenQueries.add(query);
        const similarity = sortedUint32Jaccard(query.gramHashes, candidateHashes);
        if (similarity < options.minJaccard) continue;
        for (const [path, entry] of targets) {
          if (query.path === path) continue;
          const candidateId = `${path}:${candidate.startIndex}`;
          if (query.matches.has(candidateId)) continue;
          query.matches.set(candidateId, {
            path,
            entry,
            startLine: candidate.startLine,
            endLine: candidate.endLine,
            similarity,
          });
        }
      }
    }
  }
}
