import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitSandbox, cleanupSandboxes, git } from "../git/helpers.js";

const root = resolve(import.meta.dirname, "../../..");
const sourceCli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const distCli = resolve(root, "packages/surfaces/dist/cli/seg.js");
const useDist = process.env.SEG_CLI_DIST === "1";
const cli = useDist ? distCli : sourceCli;
const tsx = resolve(root, "node_modules/tsx/dist/cli.mjs");
const sandboxes: GitSandbox[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((done) => server.close(() => done()));
  sandboxes.length = 0;
  cleanupSandboxes();
});

function sandbox(): GitSandbox {
  const value = new GitSandbox();
  sandboxes.push(value);
  return value;
}

async function run(args: string[], cwd: string) {
  const prefix = useDist ? [cli] : [tsx, "--conditions", "development", cli];
  const child = spawn(process.execPath, [...prefix, ...args], {
    cwd,
    env: { ...process.env, GITHUB_TOKEN: undefined, GH_TOKEN: undefined },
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

async function mockPull(options: { head: string; base: string; heads?: string[] }) {
  const requests: Array<{ method: string; url: string; authorization?: string }> = [];
  const heads = options.heads ?? [options.head];
  const server = createServer((request, response) => {
    requests.push({ method: request.method ?? "", url: request.url ?? "", authorization: request.headers.authorization });
    const index = Math.min(requests.length - 1, heads.length - 1);
    response.setHeader("content-type", "application/json");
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

function writeJson(cwd: string, name: string, value: unknown): string {
  const path = resolve(cwd, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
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
    });
    expect(output.review_comment.markdown).toContain("旁路架构演进建议，不阻塞合入");
    expect(mock.requests.length).toBeGreaterThanOrEqual(1);
    expect(mock.requests.every((request) => request.method === "GET")).toBe(true);
    expect(mock.requests.every((request) => request.url === "/repos/acme/widgets/pulls/123")).toBe(true);
    expect(mock.requests[0]?.authorization).toBe("Bearer synthetic-token");
    expect(git(repo.cwd, ["rev-parse", "HEAD"])).toBe(head);
    expect(git(repo.cwd, ["status", "--porcelain"])).toBe("");
  }, 30000);

  it("returns input_error instead of analyzing local HEAD when the PR object is absent", async () => {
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
    expect(output.error.code).toMatch(/head|object|missing/i);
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

  it("rejects a newer local HEAD instead of substituting it for the immutable PR head", async () => {
    const repo = sandbox();
    const base = repo.head();
    repo.write("src/state.ts", "export const fromPr = true;\n");
    const prHead = repo.commitAll("feature");
    repo.write("src/local.ts", "export const newerLocalHead = true;\n");
    const localHead = repo.commitAll("local-newer");
    const mock = await mockPull({ head: prHead, base });

    const result = await run([
      "review-lens", "--pr", "123", "--repo", "acme/widgets", "--github-api", mock.api,
      "--cwd", repo.cwd, "--format", "json",
    ], repo.cwd);

    expect(result.status).toBe(0);
    const output = json(result.stdout);
    expect(output.analysis_status).toBe("input_error");
    expect(output.error.code).toBe("head_binding_mismatch");
    expect(output.report).toBeUndefined();
    expect(git(repo.cwd, ["rev-parse", "HEAD"])).toBe(localHead);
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
