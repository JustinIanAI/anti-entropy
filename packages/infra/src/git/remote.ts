import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isValidOid, resolveCommitOid, resolveMergeBase } from "./oid.js";
import { runGit } from "./process.js";

export function resolveRemotePrHead(cwd: string, prNumber: number, remote = "origin"): string {
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error("PR number must be a positive integer");
  }
  if (!remote || remote.startsWith("-")) throw new Error("invalid Git remote");
  const output = runGit(cwd, [
    "ls-remote",
    "--refs",
    remote,
    `refs/pull/${prNumber}/head`,
  ]);
  const line = output.split("\n").find((entry) => entry.trim().length > 0);
  const oid = line?.split(/\s+/)[0] ?? "";
  if (!isValidOid(oid)) throw new Error(`remote PR head not found: #${prNumber}`);
  return oid;
}

export interface PullRequestObjectBinding {
  prNumber: number;
  baseOid: string;
  headOid: string;
  baseRef?: string;
}

export interface PullRequestObjectStore {
  cwd: string;
  fetched: boolean;
  cleanup: () => void;
}

export class PullRequestObjectError extends Error {
  constructor(
    readonly code: "pr_fetch_failed" | "pr_object_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "PullRequestObjectError";
  }
}

function localObjectsReady(cwd: string, binding: PullRequestObjectBinding): boolean {
  try {
    resolveCommitOid(cwd, binding.baseOid);
    resolveCommitOid(cwd, binding.headOid);
    resolveMergeBase(cwd, binding.baseOid, binding.headOid);
    return true;
  } catch {
    return false;
  }
}

export function safeOriginUrl(origin: string): string {
  let value = origin.trim();
  for (const token of [process.env.GITHUB_TOKEN, process.env.GH_TOKEN]) {
    if (token && token.length >= 4) value = value.split(token).join("[REDACTED_TOKEN]");
  }
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return value;
  }
}

function baseFetchSource(binding: PullRequestObjectBinding): string {
  const ref = binding.baseRef?.replace(/^refs\/heads\//, "") ?? "";
  if (!ref || !/^[A-Za-z0-9._/-]+$/.test(ref) || ref.includes("..") || ref.startsWith("/")) {
    return binding.baseOid;
  }
  return `refs/heads/${ref}`;
}

export function ensurePullRequestObjects(
  cwd: string,
  binding: PullRequestObjectBinding,
  options: { remote?: string; onFetch?: () => void } = {},
): PullRequestObjectStore {
  if (!Number.isInteger(binding.prNumber) || binding.prNumber <= 0) {
    throw new PullRequestObjectError("pr_object_mismatch", "PR number must be a positive integer");
  }
  if (!isValidOid(binding.baseOid) || !isValidOid(binding.headOid)) {
    throw new PullRequestObjectError("pr_object_mismatch", "GitHub PR base/head bindings must be full commit OIDs");
  }
  if (localObjectsReady(cwd, binding)) {
    return { cwd, fetched: false, cleanup: () => undefined };
  }

  const remote = options.remote ?? "origin";
  if (!remote || remote.startsWith("-")) {
    throw new PullRequestObjectError("pr_fetch_failed", "invalid Git remote; use a plain remote name such as origin");
  }
  let origin: string;
  try {
    origin = runGit(cwd, ["remote", "get-url", remote]);
  } catch {
    throw new PullRequestObjectError(
      "pr_fetch_failed",
      `PR base/head objects are incomplete and the selected Git remote has no readable URL; fetch refs/pull/${binding.prNumber}/head and ${binding.baseOid} manually`,
    );
  }

  options.onFetch?.();
  const temporary = mkdtempSync(join(tmpdir(), "seg-pr-objects-"));
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    rmSync(temporary, { recursive: true, force: true });
  };
  const headRef = `refs/seg-pr/${binding.prNumber}/head`;
  const baseRef = `refs/seg-pr/${binding.prNumber}/base`;

  try {
    runGit(temporary, ["init", "--bare", "--quiet"]);
    runGit(temporary, ["remote", "add", "origin", safeOriginUrl(origin)]);
    runGit(temporary, [
      "fetch", "--no-tags", "--quiet", "origin",
      `+refs/pull/${binding.prNumber}/head:${headRef}`,
      `+${baseFetchSource(binding)}:${baseRef}`,
    ]);
  } catch {
    cleanup();
    throw new PullRequestObjectError(
      "pr_fetch_failed",
      `unable to fetch refs/pull/${binding.prNumber}/head and ${baseFetchSource(binding)} from the selected Git remote; check remote read access or make the API base/head objects available locally`,
    );
  }

  try {
    const fetchedHead = resolveCommitOid(temporary, headRef);
    if (fetchedHead !== binding.headOid) {
      throw new PullRequestObjectError(
        "pr_object_mismatch",
        `fetched PR head ${fetchedHead} does not match GitHub API head ${binding.headOid}; refusing to analyze a substituted commit`,
      );
    }
    const fetchedBase = resolveCommitOid(temporary, binding.baseOid);
    if (fetchedBase !== binding.baseOid) throw new Error("base binding mismatch");
  } catch (error) {
    cleanup();
    if (error instanceof PullRequestObjectError) throw error;
    throw new PullRequestObjectError(
      "pr_object_mismatch",
      `fetched objects do not contain the exact GitHub API base ${binding.baseOid} and head ${binding.headOid}; refusing to substitute another base or head`,
    );
  }

  return { cwd: temporary, fetched: true, cleanup };
}
