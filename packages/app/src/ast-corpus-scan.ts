import type { AstOraclePort } from "@seg/core";
import {
  openAstBlobIndex,
  readBlobBuffersBatch,
  type GitTreeEntry,
  type IndexedBlobWrite,
} from "@seg/infra";
import {
  matchFileAgainstQueries,
  matchIndexedCandidates,
  type CloneQueryIndex,
  type CloneQueryOptions,
} from "./ast-clone-query.js";
import { loadAstGitFile } from "./ast-loader.js";

const BATCH_SIZE = 128;
const CACHEABLE_ERRORS = new Set(["syntax_error", "decode_error", "file_too_large", "unsupported_language"]);

export function astLanguageKey(path: string): "python" | "javascript" | "typescript" | null {
  if (/\.py$/i.test(path)) return "python";
  if (/\.tsx$/i.test(path)) return null;
  if (/\.[cm]?jsx?$/i.test(path)) return "javascript";
  if (/\.[cm]?ts$/i.test(path)) return "typescript";
  return null;
}

export function languageFamily(path: string): "python" | "ecmascript" | null {
  const lang = astLanguageKey(path);
  if (lang === "python") return "python";
  if (lang === "javascript" || lang === "typescript") return "ecmascript";
  return null;
}

export async function scanUnchangedCorpus(input: {
  cwd: string;
  targetOid: string;
  entries: readonly [string, GitTreeEntry][];
  queryIndex: CloneQueryIndex;
  options: CloneQueryOptions;
  oracle: AstOraclePort;
  useBlobIndex: boolean;
  notMeasured: string[];
  onParseError: (code: string, error: unknown, path: string, base: boolean) => void;
}): Promise<{ targetFiles: number; targetFunctions: number }> {
  const queryFamilies = new Set(
    input.queryIndex.queries
      .map((query) => languageFamily(query.path))
      .filter((family): family is "python" | "ecmascript" => family !== null),
  );
  const byLanguage = new Map<string, Array<[string, GitTreeEntry]>>();
  for (const [path, entry] of input.entries) {
    const lang = astLanguageKey(path);
    const family = languageFamily(path);
    if (!lang || !family || !queryFamilies.has(family)) continue;
    let list = byLanguage.get(lang);
    if (!list) {
      list = [];
      byLanguage.set(lang, list);
    }
    list.push([path, entry]);
  }

  const blobIndex = input.useBlobIndex ? openAstBlobIndex(input.cwd) : null;
  let targetFiles = 0;
  let targetFunctions = 0;

  try {
    const queryKeys = [...input.queryIndex.buckets.keys()];
    for (const [lang, langEntries] of byLanguage) {
      if (!blobIndex) {
        for (let i = 0; i < langEntries.length; i += BATCH_SIZE) {
          const chunk = langEntries.slice(i, i + BATCH_SIZE);
          const batch = readBlobBuffersBatch(input.cwd, chunk.map(([, e]) => e.oid));
          for (const [path, entry] of chunk) {
            const loaded = await loadAstGitFile({
              cwd: input.cwd,
              revision: input.targetOid,
              path,
              entry,
              blobBuffer: batch.get(entry.oid),
              oracle: input.oracle,
              notMeasured: input.notMeasured,
              onParseError: input.onParseError,
            });
            if (!loaded.file) continue;
            targetFiles += 1;
            targetFunctions += loaded.file.parsed.functions.length;
            matchFileAgainstQueries(loaded.file, input.queryIndex, input.options);
          }
        }
        continue;
      }

      let cached: ReturnType<typeof blobIndex.lookupBlobs>;
      try {
        cached = blobIndex.lookupBlobs(lang, langEntries.map(([, e]) => e.oid));
      } catch {
        cached = new Map();
      }
      const indexedByOid = new Map<string, Array<[string, GitTreeEntry]>>();
      const unindexedEntries: Array<[string, GitTreeEntry]> = [];

      for (const pair of langEntries) {
        const [path, entry] = pair;
        const meta = cached.get(entry.oid);
        if (!meta) {
          unindexedEntries.push(pair);
          continue;
        }
        if (meta.status === "ok") {
          targetFiles += 1;
          targetFunctions += meta.functionCount;
          let list = indexedByOid.get(entry.oid);
          if (!list) {
            list = [];
            indexedByOid.set(entry.oid, list);
          }
          list.push(pair);
        } else {
          input.notMeasured.push(`ast_not_measured:${path}:${meta.status}`);
          if (meta.status !== "file_too_large") {
            input.onParseError(meta.status, meta.errorMessage ?? meta.status, path, false);
          }
        }
      }

      if (indexedByOid.size > 0) {
        try {
          const candidates = blobIndex.queryCandidateFunctions(
            lang,
            queryKeys,
            new Set(indexedByOid.keys()),
          );
          matchIndexedCandidates(candidates, indexedByOid, input.queryIndex, input.options);
        } catch {
          for (const pairs of indexedByOid.values()) {
            for (const pair of pairs) {
              targetFiles -= 1;
              targetFunctions -= cached.get(pair[1].oid)?.functionCount ?? 0;
              unindexedEntries.push(pair);
            }
          }
        }
      }

      for (let i = 0; i < unindexedEntries.length; i += BATCH_SIZE) {
        const chunk = unindexedEntries.slice(i, i + BATCH_SIZE);
        const batch = readBlobBuffersBatch(input.cwd, chunk.map(([, e]) => e.oid));
        const writes: IndexedBlobWrite[] = [];
        for (const [path, entry] of chunk) {
          const loaded = await loadAstGitFile({
            cwd: input.cwd,
            revision: input.targetOid,
            path,
            entry,
            blobBuffer: batch.get(entry.oid),
            oracle: input.oracle,
            notMeasured: input.notMeasured,
            onParseError: input.onParseError,
          });
          if (loaded.file) {
            targetFiles += 1;
            targetFunctions += loaded.file.parsed.functions.length;
            const functions = matchFileAgainstQueries(loaded.file, input.queryIndex, input.options, true);
            writes.push({
              blobOid: entry.oid,
              language: lang,
              status: "ok",
              functionCount: loaded.file.parsed.functions.length,
              functions,
            });
          } else if (loaded.errorCode && CACHEABLE_ERRORS.has(loaded.errorCode)) {
            writes.push({
              blobOid: entry.oid,
              language: lang,
              status: loaded.errorCode,
              ...(loaded.errorMessage ? { errorMessage: loaded.errorMessage } : {}),
              functionCount: 0,
              functions: [],
            });
          }
        }
        blobIndex.recordBatch(writes);
      }
    }
  } finally {
    blobIndex?.close();
  }

  return { targetFiles, targetFunctions };
}
