import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const root = resolve(import.meta.dirname, "../../..");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const directories: string[] = [];
const execFileAsync = promisify(execFile);
const asOf = "2026-12-29T06:00:00.000Z";

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function sandbox(): string {
  const cwd = mkdtempSync(join(tmpdir(), "seg-t15-cli-"));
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

function writeJson(cwd: string, name: string, value: unknown): string {
  const path = join(cwd, name);
  writeFileSync(path, JSON.stringify(value, null, 2));
  return path;
}

function validatePreflight(value: unknown): void {
  const schema = JSON.parse(readFileSync(resolve(root, "schemas/seg-protocols-v1.schema.json"), "utf8"));
  const definition = schema.$defs.seg_preflight_result_v1;
  expect(definition).toBeDefined();
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile({ ...definition, $defs: schema.$defs });
  expect(validate(value), JSON.stringify(validate.errors?.slice(0, 6))).toBe(true);
}

function queue(health = "blocked") {
  return {
    as_of: asOf,
    coverage: "full",
    changes: [{
      id: "gh:pr:9001",
      source_kind: "remote_pr",
      target_content_oid: "a".repeat(40),
      role: "foundation",
      health,
      files: ["src/runtime/state.ts"],
      symbols: ["src/runtime/state.ts#read_safe_state"],
    }],
  };
}

function config() {
  return {
    architecture: {
      schema_version: "seg_architecture_v1",
      project: { id: "synthetic" },
      layers: [{ id: "surfaces", paths: ["packages/surfaces/**"] }],
      formal_invariants: {
        non_bypass_gateways: [{
          id: "synthetic-gateway",
          from_layers: ["surfaces"],
          protected_sink_pattern: "fetch",
          must_pass_through: ["packages/infra/src/github-queue.ts"],
        }],
      },
    },
    capabilities: {
      schema_version: "seg_capabilities_v1",
      capabilities: [{
        id: "safe_state_io",
        status: "active",
        canonical_owner: "@runtime",
        canonical_paths: ["src/runtime/state.ts"],
      }],
    },
  };
}

describe("preflight CLI", () => {
  it("keeps intent-only operation independent of Git and emits schema-valid unknown coverage", () => {
    const cwd = sandbox();
    const result = runCli(["preflight", "--intent", "reuse safe IO", "--as-of", asOf], cwd);
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output).toMatchObject({
      schema_version: "seg_preflight_result_v1",
      analysis_status: "ready",
      mode: "intent_only",
      root_causes: [],
    });
    expect(output.signposts.some((item: any) => item.kind === "none")).toBe(true);
    expect(output.coverage.open_pr_queue).toBe("unavailable");
    expect(output.coverage.not_measured).toContain("in_flight_foundation_absence");
    validatePreflight(output);
  });

  it("accepts --queue, paths, snapshot and config and produces stable non-blocking evidence", () => {
    const cwd = sandbox();
    const queuePath = writeJson(cwd, "queue.json", queue());
    const configPath = writeJson(cwd, "config.json", config());
    const snapshotPath = writeJson(cwd, "snapshot.json", {
      snapshot_id: "synthetic:snapshot",
      target_content_oid: "b".repeat(40),
      captured_at: asOf,
    });
    const args = [
      "preflight", "--intent", "reuse safe state IO", "--paths", "src/runtime/state.ts,packages/surfaces/src/github.ts",
      "--queue", queuePath, "--config", configPath, "--snapshot", snapshotPath, "--as-of", asOf,
    ];

    const first = runCli(args, cwd);
    expect(first.status, first.stderr).toBe(0);
    const second = runCli(args, cwd);
    expect(second.status, second.stderr).toBe(0);
    expect(first.stdout).toBe(second.stdout);
    const output = JSON.parse(first.stdout);
    expect(output.signposts.map((item: any) => item.kind)).toContain("wait");
    expect(output.signposts.map((item: any) => item.kind)).toContain("reuse");
    expect(JSON.stringify(output)).toContain("synthetic:snapshot");
    expect(JSON.stringify(output)).toContain("synthetic-gateway");
    expect(output.non_blocking).toBe(true);
    validatePreflight(output);
  });

  it("reuses explicit remote GitHub collection only when requested and merges local evidence", async () => {
    const server = createServer((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify([{
        number: 9001,
        head: { sha: "a".repeat(40) },
        base: { sha: "b".repeat(40) },
      }]));
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing mock server port");
    const cwd = sandbox();
    const evidence = writeJson(cwd, "evidence.json", queue());
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [
        tsxCli, "--conditions", "development", cli,
        "preflight", "--intent", "safe state", "--paths", "src/runtime/state.ts",
        "--github", "--repo", "acme/widgets", "--github-api", `http://127.0.0.1:${address.port}`,
        "--input", evidence, "--as-of", asOf,
      ], { cwd, encoding: "utf8", timeout: 60_000 });
      expect(stderr).toBe("");
      const output = JSON.parse(stdout);
      expect(output.coverage.open_pr_queue).toBe("full");
      expect(output.foundations).toContain("gh:pr:9001");
      expect(output.signposts.some((item: any) => item.kind === "wait")).toBe(true);
      validatePreflight(output);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  }, 60_000);
});
