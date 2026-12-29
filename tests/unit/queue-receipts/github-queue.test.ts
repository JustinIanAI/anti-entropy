import { describe, expect, it, vi } from "vitest";
import {
  createMemoryGitHubCache,
  fetchOpenPullRequests,
  type GitHubEtagCache,
  type GitHubQueueResult,
} from "@seg/infra";

const asOf = "2026-12-29T04:00:00.000Z";

function pr(number: number, head: string, base = "b".repeat(40)) {
  return {
    number,
    title: `PR ${number}`,
    draft: false,
    head: { sha: head, ref: `feature/${number}`, repo: { full_name: "acme/widgets" } },
    base: { sha: base, ref: "main" },
  };
}

function jsonResponse(body: unknown, headers: Record<string, string> = {}, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function call(fetchMock: ReturnType<typeof vi.fn>, cache?: GitHubEtagCache, at = asOf) {
  return fetchOpenPullRequests({
    repository: "acme/widgets",
    asOf: at,
    token: "secret-token",
    fetchImpl: fetchMock as unknown as typeof fetch,
    ...(cache ? { cache } : {}),
  });
}

describe("read-only GitHub Open PR queue", () => {
  it("follows Link pagination and normalizes immutable source identities without leaking the token", async () => {
    const head1 = "1".repeat(40);
    const head2 = "2".repeat(40);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse([pr(1, head1)], {
        link: '<https://api.github.com/repos/acme/widgets/pulls?state=open&per_page=100&page=2>; rel="next"',
      }))
      .mockResolvedValueOnce(jsonResponse([pr(2, head2)]));

    const result = await call(fetchMock);

    expect(result.coverage).toBe("full");
    expect(result.as_of).toBe(asOf);
    expect(result.errors).toEqual([]);
    expect(result.changes.map((change) => change.id)).toEqual(["gh:pr:1", "gh:pr:2"]);
    expect(result.changes[0]).toMatchObject({
      source_kind: "remote_pr",
      head_oid: head1,
      target_content_oid: head1,
      base_oid: "b".repeat(40),
      as_of: asOf,
      coverage: "full",
      refs: ["refs/heads/feature/1"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstInit = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(new Headers(firstInit.headers).get("authorization")).toBe("Bearer secret-token");
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("uses an injected clock when explicit as_of is omitted", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse([]));
    const result = await fetchOpenPullRequests({
      repository: "acme/widgets",
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => new Date(asOf),
    });
    expect(result.as_of).toBe(asOf);
    expect(result.coverage).toBe("full");
  });

  it("revalidates the same repository request across observation times and refreshes as_of after 304", async () => {
    const head = "3".repeat(40);
    const cache = createMemoryGitHubCache();
    const firstFetch = vi.fn().mockResolvedValueOnce(jsonResponse([pr(3, head)], { etag: '"v1"' }));
    const first = await call(firstFetch, cache);
    expect(first.coverage).toBe("full");

    const secondFetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(jsonResponse([]));
    const second = await call(secondFetch, cache);
    expect(second.coverage).toBe("full");
    expect(second.changes).toEqual(first.changes.map((change) => ({ ...change, as_of: asOf })));
    expect(secondFetch).toHaveBeenCalledTimes(2);
    const secondHeaders = new Headers((secondFetch.mock.calls[0]![1] as RequestInit).headers);
    expect(secondHeaders.get("if-none-match")).toBe('"v1"');

    const changedAsOf = "2026-12-29T05:00:00.000Z";
    const thirdFetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(jsonResponse([]));
    const third = await call(thirdFetch, cache, changedAsOf);
    const thirdHeaders = new Headers((thirdFetch.mock.calls[0]![1] as RequestInit).headers);
    expect(thirdHeaders.get("if-none-match")).toBe('"v1"');
    expect(third.changes[0]?.as_of).toBe(changedAsOf);
  });

  it("probes a newly appearing next page after a cached last-page 304", async () => {
    const cache = createMemoryGitHubCache();
    const head = "4".repeat(40);
    await call(vi.fn().mockResolvedValueOnce(jsonResponse([pr(4, head)], { etag: '"v4"' })), cache);

    const secondFetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(jsonResponse([pr(5, "5".repeat(40))]));
    const changedAsOf = "2026-12-29T05:30:00.000Z";
    const second = await call(secondFetch, cache, changedAsOf);

    expect(second.coverage).toBe("full");
    expect(second.missing).toEqual([]);
    expect(secondFetch).toHaveBeenCalledTimes(2);
    expect(new Headers((secondFetch.mock.calls[0]![1] as RequestInit).headers).get("if-none-match")).toBe('"v4"');
    expect(secondFetch.mock.calls[1]?.[0]).toContain("page=2");
    expect(second.changes.map((change) => change.id)).toEqual(["gh:pr:4", "gh:pr:5"]);
    expect(second.changes.every((change) => change.as_of === changedAsOf)).toBe(true);
  });

  it("revalidates every known page and accepts changed later-page heads", async () => {
    const cache = createMemoryGitHubCache();
    const firstFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse([pr(1, "1".repeat(40))], {
        etag: '"page-1"',
        link: '<https://api.github.com/repos/acme/widgets/pulls?state=open&per_page=100&page=2>; rel="next"',
      }))
      .mockResolvedValueOnce(jsonResponse([pr(2, "2".repeat(40))], { etag: '"page-2"' }));
    const first = await call(firstFetch, cache);
    expect(first.coverage).toBe("full");
    expect(first.changes).toHaveLength(2);

    const changedAsOf = "2026-12-29T06:00:00.000Z";
    const secondFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse([pr(1, "1".repeat(40))], {
        etag: '"page-1"',
        link: '<https://api.github.com/repos/acme/widgets/pulls?state=open&per_page=100&page=2>; rel="next"',
      }))
      .mockResolvedValueOnce(jsonResponse([pr(2, "3".repeat(40))], { etag: '"page-2"' }));
    const second = await call(secondFetch, cache, changedAsOf);

    expect(second.coverage).toBe("full");
    expect(secondFetch).toHaveBeenCalledTimes(2);
    const firstHeaders = new Headers((secondFetch.mock.calls[0]![1] as RequestInit).headers);
    const secondHeaders = new Headers((secondFetch.mock.calls[1]![1] as RequestInit).headers);
    expect(firstHeaders.get("if-none-match")).toBe('"page-1"');
    expect(secondHeaders.get("if-none-match")).toBe('"page-2"');
    expect(second.changes).toHaveLength(2);
    expect(second.changes.find((change) => change.id === "gh:pr:2")?.head_oid).toBe("3".repeat(40));
    expect(second.changes.every((change) => change.as_of === changedAsOf)).toBe(true);
  });

  it("does not follow a cross-origin cached next_url with the GitHub token", async () => {
    const first = "https://api.github.com/repos/acme/widgets/pulls?state=open&per_page=100&page=1";
    const cache: GitHubEtagCache = {
      get: () => ({
        repository: "acme/widgets",
        request: first,
        as_of: asOf,
        changes: [],
        pages: [{
          url: first,
          etag: '"secret"',
          changes: [],
          next_url: "https://attacker.invalid/collect?page=2",
        }],
      }),
      set: () => undefined,
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    const result = await call(fetchMock, cache);

    expect(result.coverage).toBe("full");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(first);
    const headers = new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers);
    expect(headers.get("authorization")).toBe("Bearer secret-token");
  });

  it("keeps the empty terminal page bounded across repeated ETag revalidations", async () => {
    const cache = createMemoryGitHubCache();
    const requestCounts: number[] = [];

    for (let run = 0; run < 4; run += 1) {
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const page = url.searchParams.get("page");
        const etag = page === "1" ? '"page-1"' : '"page-2"';
        if (new Headers(init?.headers).get("if-none-match") === etag) {
          return new Response(null, { status: 304, headers: { etag } });
        }
        return jsonResponse(page === "1" ? [pr(19, "c".repeat(40))] : [], { etag });
      });
      const result = await call(fetchMock, cache, `2026-12-30T0${run}:00:00.000Z`);
      expect(result.coverage).toBe("full");
      requestCounts.push(fetchMock.mock.calls.length);
    }

    expect(requestCounts).toEqual([1, 2, 2, 2]);
    const entry = [...cache.entries.values()][0];
    expect(entry?.pages).toHaveLength(2);
    expect(entry?.changes).toHaveLength(1);
  });

  it("stops at the explicit pagination cap instead of following unbounded pages", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get("page"));
      const next = `<https://api.github.com/repos/acme/widgets/pulls?state=open&per_page=100&page=${page + 1}>; rel="next"`;
      return jsonResponse([pr(page, String(page).repeat(40))], { link: next });
    });

    const result = await call(fetchMock);

    expect(result.coverage).toBe("partial");
    expect(result.missing).toContain("open_pr_page_limit");
    expect(result.errors.some((error) => error.code === "page_limit_exceeded")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

  it("refuses a cache entry whose repository or request binding does not match", async () => {
    const mismatched: GitHubEtagCache = {
      get: () => ({
        etag: '"wrong"',
        changes: [],
        repository: "other/widgets",
        request: "https://api.github.com/repos/acme/widgets/pulls?state=open&per_page=100&page=1",
        as_of: asOf,
      }),
      set: () => undefined,
    };
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (new Headers(init?.headers).has("if-none-match")) return new Response(null, { status: 304 });
      return jsonResponse([pr(8, "8".repeat(40))]);
    });

    const result = await call(fetchMock, mismatched);

    expect(result.coverage).toBe("full");
    expect(result.changes).toHaveLength(1);
    const headers = new Headers((fetchMock.mock.calls[0]![1] as RequestInit).headers);
    expect(headers.has("if-none-match")).toBe(false);
  });

  it("keeps fetched changes and marks coverage partial when a later page is rate limited", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse([pr(4, "4".repeat(40))], {
        link: '<https://api.github.com/repos/acme/widgets/pulls?page=2>; rel="next"',
      }))
      .mockResolvedValueOnce(jsonResponse({ message: "API rate limit exceeded" }, {
        "x-ratelimit-remaining": "0",
        "retry-after": "60",
      }, 403));

    const result = await call(fetchMock);

    expect(result.coverage).toBe("partial");
    expect(result.changes).toHaveLength(1);
    expect(result.missing).toContain("open_pr_page_2");
    expect(result.errors[0]).toMatchObject({ code: "rate_limited", status: 403 });
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("does not call a malformed successful payload a complete empty queue", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse([{ number: 9 }]));
    const result = await call(fetchMock);
    expect(result.coverage).toBe("unavailable");
    expect(result.changes).toEqual([]);
    expect(result.errors[0]?.code).toBe("invalid_response");
    expect(result.missing).toContain("open_pr_queue");
  });

  it("returns unavailable rather than an empty full queue on a first-page network error", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("network unavailable"));
    const result = await call(fetchMock);
    expect(result.coverage).toBe("unavailable");
    expect(result.changes).toEqual([]);
    expect(result.missing).toEqual(["open_pr_queue"]);
    expect(result.errors[0]?.code).toBe("network_error");
  });

  it("marks previously cached data stale when revalidation fails", async () => {
    const cache = createMemoryGitHubCache();
    const head = "5".repeat(40);
    await call(vi.fn().mockResolvedValueOnce(jsonResponse([pr(5, head)], { etag: '"v5"' })), cache);
    const failed = vi.fn().mockRejectedValue(new Error("socket closed secret-token"));

    const result: GitHubQueueResult = await call(failed, cache);

    expect(result.coverage).toBe("stale");
    expect(result.changes).toHaveLength(1);
    expect(result.errors[0]?.code).toBe("network_error");
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });
});
