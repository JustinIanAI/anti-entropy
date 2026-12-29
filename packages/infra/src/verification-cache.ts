import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveGitCommonDir } from "./git/common-dir.js";

const CACHE_FILE = "seg.db";
const SCHEMA_VERSION = 1;

export interface VerificationCacheRead {
  hit: boolean;
  value?: unknown;
  issues: string[];
}

export interface VerificationCacheWrite {
  issues: string[];
}

export function verificationCachePath(cwd: string, commonDir = resolveGitCommonDir(cwd)): string {
  return join(commonDir, "seg", CACHE_FILE);
}

function safeCacheFile(cwd: string): { path?: string; issues: string[] } {
  const path = verificationCachePath(cwd);
  const directory = dirname(path);
  try {
    if (lstatSync(directory).isSymbolicLink()) return { issues: ["cache_directory_symlink"] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { issues: [`cache_directory_read_error:${String((error as Error).message)}`] };
    }
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      if (lstatSync(`${path}${suffix}`).isSymbolicLink()) {
        return { path, issues: ["cache_file_symlink"] };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        return { path, issues: [`cache_file_lstat_error:${String((error as Error).message)}`] };
      }
    }
  }
  return { path, issues: [] };
}

function openDatabase(path: string, initialize: boolean): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    if (initialize) {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      db.exec(`CREATE TABLE IF NOT EXISTS verification_cache (
        cache_key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      ) STRICT;`);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
      chmodSync(path, 0o600);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function isCorruption(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /file is not a database|database disk image is malformed/i.test(message);
}

function removeCorruptDatabase(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

export function readVerificationCache(cwd: string, key: string): VerificationCacheRead {
  const safe = safeCacheFile(cwd);
  if (safe.issues.length > 0 || !safe.path) return { hit: false, issues: safe.issues };
  const path = safe.path;
  if (!existsSync(path)) return { hit: false, issues: [] };

  let db: DatabaseSync | undefined;
  try {
    db = openDatabase(path, false);
    const row = db.prepare("SELECT value_json FROM verification_cache WHERE cache_key = ?")
      .get(key) as { value_json: string } | undefined;
    if (!row) return { hit: false, issues: [] };
    return { hit: true, value: JSON.parse(row.value_json), issues: [] };
  } catch {
    return { hit: false, issues: [] };
  } finally {
    db?.close();
  }
}

export function writeVerificationCache(
  cwd: string,
  key: string,
  value: unknown,
): VerificationCacheWrite {
  const safe = safeCacheFile(cwd);
  if (safe.issues.length > 0 || !safe.path) return { issues: safe.issues };
  const path = safe.path;
  const directory = dirname(path);
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    return { issues: [`cache_write_error:${String((error as Error).message)}`] };
  }

  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) return { issues: ["cache_directory_symlink"] };
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        if (lstatSync(`${path}${suffix}`).isSymbolicLink()) return { issues: ["cache_file_symlink"] };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }

    const write = (): void => {
      const db = openDatabase(path, true);
      try {
        db.prepare(`INSERT INTO verification_cache (cache_key, value_json) VALUES (?, ?)
          ON CONFLICT(cache_key) DO UPDATE SET value_json = excluded.value_json`).run(key, serialized);
      } finally {
        db.close();
      }
    };

    try {
      write();
    } catch (error) {
      if (!isCorruption(error)) throw error;
      removeCorruptDatabase(path);
      write();
    }
    return { issues: [] };
  } catch (error) {
    return { issues: [`cache_write_error:${String((error as Error).message)}`] };
  }
}
