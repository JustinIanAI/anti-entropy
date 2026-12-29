import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { resolveGitCommonDir } from "./git/common-dir.js";

const CACHE_FILE = "verify-cache.json";
const CACHE_VERSION = 1;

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
  const directory = join(path, "..");
  try {
    if (lstatSync(directory).isSymbolicLink()) return { issues: ["cache_directory_symlink"] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { issues: [`cache_directory_read_error:${String((error as Error).message)}`] };
    }
  }
  try {
    if (lstatSync(path).isSymbolicLink()) return { path, issues: ["cache_file_symlink"] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { path, issues: [`cache_file_lstat_error:${String((error as Error).message)}`] };
    }
  }
  return { path, issues: [] };
}

function readEntries(path: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const envelope = parsed as { schema_version?: unknown; entries?: unknown };
    if (envelope.schema_version !== CACHE_VERSION) return null;
    if (!envelope.entries || typeof envelope.entries !== "object" || Array.isArray(envelope.entries)) return null;
    return envelope.entries as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readVerificationCache(cwd: string, key: string): VerificationCacheRead {
  const safe = safeCacheFile(cwd);
  if (safe.issues.length > 0 || !safe.path) return { hit: false, issues: safe.issues };
  if (!existsSync(safe.path)) return { hit: false, issues: [] };

  let entries: Record<string, unknown> | null;
  try {
    entries = readEntries(safe.path);
  } catch (error) {
    return { hit: false, issues: [`cache_read_error:${String((error as Error).message)}`] };
  }
  if (!entries) return { hit: false, issues: [] };
  if (!Object.hasOwn(entries, key)) return { hit: false, issues: [] };
  return { hit: true, value: entries[key], issues: [] };
}

export function writeVerificationCache(
  cwd: string,
  key: string,
  value: unknown,
): VerificationCacheWrite {
  const safe = safeCacheFile(cwd);
  if (safe.issues.length > 0 || !safe.path) return { issues: safe.issues };
  const path = safe.path;
  const directory = join(path, "..");

  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) return { issues: ["cache_directory_symlink"] };
    try {
      if (lstatSync(path).isSymbolicLink()) return { issues: ["cache_file_symlink"] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    const entries = existsSync(path) ? readEntries(path) ?? {} : {};
    entries[key] = value;
    const temporary = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      const serialized = JSON.stringify({ schema_version: CACHE_VERSION, entries });
      writeSync(fd, serialized, null, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
    return { issues: [] };
  } catch (error) {
    return { issues: [`cache_write_error:${String((error as Error).message)}`] };
  }
}
