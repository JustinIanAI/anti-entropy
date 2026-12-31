import type { AstFunction, AstNode } from "@seg/core";

const IDENTIFIER = /(?:^|_)identifier$|identifier/i;
const LITERAL_TYPES = new Set([
  "number", "integer", "float", "string_fragment", "string_content", "escape_sequence",
  "concatenated_string", "regex_pattern", "true", "false", "null", "none", "undefined",
]);

function textOf(source: string, node: AstNode): string {
  return source.slice(node.startIndex, node.endIndex);
}

function normalizeNode(node: AstNode, source: string, tokens: string[]): void {
  tokens.push(`n:${node.type}`);
  if (IDENTIFIER.test(node.type)) {
    tokens.push("v:identifier");
    return;
  }
  if (LITERAL_TYPES.has(node.type)) {
    tokens.push("v:literal");
    return;
  }
  if (node.children.length === 0) {
    const text = textOf(source, node).trim();
    if (!text) return;
    tokens.push(/^[A-Za-z_$][\w$]*$/.test(text) ? `k:${text}` : `op:${text}`);
    return;
  }
  for (const child of node.children) normalizeNode(child, source, tokens);
}

export function normalizeFunctionSkeleton(fn: AstFunction, source: string): string[] {
  const tokens: string[] = [];
  normalizeNode(fn.node, source, tokens);
  return tokens;
}

export function createNgrams(tokens: readonly string[], size = 3): Set<string> {
  const grams = new Set<string>();
  if (tokens.length < size) return grams;
  for (let index = 0; index <= tokens.length - size; index += 1) {
    grams.add(tokens.slice(index, index + size).join("\u0000"));
  }
  return grams;
}

function hash32(value: string, seed: number): number {
  let hash = (0x811c9dc5 ^ seed) >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function minHashSignature(grams: Iterable<string>, permutations = 64): number[] {
  const signature = Array.from({ length: permutations }, () => 0xffffffff);
  for (const gram of grams) {
    for (let seed = 0; seed < permutations; seed += 1) {
      const hash = hash32(gram, seed + 1);
      if (hash < signature[seed]!) signature[seed] = hash;
    }
  }
  return signature;
}

export function lshBandKeys(
  signature: readonly number[],
  bands = 16,
  rows = 4,
): string[] {
  const keys: string[] = [];
  for (let band = 0; band < bands; band += 1) {
    const start = band * rows;
    const segment = signature.slice(start, start + rows).join(",");
    keys.push(`${band}:${hash32(segment, band + 1)}`);
  }
  return keys;
}

export function lshCandidatePairs(
  items: readonly { id: string; signature: readonly number[] }[],
  bands = 16,
  rows = 4,
): Array<[string, string]> {
  const buckets = new Map<string, string[]>();
  for (const item of items) {
    for (const key of lshBandKeys(item.signature, bands, rows)) {
      let ids = buckets.get(key);
      if (!ids) {
        ids = [];
        buckets.set(key, ids);
      }
      ids.push(item.id);
    }
  }

  const pairs = new Set<string>();
  for (const ids of buckets.values()) {
    const unique = [...new Set(ids)].sort();
    for (let left = 0; left < unique.length; left += 1) {
      for (let right = left + 1; right < unique.length; right += 1) {
        pairs.add(`${unique[left]}\u0000${unique[right]}`);
      }
    }
  }
  return [...pairs].sort().map((pair) => pair.split("\u0000") as [string, string]);
}

export function jaccardSimilarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 1;
  let intersection = 0;
  for (const value of left) if (right.has(value)) intersection += 1;
  return intersection / (left.size + right.size - intersection);
}

export function hashGramsSorted(grams: ReadonlySet<string>): Uint32Array {
  const hashes = new Uint32Array(grams.size);
  let i = 0;
  for (const gram of grams) {
    hashes[i] = hash32(gram, 0);
    i += 1;
  }
  hashes.sort();
  let unique = 0;
  for (let j = 0; j < hashes.length; j += 1) {
    if (j === 0 || hashes[j] !== hashes[j - 1]) {
      hashes[unique] = hashes[j]!;
      unique += 1;
    }
  }
  return unique === hashes.length ? hashes : hashes.slice(0, unique);
}

export function sortedUint32Jaccard(left: Uint32Array, right: Uint32Array): number {
  if (left.length === 0 && right.length === 0) return 1;
  let i = 0;
  let j = 0;
  let intersection = 0;
  while (i < left.length && j < right.length) {
    const a = left[i]!;
    const b = right[j]!;
    if (a === b) {
      intersection += 1;
      i += 1;
      j += 1;
    } else if (a < b) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return intersection / (left.length + right.length - intersection);
}
