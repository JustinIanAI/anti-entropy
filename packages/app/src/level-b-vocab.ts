import { analyzeLevelBSourceTree } from "./level-b-source.js";
import type {
  AnalyzeLevelBInput, LevelBFile, LevelBVocabDrift, LevelBVocabUnresolved, TwinGroupConfig,
} from "./level-b-types.js";

export async function analyzeLevelBVocab(input: Omit<AnalyzeLevelBInput, "targets"> & {
  groups: TwinGroupConfig[];
}): Promise<{ drift: LevelBVocabDrift[]; unresolved: LevelBVocabUnresolved[]; files: LevelBFile[] }> {
  const analyzed = await analyzeLevelBSourceTree(input);
  const byPath = new Map(analyzed.files.map((file) => [file.path, file]));
  const drift: LevelBVocabDrift[] = [];
  const unresolved: LevelBVocabUnresolved[] = [];
  for (const group of input.groups) {
    if (group.producers.length === 0) {
      unresolved.push({ group_id: group.id, code: "missing_producer_config" });
      continue;
    }
    if (group.consumers.length === 0) {
      unresolved.push({ group_id: group.id, code: "missing_consumer_config" });
      continue;
    }
    const producers = group.producers.map((locator) => readSet(locator, byPath));
    const producerError = producers.find((result) => "code" in result);
    if (producerError && "code" in producerError) {
      unresolved.push({ group_id: group.id, ...producerError });
      continue;
    }
    const allowed = new Set(group.allowed_variants ?? []);
    const producerValues = union(producers.map((result) => "values" in result ? result.values : []), allowed);
    for (const locator of group.consumers) {
      const consumer = readSet(locator, byPath);
      if ("code" in consumer) {
        unresolved.push({ group_id: group.id, ...consumer });
        continue;
      }
      const consumerValues = new Set(consumer.values.filter((value) => !allowed.has(value)));
      const producerOnly = [...producerValues].filter((value) => !consumerValues.has(value)).sort();
      const consumerOnly = [...consumerValues].filter((value) => !producerValues.has(value)).sort();
      if (producerOnly.length === 0 && consumerOnly.length === 0) continue;
      drift.push({
        group_id: group.id, path: consumer.path, line: consumer.line, blob_oid: consumer.oid,
        symbol: consumer.symbol, producer_only: producerOnly, consumer_only: consumerOnly,
        dead_literals: consumerOnly,
      });
    }
  }
  return { drift, unresolved, files: analyzed.files };
}

type SetResult = { path: string; symbol: string; line: number; oid?: string; values: string[] } | {
  path?: string;
  symbol?: string;
  code: string;
};

function readSet(locator: string, byPath: Map<string, LevelBFile>): SetResult {
  const separator = locator.lastIndexOf("#");
  const path = separator >= 0 ? locator.slice(0, separator) : locator;
  const symbol = separator >= 0 ? locator.slice(separator + 1) : "";
  const file = byPath.get(path);
  if (!file) return { path, symbol, code: "vocabulary_file_unavailable" };
  const value = symbol ? file.value_sets?.[symbol] : undefined;
  if (!value) return { path, symbol, code: "vocabulary_not_found" };
  if (value.code) return { path, symbol, code: value.code };
  if (!value.values) return { path, symbol, code: "dynamic_vocabulary" };
  return { path, symbol, line: value.line, oid: file.oid, values: value.values };
}

function union(groups: string[][], allowed: Set<string>): Set<string> {
  return new Set(groups.flat().filter((value) => !allowed.has(value)));
}
