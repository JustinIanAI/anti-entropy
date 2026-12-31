import { chmodSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { resolveGitCommonDir } from "../git/common-dir.js";

const require = createRequire(import.meta.url);
let sqlite: typeof import("node:sqlite") | undefined;

const INDEX_FILE = "ast-index.db";
const SCHEMA_VERSION = 4;
const SQL_CHUNK = 400;

export interface IndexedBlobMeta {
  blobOid: string;
  language: string;
  status: string;
  errorMessage?: string;
  functionCount: number;
}

export interface IndexedFunctionRecord {
  startIndex: number;
  startLine: number;
  endLine: number;
  gramHashes: Uint8Array;
  bandKeys: readonly string[];
}

export interface IndexedBlobWrite extends IndexedBlobMeta {
  functions: readonly IndexedFunctionRecord[];
}

export interface IndexedFunctionCandidate {
  blobOid: string;
  startIndex: number;
  startLine: number;
  endLine: number;
  gramHashes: Uint8Array;
  matchedBandKeys: string[];
}

export interface AstBlobIndex {
  lookupBlobs(language: string, blobOids: readonly string[]): Map<string, IndexedBlobMeta>;
  queryCandidateFunctions(
    language: string,
    bandKeys: readonly string[],
    allowedOids: ReadonlySet<string>,
  ): IndexedFunctionCandidate[];
  recordBatch(entries: readonly IndexedBlobWrite[]): void;
  close(): void;
}

export function astBlobIndexPath(cwd: string, commonDir = resolveGitCommonDir(cwd)): string {
  return join(commonDir, "seg", INDEX_FILE);
}

function isSafeIndexPath(path: string): boolean {
  const directory = dirname(path);
  try {
    if (lstatSync(directory).isSymbolicLink()) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      if (lstatSync(`${path}${suffix}`).isSymbolicLink()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

function isCorruption(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /file is not a database|database disk image is malformed/i.test(message);
}

function removeCorruptIndex(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

function initDatabase(path: string): DatabaseSync {
  sqlite ??= require("node:sqlite") as typeof import("node:sqlite");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new sqlite.DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    const versionRow = db.prepare("PRAGMA user_version;").get() as { user_version: number } | undefined;
    if (versionRow && versionRow.user_version !== 0 && versionRow.user_version !== SCHEMA_VERSION) {
      db.exec("DROP TABLE IF EXISTS ast_lsh_bands; DROP TABLE IF EXISTS ast_functions; DROP TABLE IF EXISTS ast_blobs;");
    }
    db.exec(`CREATE TABLE IF NOT EXISTS ast_blobs (
      blob_oid TEXT NOT NULL,
      language TEXT NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      function_count INTEGER NOT NULL,
      PRIMARY KEY (blob_oid, language)
    ) STRICT;`);
    db.exec(`CREATE TABLE IF NOT EXISTS ast_functions (
      blob_oid TEXT NOT NULL,
      language TEXT NOT NULL,
      start_index INTEGER NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      gram_hashes BLOB NOT NULL,
      PRIMARY KEY (blob_oid, language, start_index)
    ) STRICT;`);
    db.exec(`CREATE TABLE IF NOT EXISTS ast_lsh_bands (
      language TEXT NOT NULL,
      band_key TEXT NOT NULL,
      blob_oid TEXT NOT NULL,
      start_index INTEGER NOT NULL,
      PRIMARY KEY (language, band_key, blob_oid, start_index)
    ) STRICT, WITHOUT ROWID;`);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    chmodSync(path, 0o600);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openAstBlobIndex(cwd: string): AstBlobIndex | null {
  let path: string;
  try {
    path = astBlobIndexPath(cwd);
  } catch {
    return null;
  }
  if (!isSafeIndexPath(path)) return null;

  let db: DatabaseSync;
  try {
    db = initDatabase(path);
  } catch (error) {
    if (!isCorruption(error)) return null;
    try {
      removeCorruptIndex(path);
      db = initDatabase(path);
    } catch {
      return null;
    }
  }

  const insertBlob = db.prepare(
    `INSERT OR REPLACE INTO ast_blobs (blob_oid, language, status, error_message, function_count)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const insertFn = db.prepare(
    `INSERT OR REPLACE INTO ast_functions (blob_oid, language, start_index, start_line, end_line, gram_hashes)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insertBand = db.prepare(
    `INSERT OR IGNORE INTO ast_lsh_bands (language, band_key, blob_oid, start_index) VALUES (?, ?, ?, ?)`,
  );

  return {
    lookupBlobs(language: string, blobOids: readonly string[]): Map<string, IndexedBlobMeta> {
      const unique = [...new Set(blobOids)];
      const result = new Map<string, IndexedBlobMeta>();
      for (let i = 0; i < unique.length; i += SQL_CHUNK) {
        const chunk = unique.slice(i, i + SQL_CHUNK);
        const placeholders = chunk.map(() => "?").join(",");
        const rows = db.prepare(
          `SELECT blob_oid, language, status, error_message, function_count
           FROM ast_blobs WHERE language = ? AND blob_oid IN (${placeholders})`,
        ).all(language, ...chunk) as Array<{
          blob_oid: string;
          language: string;
          status: string;
          error_message: string | null;
          function_count: number;
        }>;
        for (const row of rows) {
          result.set(row.blob_oid, {
            blobOid: row.blob_oid,
            language: row.language,
            status: row.status,
            ...(row.error_message ? { errorMessage: row.error_message } : {}),
            functionCount: row.function_count,
          });
        }
      }
      return result;
    },

    queryCandidateFunctions(
      language: string,
      bandKeys: readonly string[],
      allowedOids: ReadonlySet<string>,
    ): IndexedFunctionCandidate[] {
      const unique = [...new Set(bandKeys)];
      const byKey = new Map<string, IndexedFunctionCandidate>();
      for (let i = 0; i < unique.length; i += SQL_CHUNK) {
        const chunk = unique.slice(i, i + SQL_CHUNK);
        const placeholders = chunk.map(() => "?").join(",");
        const rows = db.prepare(
          `SELECT b.band_key, f.blob_oid, f.start_index, f.start_line, f.end_line, f.gram_hashes
           FROM ast_lsh_bands b
           JOIN ast_functions f
             ON f.blob_oid = b.blob_oid AND f.language = b.language AND f.start_index = b.start_index
           WHERE b.language = ? AND b.band_key IN (${placeholders})`,
        ).all(language, ...chunk) as Array<{
          band_key: string;
          blob_oid: string;
          start_index: number;
          start_line: number;
          end_line: number;
          gram_hashes: Uint8Array;
        }>;
        for (const row of rows) {
          if (!allowedOids.has(row.blob_oid)) continue;
          const id = `${row.blob_oid}:${row.start_index}`;
          let existing = byKey.get(id);
          if (!existing) {
            existing = {
              blobOid: row.blob_oid,
              startIndex: row.start_index,
              startLine: row.start_line,
              endLine: row.end_line,
              gramHashes: row.gram_hashes,
              matchedBandKeys: [],
            };
            byKey.set(id, existing);
          }
          existing.matchedBandKeys.push(row.band_key);
        }
      }
      return [...byKey.values()];
    },

    recordBatch(entries: readonly IndexedBlobWrite[]): void {
      if (entries.length === 0) return;
      try {
        db.exec("BEGIN IMMEDIATE;");
        for (const entry of entries) {
          insertBlob.run(
            entry.blobOid,
            entry.language,
            entry.status,
            entry.errorMessage ?? null,
            entry.functionCount,
          );
          for (const fn of entry.functions) {
            insertFn.run(
              entry.blobOid,
              entry.language,
              fn.startIndex,
              fn.startLine,
              fn.endLine,
              fn.gramHashes,
            );
            for (const key of fn.bandKeys) {
              insertBand.run(entry.language, key, entry.blobOid, fn.startIndex);
            }
          }
        }
        db.exec("COMMIT;");
      } catch {
        try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
      }
    },

    close(): void {
      try { db.close(); } catch { /* ignore */ }
    },
  };
}
