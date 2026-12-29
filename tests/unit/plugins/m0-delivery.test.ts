import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

function nodeScript(script: string, args: string[] = []) {
  return spawnSync(process.execPath, [
    "--import", "tsx", resolve(root, script), ...args,
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
  });
}

describe("M0 delivery gates", () => {
  it("pins Node 22.22.0 and runs the required offline CI sequence", () => {
    const workflow = readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toContain("node-version: 22.22.0");
    expect(workflow).toContain("npm ci");
    for (const command of [
      "npm run schema:check",
      "npm run skills:check",
      "npm run typecheck",
      "npm test",
      "npm run build",
      "node packages/surfaces/dist/cli/seg.js self-test --strict-self-check",
    ]) expect(workflow).toContain(command);
    expect(workflow).not.toContain("loopx");
  });

  it("runs architecture boundaries and a per-file LOC cap", () => {
    const result = nodeScript("scripts/seg-arch-guard.mjs");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.status).toBe("PASS");
    expect(output.max_file_lines).toBeLessThan(300);
  });

  it("emits explicit Q1-Q6 machine-readable acceptance status without hiding external evidence", () => {
    const result = nodeScript("scripts/m0-acceptance.mjs", ["--dry-run"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.results).toHaveLength(6);
    for (const id of ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"]) {
      expect(output.results.find((item: { id: string }) => item.id === id)).toBeTruthy();
    }
    expect(output.external_evidence.some((item: { status: string }) => item.status === "blocked")).toBe(true);
  });

  it("measures formal, warm incremental and cold CLI latency with raw samples", () => {
    const build = spawnSync("npm", ["run", "build"], { cwd: root, encoding: "utf8", timeout: 120_000 });
    expect(build.status, build.stdout + build.stderr).toBe(0);
    const result = nodeScript("scripts/performance-m0.mjs", [
      "--dist", "--formal-samples", "3", "--warm-samples", "1", "--cold-samples", "1", "--warmup", "1",
    ]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.p95_method).toBe("nearest-rank: ceil(0.95*n)-1 after ascending sort");
    expect(output.metrics.formal_p95_ms.samples).toHaveLength(3);
    expect(output.metrics.warm_incremental_p95_ms.samples).toHaveLength(1);
    expect(output.metrics.cold_cli_p95_ms.samples).toHaveLength(1);
    expect(output.environment.node).toBe(process.version);
    expect(output.thresholds).toMatchObject({ formal_p95_ms: 50, warm_incremental_p95_ms: 500, cold_cli_p95_ms: 3000 });
  }, 120_000);
});
