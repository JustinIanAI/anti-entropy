import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitSandbox, cleanupSandboxes, git, snapshotSegState } from "../git/helpers.js";
import { writeVerificationCache } from "../../../packages/infra/src/verification-cache.js";
import { writeRuleOverride } from "@seg/infra";
import { safeOriginUrl } from "../../../packages/infra/src/git/remote.js";

const root = resolve(import.meta.dirname, "../../..");
const sourceCli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const distCli = resolve(root, "packages/surfaces/dist/cli/seg.js");
const useDist = process.env.SEG_CLI_DIST === "1";
const cli = useDist ? distCli : sourceCli;
const tsx = resolve(root, "node_modules/tsx/dist/cli.mjs");
const sandboxes: GitSandbox[] = [];
const servers: Server[] = [];
const temporaryPaths: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((done) => server.close(() => done()));
  for (const path of temporaryPaths.splice(0)) rmSync(path, { recursive: true, force: true });
  sandboxes.length = 0;
  cleanupSandboxes();
});

function sandbox(): GitSandbox {
  const value = new GitSandbox();
  sandboxes.push(value);
  return value;
}

async function run(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  const prefix = useDist ? [cli] : [tsx, "--conditions", "development", cli];
  const child = spawn(process.execPath, [...prefix, ...args], {
    cwd,
    env: { ...process.env, GITHUB_TOKEN: undefined, GH_TOKEN: undefined, ...env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.on("data", (chunk: string) => { stderr += chunk; });
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  return { status, stdout, stderr };
}

function json(stdout: string): any {
  return JSON.parse(stdout);
}

async function mockPull(options: { head: string; base: string; heads?: string[]; queueStatus?: number }) {
  const requests: Array<{ method: string; url: string; authorization?: string }> = [];
  const heads = options.heads ?? [options.head];
  let pullReads = 0;
  const server = createServer((request, response) => {
    const url = request.url ?? "";
    requests.push({ method: request.method ?? "", url, authorization: request.headers.authorization });
    response.setHeader("content-type", "application/json");
    if (url.startsWith("/repos/acme/widgets/pulls?state=open")) {
      if (options.queueStatus) {
        response.statusCode = options.queueStatus;
        response.end(JSON.stringify({ message: "queue unavailable" }));
        return;
      }
      response.end(JSON.stringify([
        {
          number: 123,
          head: { sha: heads[0], ref: "feature/immutable" },
          base: { sha: options.base, ref: "main" },
        },
        {
          number: 124,
          head: { sha: options.base, ref: "feature/other" },
          base: { sha: options.base, ref: "main" },
        },
      ]));
      return;
    }
    const index = Math.min(pullReads, heads.length - 1);
    pullReads += 1;
    response.end(JSON.stringify({
      number: 123,
      state: "open",
      updated_at: "2026-12-29T01:02:03Z",
      head: { sha: heads[index], ref: "feature/immutable" },
      base: { sha: options.base, ref: "main" },
    }));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing mock address");
  return { api: `http://127.0.0.1:${address.port}`, requests };
}

function seedGitHubQueueCache(cwd: string, api: string, changes: unknown[]) {
  const request = `${api}/repos/acme/widgets/pulls?state=open&per_page=100&page=1`;
  const key = `github-open-prs-v1:${JSON.stringify(["open-prs-v2", "acme/widgets", request])}`;
  const result = writeVerificationCache(cwd, key, {
    repository: "acme/widgets",
    request,
    as_of: "2025-01-01T00:00:00.000Z",
    etag: '"stale"',
    changes,
  });
  expect(result.issues).toEqual([]);
}

function cachedPrChange(head: string, base: string) {
  return {
    id: "gh:pr:123",
    source_kind: "remote_pr",
    head_oid: head,
    target_content_oid: head,
    content_oid: null,
    base_oid: base,
    refs: ["refs/heads/feature/immutable"],
    as_of: "2025-01-01T00:00:00.000Z",
    coverage: "full",
    repository: "acme/widgets",
    pr_number: 123,
  };
}

function writeJson(cwd: string, name: string, value: unknown): string {
  const path = resolve(cwd, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function temporaryPath(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  temporaryPaths.push(path);
  return path;
}

function objectFixture() {
  const source = sandbox();
  source.write(".seg/budgets.yaml", `schema_version: seg_budgets_v1
scope_drift_alert:
  max_production_net_additions: 1
`);
  source.commitAll("tighten production budget");
  const base = source.head();
  source.write("src/pr-feature.ts", "export const fromPr = true;\nexport const additionalLine = true;\n");
  const head = source.commitAll("PR feature");
  const origin = temporaryPath("seg-pr-origin-");
  git(source.cwd, ["init", "--bare", "--quiet", origin]);
  git(source.cwd, [
    "push", "--quiet", origin,
    `${base}:refs/heads/main`,
    `${head}:refs/pull/123/head`,
  ]);
  return { source, base, head, origin };
}

function originalGitState(cwd: string) {
  const fetchHead = resolve(cwd, git(cwd, ["rev-parse", "--git-path", "FETCH_HEAD"]));
  return {
    head: git(cwd, ["rev-parse", "HEAD"]),
    branch: git(cwd, ["symbolic-ref", "-q", "HEAD"]),
    refs: git(cwd, ["for-each-ref", "--format=%(refname) %(objectname)"]),
    status: git(cwd, ["status", "--porcelain"]),
    fetchHead: existsSync(fetchHead) ? readFileSync(fetchHead, "utf8") : null,
  };
}

function hasCommit(cwd: string, oid: string): boolean {
  return spawnSync("git", ["cat-file", "-e", `${oid}^{commit}`], {
    cwd,
    stdio: "ignore",
  }).status === 0;
}

function temporaryObjectDirs(): string[] {
  return readdirSync(tmpdir())
    .filter((name) => name.startsWith("seg-pr-objects-"))
    .sort();
}

describe("T16 review-lens immutable GitHub head", () => {
  it("binds verification to the read-only PR head and emits the enriched projection", async () => {
    const repo = sandbox();
    const base = repo.head();
    repo.write("src/state.ts", "export function safeState(value: string) {\n  return value.trim();\n}\n");
    const head = repo.commitAll("feature");
    const mock = await mockPull({ head, base });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--github-token", "synthetic-token", "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const output = json(result.stdout);
    expect(output.pull_request).toMatchObject({ number: 123, head_oid: head, base_oid: base, repository: "acme/widgets" });
    expect(output.report.snapshot).toMatchObject({
      target_content_oid: head,
      diff_base_oid: base,
      target_kind: "remote_pr_head",
      pr_number: 123,
    });
    expect(output.report.data_completeness.open_pr_queue).toBe("full");
    expect(output.report.data_completeness.not_measured).not.toContain(
      "open_pr_queue:not_collected_for_single_pr_review",
    );
    expect(output.queue).toMatchObject({ coverage: "full" });
    expect(output.queue.changes).toHaveLength(2);
    expect(output.queue_comparison).toMatchObject({
      pr_number: 123,
      change_id: "gh:pr:123",
      readiness: { id: "gh:pr:123", status: expect.any(String) },
    });
    expect(output.review_comment.markdown).toContain("旁路架构演进建议，不阻塞合入");
    expect(mock.requests.length).toBeGreaterThanOrEqual(3);
    expect(mock.requests.every((request) => request.method === "GET")).toBe(true);
    expect(mock.requests.some((request) => request.url.startsWith("/repos/acme/widgets/pulls?state=open"))).toBe(true);
    expect(mock.requests.filter((request) => request.url === "/repos/acme/widgets/pulls/123")).toHaveLength(2);
    expect(mock.requests[0]?.authorization).toBe("Bearer synthetic-token");
    expect(git(repo.cwd, ["rev-parse", "HEAD"])).toBe(head);
    expect(git(repo.cwd, ["status", "--porcelain"])).toBe("");
  }, 30000);

  it("reads trusted review policy from pull.base_oid even when the PR head config is malformed", async () => {
    const repo = sandbox();
    repo.write(".seg/review.yaml", "schema_version: seg_review_v1\ncomment:\n  include_shadow_preview: true\n");
    const base = repo.commitAll("base review policy");
    repo.write(".seg/architecture.yaml", "schema_version: [broken-in-pr-head\n");
    repo.write(".seg/review.yaml", "schema_version: [broken-review-in-pr-head\n");
    repo.write(".seg/receipts/current.json", `{"bound_head":"${base}"}\n`);
    const head = repo.commitAll("candidate policy mutation");
    const mock = await mockPull({ head, base, queueStatus: 503 });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const output = json(result.stdout);
    expect(output.report.analysis_status).not.toBe("input_error");
    expect(output.report.snapshot).toMatchObject({
      config_base_oid: base,
      diff_base_oid: base,
      target_content_oid: head,
    });
    expect(output.review_comment.presentation_mode).toBe("trial");

    const stateBeforeTrialRerun = snapshotSegState(repo.cwd);
    const rerun = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json", "--trial",
    ], repo.cwd);
    expect(rerun.status, rerun.stderr || rerun.stdout).toBe(0);
    expect(json(rerun.stdout)).toMatchObject({ review_comment: { presentation_mode: "trial" } });
    expect(snapshotSegState(repo.cwd)).toEqual(stateBeforeTrialRerun);
  }, 30000);

  it("degrades only queue completeness when Open PR collection fails", async () => {
    const repo = sandbox();
    const base = repo.head();
    repo.write("src/state.ts", "export function safeState(value: string) {\n  return value.trim();\n}\n");
    const head = repo.commitAll("feature");
    const mock = await mockPull({ head, base, queueStatus: 503 });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const output = json(result.stdout);
    expect(output.queue).toMatchObject({ coverage: "partial" });
    expect(output.queue.changes).toHaveLength(1);
    expect(output.queue_comparison.change_id).toBe("gh:pr:123");
    expect(output.report.data_completeness.open_pr_queue).toBe("partial");
    expect(output.report.data_completeness.not_measured).toContain("open_pr_queue:open_pr_queue");
  }, 30000);

  it("keeps the immutable current PR authoritative over a stale duplicate queue entry", async () => {
    const repo = sandbox();
    const base = repo.head();
    repo.write("src/state.ts", "export function safeState(value: string) {\n  return value.trim();\n}\n");
    const head = repo.commitAll("feature");
    const mock = await mockPull({ head, base, queueStatus: 503 });
    seedGitHubQueueCache(repo.cwd, mock.api, [cachedPrChange("a".repeat(40), "b".repeat(40))]);

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const output = json(result.stdout);
    const selected = output.queue.changes.find((change: { id: string }) => change.id === "gh:pr:123");
    expect(output.queue.coverage).toBe("stale");
    expect(selected).toMatchObject({
      head_oid: head,
      base_oid: base,
      as_of: output.pull_request.as_of,
    });
    expect(output.queue_comparison.change_id).toBe("gh:pr:123");
  }, 30000);

  it("retains the current PR when queue cache merging throws", async () => {
    const repo = sandbox();
    const base = repo.head();
    repo.write("src/state.ts", "export function safeState(value: string) {\n  return value.trim();\n}\n");
    const head = repo.commitAll("feature");
    const mock = await mockPull({ head, base, queueStatus: 503 });
    seedGitHubQueueCache(repo.cwd, mock.api, [null]);

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const output = json(result.stdout);
    expect(output.queue.coverage).toBe("partial");
    expect(output.queue.changes).toHaveLength(1);
    expect(output.queue.changes[0]).toMatchObject({ id: "gh:pr:123", head_oid: head });
    expect(output.queue_comparison.change_id).toBe("gh:pr:123");
  }, 30000);

  it("returns input_error instead of analyzing local HEAD when the PR object is absent and no origin is readable", async () => {
    const repo = sandbox();
    const localHead = repo.head();
    const missingHead = "d".repeat(40);
    const mock = await mockPull({ head: missingHead, base: localHead });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status).toBe(0);
    const output = json(result.stdout);
    expect(output.analysis_status).toBe("input_error");
    expect(output.error.code).toBe("pr_fetch_failed");
    expect(output.error.message).toContain("refs/pull/123/head");
    expect(output.report).toBeUndefined();
    expect(git(repo.cwd, ["rev-parse", "HEAD"])).toBe(localHead);
  }, 30000);

  it("blocks when the PR head changes during collection", async () => {
    const repo = sandbox();
    const base = repo.head();
    repo.write("src/state.ts", "export const changed = true;\n");
    const head = repo.commitAll("feature");
    const mock = await mockPull({ head, base, heads: [head, base] });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status).toBe(0);
    const output = json(result.stdout);
    expect(output.analysis_status).toBe("input_error");
    expect(output.error.code).toContain("drift");
    expect(output.report).toBeUndefined();
  }, 30000);

  it("analyzes the immutable PR head while a newer local HEAD and dirty worktree remain untouched", async () => {
    const repo = sandbox();
    const base = repo.head();
    repo.write("src/state.ts", "export const fromPr = true;\n");
    const prHead = repo.commitAll("feature");
    repo.write("src/local.ts", "export const newerLocalHead = true;\n");
    const localHead = repo.commitAll("local-newer");
    repo.write("README.md", "uncommitted local work must survive\n");
    const statusBefore = git(repo.cwd, ["status", "--porcelain"]);
    expect(statusBefore).not.toBe("");
    const mock = await mockPull({ head: prHead, base, queueStatus: 503 });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const output = json(result.stdout);
    expect(output.analysis_status).not.toBe("input_error");
    expect(output.report.snapshot).toMatchObject({
      config_base_oid: base,
      diff_base_oid: base,
      target_content_oid: prHead,
    });
    expect(git(repo.cwd, ["rev-parse", "HEAD"])).toBe(localHead);
    expect(git(repo.cwd, ["status", "--porcelain"])).toBe(statusBefore);
  }, 30000);
});

describe("T23A-3 isolated PR object fetching", () => {
  it("fetches missing base/head objects without changing the original HEAD, refs, FETCH_HEAD or worktree", async () => {
    const { base, head, origin } = objectFixture();
    const repo = sandbox();
    git(repo.cwd, ["remote", "add", "origin", origin]);
    const before = originalGitState(repo.cwd);
    const tempBefore = temporaryObjectDirs();
    expect(hasCommit(repo.cwd, head)).toBe(false);
    const mock = await mockPull({ head, base, queueStatus: 503 });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd, { GITHUB_TOKEN: "ci-secret-token" });

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const output = json(result.stdout);
    expect(output.analysis_status).not.toBe("input_error");
    expect(output.report.snapshot).toMatchObject({
      config_base_oid: base,
      diff_base_oid: base,
      target_content_oid: head,
    });
    expect(result.stderr).toContain("isolated temporary repository");
    expect(result.stdout + result.stderr).not.toContain("ci-secret-token");
    expect(hasCommit(repo.cwd, head)).toBe(false);
    expect(originalGitState(repo.cwd)).toEqual(before);
    expect(temporaryObjectDirs()).toEqual(tempBefore);
  }, 30000);

  it("keeps local rule overrides anchored to the original repository while analyzing fetched objects", async () => {
    const { base, head, origin } = objectFixture();
    const repo = sandbox();
    git(repo.cwd, ["remote", "add", "origin", origin]);
    const mock = await mockPull({ head, base, queueStatus: 503 });
    const review = () => run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    const baseline = await review();
    expect(baseline.status, baseline.stderr || baseline.stdout).toBe(0);
    expect(json(baseline.stdout).report.findings.map((finding: any) => finding.rule_id))
      .toContain("budget.pr-scope-circuit-breaker");

    writeRuleOverride(repo.cwd, "budget.pr-scope-circuit-breaker", {
      enabled: false,
      lifecycle: "shadow",
      reason: "original common-dir override must still apply",
    });
    const stateBefore = snapshotSegState(repo.cwd);
    const overridden = await review();
    expect(overridden.status, overridden.stderr || overridden.stdout).toBe(0);
    expect(json(overridden.stdout).report.findings.map((finding: any) => finding.rule_id))
      .not.toContain("budget.pr-scope-circuit-breaker");
    expect(snapshotSegState(repo.cwd)).toEqual(stateBefore);
    expect(hasCommit(repo.cwd, head)).toBe(false);
  }, 45000);

  it.each(["head", "base"] as const)("fails closed when fetched %s OID differs from the API binding", async (mismatchedSide) => {
    const { base, head, source, origin } = objectFixture();
    source.write("src/other.ts", "export const other = true;\n");
    const other = source.commitAll("different remote commit");
    if (mismatchedSide === "head") {
      git(source.cwd, ["push", "--quiet", "--force", origin, `${other}:refs/pull/123/head`]);
    }
    const repo = sandbox();
    git(repo.cwd, ["remote", "add", "origin", origin]);
    const tempBefore = temporaryObjectDirs();
    const mock = await mockPull({
      head,
      base: mismatchedSide === "base" ? other : base,
      queueStatus: 503,
    });

    for (const strict of [false, true]) {
      const result = await run([
        "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
        "--cwd", repo.cwd, "--format", "json",
        ...(strict ? ["--strict-self-check"] : []),
      ], repo.cwd);
      expect(result.status, result.stderr || result.stdout).toBe(strict ? 1 : 0);
      expect(json(result.stdout).error.code).toBe("pr_object_mismatch");
    }
    expect(temporaryObjectDirs()).toEqual(tempBefore);
  }, 30000);

  it("removes userinfo, query and fragment credentials from temporary fetch origins", () => {
    expect(safeOriginUrl(
      "https://x-access-token:user-secret@github.com/acme/widgets.git?access_token=query-secret#fragment-secret",
    )).toBe("https://github.com/acme/widgets.git");
  });

  it("does not echo a credential-bearing --remote value when its URL cannot be read", async () => {
    const repo = sandbox();
    const base = repo.head();
    const head = "d".repeat(40);
    const mock = await mockPull({ head, base, queueStatus: 503 });
    const secret = "super-secret-token";
    const remote = `https://x-access-token:${secret}@example.invalid/acme/widgets.git`;

    for (const strict of [false, true]) {
      const result = await run([
        "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
        "--cwd", repo.cwd, "--format", "json", "--remote", remote,
        ...(strict ? ["--strict-self-check"] : []),
      ], repo.cwd);

      expect(result.status, result.stderr || result.stdout).toBe(strict ? 1 : 0);
      expect(json(result.stdout).error.code).toBe("pr_fetch_failed");
      expect(result.stdout + result.stderr).not.toContain(secret);
      expect(result.stdout + result.stderr).not.toContain("example.invalid");
    }
  }, 30000);

  it("reports sanitized fetch failures with default exit 0 and strict nonzero semantics", async () => {
    const repo = sandbox();
    const base = repo.head();
    const head = "d".repeat(40);
    const missingRoot = temporaryPath("seg-pr-fetch-failure-");
    const remote = "super-secret-token";
    const origin = join(missingRoot, remote, "repo.git");
    git(repo.cwd, ["remote", "add", remote, origin]);
    const tempBefore = temporaryObjectDirs();
    const mock = await mockPull({ head, base, queueStatus: 503 });

    for (const strict of [false, true]) {
      const result = await run([
        "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
        "--cwd", repo.cwd, "--format", "json", "--remote", remote,
        ...(strict ? ["--strict-self-check"] : []),
      ], repo.cwd, { GITHUB_TOKEN: "super-secret-token" });

      expect(result.status, result.stderr || result.stdout).toBe(strict ? 1 : 0);
      const output = json(result.stdout);
      expect(output.analysis_status).toBe("input_error");
      expect(output.error.code).toBe("pr_fetch_failed");
      expect(output.error.message).toContain("refs/pull/123/head");
      expect(result.stdout + result.stderr).not.toContain("super-secret-token");
    }
    expect(temporaryObjectDirs()).toEqual(tempBefore);
  }, 30000);
});

describe("T16 verify-citations CLI", () => {
  it("uses immutable snapshot input, returns all_valid false, honors strict and preserves usage exit 2", async () => {
    const repo = sandbox();
    const head = repo.head();
    const snapshot = {
      snapshot_id: "snapshot-cli-citation",
      repository: "acme/widgets",
      config_base_oid: head,
      diff_base_oid: head,
      target_kind: "commit",
      target_content_oid: head,
      captured_at: "2026-12-29T00:00:00Z",
    };
    const verdict = {
      schema_version: "seg_llm_adjudication_v1",
      snapshot_id: snapshot.snapshot_id,
      citations: [{ citation_id: "fake", path: "missing.ts", revision: head, start_line: 1, end_line: 1 }],
    };
    const input = writeJson(repo.cwd, "verdict.json", verdict);
    const snapshotPath = writeJson(repo.cwd, "snapshot.json", snapshot);
    const args = ["verify-citations", "--input", input, "--snapshot", snapshotPath, "--cwd", repo.cwd];

    const result = await run(args, tmpdir());
    expect(result.status).toBe(0);
    expect(json(result.stdout)).toMatchObject({ schema_version: "seg_citation_check_v1", all_valid: false });

    const strict = await run([...args, "--strict"], tmpdir());
    expect(strict.status).toBe(1);

    const malformedPath = writeJson(repo.cwd, "malformed-verdict.json", {
      schema_version: "seg_llm_adjudication_v1",
      snapshot_id: snapshot.snapshot_id,
      citations: [{}],
    });
    const malformed = await run([...args, "--input", malformedPath], tmpdir());
    expect(malformed.status).toBe(0);
    expect(json(malformed.stdout)).toMatchObject({
      analysis_status: "input_error", error: { code: "invalid_citation_verdict" },
    });
    const malformedStrict = await run([...args, "--input", malformedPath, "--strict"], tmpdir());
    expect(malformedStrict.status).toBe(1);

    const usage = await run(["verify-citations", "--cwd", repo.cwd], repo.cwd);
    expect(usage.status).toBe(2);
  }, 30000);

  it("validates line anchors against the snapshot blob rather than the modified worktree", async () => {
    const repo = sandbox();
    repo.write("src/state.ts", "export function safeState(value: string) {\n  return value.trim();\n}\n");
    const target = repo.commitAll("citation-target");
    const blobOid = git(repo.cwd, ["rev-parse", `${target}:src/state.ts`]);
    const snapshot = {
      snapshot_id: "snapshot-cli-blob",
      repository: "acme/widgets",
      config_base_oid: target,
      diff_base_oid: target,
      target_kind: "commit",
      target_content_oid: target,
      captured_at: "2026-12-29T00:00:00Z",
    };
    const verdict = {
      schema_version: "seg_llm_adjudication_v1",
      snapshot_id: snapshot.snapshot_id,
      repository: snapshot.repository,
      head_oid: target,
      citations: [
        { citation_id: "real-blob", path: "src/state.ts", symbol: "safeState", start_line: 1, end_line: 3, blob_oid: blobOid },
        { citation_id: "fake-blob", path: "src/state.ts", symbol: "safeState", start_line: 1, end_line: 3, blob_oid: "f".repeat(40) },
      ],
    };
    const input = writeJson(repo.cwd, "verdict.json", verdict);
    const snapshotPath = writeJson(repo.cwd, "snapshot.json", snapshot);
    repo.write("src/state.ts", "export const replacedInWorktree = true;\n");

    const result = await run([
      "verify-citations", "--input", input, "--snapshot", snapshotPath, "--cwd", repo.cwd,
    ], repo.cwd);

    expect(result.status, result.stderr).toBe(0);
    const output = json(result.stdout);
    expect(output.all_valid).toBe(false);
    expect(output.citations[0]).toMatchObject({
      citation_id: "real-blob", valid: true, resolved_anchor: { blob_oid: blobOid, revision: target },
    });
    expect(output.citations[1]).toMatchObject({ citation_id: "fake-blob", valid: false, reason: "blob_oid_mismatch" });
  }, 30000);
});
