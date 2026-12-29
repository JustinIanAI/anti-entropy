import { isValidOid } from "../git/oid.js";

export interface GitHubPullRequestLocator {
  number: number;
  repository: string;
  head_oid: string;
  base_oid: string;
  updated_at: string;
  as_of: string;
  head_ref?: string;
  base_ref?: string;
}

export interface GitHubPullRequestOptions {
  repository: string;
  prNumber: number;
  token?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class GitHubPullRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "GitHubPullRequestError";
  }
}

function cleanMessage(error: unknown, token?: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return token ? message.split(token).join("[REDACTED]") : message;
}

export async function fetchPullRequest(options: GitHubPullRequestOptions): Promise<GitHubPullRequestLocator> {
  const { repository, prNumber } = options;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new GitHubPullRequestError("invalid_repository", "repository must be owner/name");
  }
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new GitHubPullRequestError("invalid_pull_request", "PR number must be a positive integer");
  }
  const token = options.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const api = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const url = `${api}/repos/${repository}/pulls/${prNumber}`;
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "seg-m0-readonly",
    "x-github-api-version": "2022-11-28",
  };
  if (token) headers.authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(url, { method: "GET", headers });
  } catch (error) {
    throw new GitHubPullRequestError("github_network_error", cleanMessage(error, token));
  }
  if (!response.ok) {
    throw new GitHubPullRequestError(
      response.status === 404 ? "pull_request_not_found" : "github_http_error",
      `GitHub returned HTTP ${response.status} for PR #${prNumber}`,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new GitHubPullRequestError("invalid_pull_request_response", cleanMessage(error, token));
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new GitHubPullRequestError("invalid_pull_request_response", "PR response must be an object");
  }
  const pull = body as Record<string, any>;
  const head = pull.head?.sha;
  const base = pull.base?.sha;
  const updatedAt = pull.updated_at;
  if (pull.number !== prNumber
    || typeof head !== "string" || !isValidOid(head)
    || typeof base !== "string" || !isValidOid(base)
    || typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) {
    throw new GitHubPullRequestError(
      "invalid_pull_request_response",
      "PR response has a mismatched number, incomplete full head/base OIDs, or invalid updated_at",
    );
  }
  return {
    number: prNumber,
    repository,
    head_oid: head,
    base_oid: base,
    updated_at: updatedAt,
    as_of: updatedAt,
    ...(typeof pull.head?.ref === "string" ? { head_ref: pull.head.ref } : {}),
    ...(typeof pull.base?.ref === "string" ? { base_ref: pull.base.ref } : {}),
  };
}
