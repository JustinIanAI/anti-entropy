import type { GitTreeEntry } from "@seg/infra";
import {
  createNgrams,
  jaccardSimilarity,
  lshBandKeys,
  minHashSignature,
  normalizeFunctionSkeleton,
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
): void {
  for (const fn of file.parsed.functions) {
    const grams = createNgrams(normalizeFunctionSkeleton(fn, file.source));
    if (grams.size < options.minGrams) continue;
    const signature = minHashSignature(grams);
    const seen = new Set<QueryFunction>();
    const candidateId = `${file.path}:${fn.node.startIndex}`;
    for (const key of lshBandKeys(signature, options.bands, options.rows)) {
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
}
