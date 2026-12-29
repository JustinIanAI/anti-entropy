import type { CollectedChange, SourceCollection, SourceError } from "../queue/source-change.js";

import { readVerificationCache, writeVerificationCache } from "../verification-cache.js";

interface GitHubPull {
  number: number;
  head?: { sha?: string; ref?: string };
  base?: { sha?: string; ref?: string };
}

export interface GitHubCacheEntry {
  repository: string;
  request: string;
  as_of: string;
  etag?: string;
  page_count?: number;
  changes: CollectedChange[];
}

export interface GitHubEtagCache {
  get(key: string): GitHubCacheEntry | undefined | Promise<GitHubCacheEntry | undefined>;
  set(key: string, entry: GitHubCacheEntry): void | Promise<void>;
}

export interface GitHubQueueOptions {
  repository: string;
  asOf?: string;
  clock?: () => Date;
  token?: string;
  fetchImpl?: typeof fetch;
  cache?: GitHubEtagCache;
  apiBaseUrl?: string;
}

export interface GitHubQueueResult extends SourceCollection {
  not_modified?: boolean;
}

export function createMemoryGitHubCache(): GitHubEtagCache & { entries: Map<string, GitHubCacheEntry> } {
  const entries = new Map<string, GitHubCacheEntry>();
  return { entries, get: (key) => entries.get(key), set: (key, value) => { entries.set(key, value); } };
}

export function createGitGitHubEtagCache(cwd: string): GitHubEtagCache {
  const cacheKey = (key: string) => `github-open-prs-v1:${key}`;
  return {
    get(key) {
      try {
        const result = readVerificationCache(cwd, cacheKey(key));
        return result.hit ? result.value as GitHubCacheEntry : undefined;
      } catch {
        return undefined;
      }
    },
    set(key, entry) {
      try {
        writeVerificationCache(cwd, cacheKey(key), entry);
      } catch {
        // ETag persistence is an optimization; queue collection remains valid without it.
      }
    },
  };
}

function cleanMessage(error: unknown, token?: string): string {
  const text = error instanceof Error ? error.message : String(error);
  return token ? text.split(token).join("[REDACTED]") : text;
}

function failure(code: string, error: unknown, token?: string, status?: number, page?: number): SourceError {
  return { code, message: cleanMessage(error, token), ...(status ? { status } : {}), ...(page ? { page } : {}) };
}

function nextLink(response: Response, origin: string): string | null {
  const link = response.headers.get("link");
  if (!link) return null;
  for (const part of link.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="?next"?/);
    if (match?.[1]) {
      const url = new URL(match[1]);
      if (url.origin === origin) return url.toString();
    }
  }
  return null;
}

function normalizePull(pull: GitHubPull, repository: string, asOf: string): CollectedChange | null {
  const head = pull.head?.sha;
  const base = pull.base?.sha ?? null;
  if (!Number.isInteger(pull.number) || !head) return null;
  return {
    id: `gh:pr:${pull.number}`,
    source_kind: "remote_pr",
    head_oid: head,
    target_content_oid: head,
    content_oid: null,
    base_oid: base,
    refs: pull.head?.ref ? [`refs/heads/${pull.head.ref.replace(/^refs\/heads\//, "")}`] : [],
    as_of: asOf,
    coverage: "full",
    repository,
    pr_number: pull.number,
  };
}

export async function fetchOpenPullRequests(options: GitHubQueueOptions): Promise<GitHubQueueResult> {
  const { repository, cache } = options;
  const asOf = options.asOf ?? (options.clock?.() ?? new Date()).toISOString();
  const token = options.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const fetchImpl = options.fetchImpl ?? fetch;
  const api = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  const origin = new URL(api).origin;
  const first = `${api}/repos/${repository}/pulls?state=open&per_page=100&page=1`;
  const cacheKey = JSON.stringify(["open-prs-v2", repository, first]);
  const cachedEntry = await cache?.get(cacheKey);
  const cached = cachedEntry?.repository === repository
    && cachedEntry.request === first
    && Array.isArray(cachedEntry.changes) ? cachedEntry : undefined;
  const canRevalidateFirstPage = cached?.page_count === 1 && Boolean(cached.etag);
  const changes: CollectedChange[] = [];
  const errors: SourceError[] = [];
  const missing = new Set<string>();
  let url: string | null = first;
  let page = 1;
  let etag: string | undefined;

  while (url) {
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "user-agent": "seg-m0-readonly",
      "x-github-api-version": "2022-11-28",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    if (page === 1 && canRevalidateFirstPage && cached?.etag) headers["if-none-match"] = cached.etag;
    try {
      const response = await fetchImpl(url, { headers, method: "GET" });
      if (response.status === 304 && page === 1 && canRevalidateFirstPage && cached) {
        const changes = cached.changes.map((change) => ({ ...change, as_of: asOf }));
        if (cache) await cache.set(cacheKey, { ...cached, as_of: asOf, changes });
        return { as_of: asOf, coverage: "full", changes, errors: [], missing: [], not_modified: true };
      }
      if (!response.ok) {
        const rateLimited = response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0";
        errors.push(failure(rateLimited ? "rate_limited" : "github_http_error",
          `GitHub returned HTTP ${response.status}`, token, response.status, page));
        missing.add(page === 1 ? "open_pr_queue" : `open_pr_page_${page}`);
        break;
      }
      if (page === 1) etag = response.headers.get("etag") ?? undefined;
      const body = await response.json() as unknown;
      if (!Array.isArray(body)) {
        errors.push(failure("invalid_response", "GitHub pulls response is not an array", token, undefined, page));
        missing.add(page === 1 ? "open_pr_queue" : `open_pr_page_${page}`);
        break;
      }
      let invalidItem = false;
      for (const item of body) {
        const change = normalizePull(item as GitHubPull, repository, asOf);
        if (change) changes.push(change);
        else invalidItem = true;
      }
      if (invalidItem) {
        errors.push(failure("invalid_response", "GitHub pull item is missing number or head SHA", token, undefined, page));
        missing.add(page === 1 ? "open_pr_queue" : `open_pr_page_${page}`);
        break;
      }
      url = nextLink(response, origin);
      page += 1;
    } catch (error) {
      errors.push(failure("network_error", error, token, undefined, page));
      missing.add(page === 1 ? "open_pr_queue" : `open_pr_page_${page}`);
      break;
    }
  }

  const firstPageFailed = missing.has("open_pr_queue");
  if (firstPageFailed && changes.length === 0 && cached && errors.length > 0) {
    return { as_of: asOf, coverage: "stale", changes: cached.changes, errors, missing: [] };
  }
  const complete = errors.length === 0;
  if (complete && cache) {
    await cache.set(cacheKey, {
      repository, request: first, as_of: asOf, page_count: page - 1,
      ...(etag ? { etag } : {}), changes,
    });
  }
  return {
    as_of: asOf,
    coverage: complete ? "full" : changes.length > 0 ? "partial" : "unavailable",
    changes,
    errors,
    missing: [...missing],
  };
}
