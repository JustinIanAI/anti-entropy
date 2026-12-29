import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "../../..");
const tsxCli = join(root, "node_modules/tsx/dist/cli.mjs");
const cli = join(root, "packages/surfaces/src/cli/seg.ts");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("queue inspect GitHub source", () => {
  it("reads explicit local mock API data and emits standardized changes without token disclosure", async () => {
    let authorization = "";
    const server = createServer((request, response) => {
      authorization = request.headers.authorization ?? "";
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify([{
        number: 18,
        title: "local mock",
        head: { sha: "a".repeat(40), ref: "feature" },
        base: { sha: "b".repeat(40), ref: "main" },
      }]));
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing mock server port");
    const cwd = mkdtempSync(join(tmpdir(), "seg-t13-cli-"));
    directories.push(cwd);
    try {
      const { stdout } = await execFileAsync(process.execPath, [
        tsxCli, "--conditions", "development", cli,
        "queue", "inspect", "--github", "--repo", "acme/widgets",
        "--as-of", "2026-12-29T04:00:00.000Z",
        "--github-api", `http://127.0.0.1:${address.port}`,
      ], {
        cwd,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, GITHUB_TOKEN: "cli-secret-token" },
      });
      const result = JSON.parse(stdout);
      expect(result.coverage).toBe("full");
      expect(result.changes[0]).toMatchObject({
        id: "gh:pr:18",
        head_oid: "a".repeat(40),
        base_oid: "b".repeat(40),
        refs: ["refs/heads/feature"],
        as_of: "2026-12-29T04:00:00.000Z",
      });
      expect(result.errors).toEqual([]);
      expect(authorization).toBe("Bearer cli-secret-token");
      expect(stdout).not.toContain("cli-secret-token");
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  }, 60_000);

  it("reuses its ETag in a second independent CLI process at a different observation time", async () => {
    const ifNoneMatch: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      ifNoneMatch.push(request.headers["if-none-match"] as string | undefined);
      const page = new URL(request.url ?? "/", "http://localhost").searchParams.get("page");
      if (page === "2") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("[]");
        return;
      }
      if (request.headers["if-none-match"]) {
        response.writeHead(304, { etag: '"queue-v1"' });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json", etag: '"queue-v1"' });
      response.end(JSON.stringify([{
        number: 19,
        head: { sha: "c".repeat(40), ref: "feature/19" },
        base: { sha: "d".repeat(40), ref: "main" },
      }]));
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing mock server port");
    const cwd = mkdtempSync(join(tmpdir(), "seg-t13-etag-"));
    directories.push(cwd);
    execFileSync("git", ["init", "-q"], { cwd });

    const inspect = async (asOf: string) => {
      const { stdout } = await execFileAsync(process.execPath, [
        tsxCli, "--conditions", "development", cli,
        "queue", "inspect", "--github", "--repo", "acme/widgets",
        "--as-of", asOf, "--github-api", `http://127.0.0.1:${address.port}`,
      ], { cwd, encoding: "utf8", timeout: 60_000 });
      return JSON.parse(stdout);
    };

    try {
      const first = await inspect("2026-12-29T04:00:00.000Z");
      const second = await inspect("2026-12-29T05:00:00.000Z");

      expect(first.changes[0].as_of).toBe("2026-12-29T04:00:00.000Z");
      expect(second).toMatchObject({ coverage: "full", missing: [], mixed_status: "unknown" });
      expect(second.changes[0]).toMatchObject({
        id: "gh:pr:19",
        head_oid: "c".repeat(40),
        as_of: "2026-12-29T05:00:00.000Z",
      });
      expect(second.snapshot_id).not.toBe(first.snapshot_id);
      expect(ifNoneMatch).toEqual([undefined, '"queue-v1"', undefined]);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  }, 120_000);
});
