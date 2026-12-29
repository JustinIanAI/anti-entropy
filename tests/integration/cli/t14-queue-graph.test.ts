import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const root = resolve(import.meta.dirname, "../../..");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const directories: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function sandbox(): string {
  const cwd = mkdtempSync(join(tmpdir(), "seg-t14-cli-"));
  directories.push(cwd);
  return cwd;
}

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [tsxCli, "--conditions", "development", cli, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
  });
}

function writeQueue(cwd: string, name: string, value: unknown): string {
  const path = join(cwd, name);
  writeFileSync(path, JSON.stringify(value, null, 2));
  return path;
}

function orthogonalQueue() {
  return {
    base_oid: "b".repeat(40),
    as_of: "2026-12-29T06:00:00.000Z",
    changes: [
      {
        id: "synthetic:atomic", source_kind: "remote_pr", target_content_oid: "a".repeat(40),
        role: "independent", health: "ready", files: ["src/locator.ts"],
        hunks: [{ path: "src/locator.ts", start: 10, end: 20, symbols: ["src/locator.ts#replace"] }],
      },
      {
        id: "synthetic:retry", source_kind: "remote_pr", target_content_oid: "b".repeat(40),
        role: "independent", health: "ready", files: ["src/locator.ts"],
        hunks: [{ path: "src/locator.ts", start: 80, end: 100, symbols: ["src/locator.ts#retry"] }],
      },
    ],
  };
}

function validateQueue(value: unknown): void {
  const schema = JSON.parse(readFileSync(resolve(root, "schemas/seg-protocols-v1.schema.json"), "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile({ ...schema.$defs.seg_queue_view_v1, $defs: schema.$defs });
  expect(validate(value), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
}

describe("queue inspect full relationship report", () => {
  it("emits schema-valid orthogonal preserve and identical bytes for reordered input", () => {
    const cwd = sandbox();
    const input = orthogonalQueue();
    const firstPath = writeQueue(cwd, "queue-a.json", input);
    const reversed = { ...input, changes: [...input.changes].reverse() };
    const secondPath = writeQueue(cwd, "queue-b.json", reversed);

    const first = runCli(["queue", "inspect", "--input", firstPath], cwd);
    const second = runCli(["queue", "inspect", "--input", secondPath], cwd);
    expect(first.status, first.stderr).toBe(0);
    expect(second.status, second.stderr).toBe(0);
    expect(first.stdout).toBe(second.stdout);
    const queue = JSON.parse(first.stdout);
    validateQueue(queue);
    expect(queue.preserve).toHaveLength(2);
    expect(queue.relationships[0]).toMatchObject({
      from: "synthetic:atomic",
      to: "synthetic:retry",
      relationship: "orthogonal",
      conflict: "none",
    });
    expect(queue.sequence).toEqual(["synthetic:atomic", "synthetic:retry"]);
  });

  it("merges minimal local evidence-only records with explicitly collected GitHub changes", async () => {
    const server = createServer((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify([
        { number: 9001, head: { sha: "1".repeat(40) }, base: { sha: "b".repeat(40) } },
        { number: 9002, head: { sha: "2".repeat(40) }, base: { sha: "b".repeat(40) } },
      ]));
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing mock server port");
    const cwd = sandbox();
    const evidence = {
      changes: orthogonalQueue().changes.map((change, index) => ({
        id: index === 0 ? "gh:pr:9001" : "gh:pr:9002",
        role: change.role,
        health: change.health,
        files: change.files,
        hunks: change.hunks,
      })),
      edges: [],
    };
    const input = writeQueue(cwd, "evidence.json", evidence);
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [
        tsxCli, "--conditions", "development", cli,
        "queue", "inspect", "--github", "--repo", "acme/widgets",
        "--as-of", "2026-12-29T06:00:00.000Z",
        "--github-api", `http://127.0.0.1:${address.port}`,
        "--input", input,
      ], { cwd, encoding: "utf8", timeout: 60_000 });
      expect(stderr).toBe("");
      const queue = JSON.parse(stdout);
      expect(queue.coverage).toBe("full");
      expect(queue.changes).toHaveLength(2);
      expect(queue.preserve).toHaveLength(2);
      expect(queue.relationships[0]).toMatchObject({ relationship: "orthogonal", conflict: "none" });
      validateQueue(queue);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  }, 60_000);
});
