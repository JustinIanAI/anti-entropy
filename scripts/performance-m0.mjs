import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { findGatewayBypass, findLayerViolation } from "@seg/core";
import { inspectSnapshot, verifySnapshot } from "@seg/app";
import { createSelfTestRepo } from "../packages/app/src/self-test-fixtures.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? Number(process.argv[index + 1]) : fallback;
}
const formalSamples = argument("--formal-samples", 200);
const warmSamples = argument("--warm-samples", 30);
const coldSamples = argument("--cold-samples", 15);
const warmup = argument("--warmup", 3);
const dist = process.argv.includes("--dist");
const p95Method = "nearest-rank: ceil(0.95*n)-1 after ascending sort";

function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  const index = Math.max(0, Math.ceil(0.95 * samples.length) - 1);
  return { samples: samples.map((value) => Number(value.toFixed(3))), p95_ms: Number(sorted[index].toFixed(3)) };
}

function elapsed(operation) {
  const start = performance.now();
  return Promise.resolve(operation()).then(() => performance.now() - start);
}

const nodes = Array.from({ length: 80 }, (_, index) => `n${index}`);
const graph = {
  nodes,
  edges: nodes.slice(1).map((to, index) => ({ from: nodes[index], to })),
};
const nodeLayers = Object.fromEntries(nodes.map((node, index) => [node, index < 20 ? "L0" : index < 55 ? "L1" : "L2"]));
const allowedDependencies = { L0: ["L0"], L1: ["L0", "L1"], L2: ["L0", "L1", "L2"] };
const gateway = { entries: ["n0"], sinks: ["n79"], authorizedNodes: [] };
async function formalProbe() {
  findGatewayBypass(graph, gateway);
  findLayerViolation(graph, { nodeLayers, allowedDependencies });
}
for (let index = 0; index < warmup; index += 1) await formalProbe();
const formal = [];
for (let index = 0; index < formalSamples; index += 1) formal.push(await elapsed(formalProbe));

const repo = createSelfTestRepo(false);
let warm;
try {
  repo.write("src/feature.ts", "export const value = 1;\n");
  const target = repo.commit("feature");
  const inspected = inspectSnapshot({
    cwd: repo.cwd,
    configBaseOid: repo.base,
    baseOid: repo.base,
    targetKind: "commit",
    targetOid: target,
  });
  if (!inspected.ok) throw new Error("performance fixture snapshot failed");
  const request = {
    cwd: repo.cwd,
    snapshot: inspected.snapshot,
    config: inspected.config,
    targetOid: target,
    capturedAt: "2026-12-29T00:00:00Z",
  };
  const verify = () => verifySnapshot(request);
  await verify();
  for (let index = 0; index < warmup; index += 1) await verify();
  warm = [];
  for (let index = 0; index < warmSamples; index += 1) warm.push(await elapsed(verify));
} finally {
  repo.cleanup();
}

const cwd = mkdtempSync(resolve(tmpdir(), "seg-cold-bench-"));
const cli = dist
  ? [resolve(root, "packages/surfaces/dist/cli/seg.js")]
  : [
      resolve(root, "node_modules/tsx/dist/cli.mjs"),
      "--conditions", "development",
      resolve(root, "packages/surfaces/src/cli/seg.ts"),
    ];
const coldCommand = dist ? process.execPath : process.execPath;
try {
  for (let index = 0; index < warmup; index += 1) {
    const result = spawnSync(coldCommand, [...cli, "preflight", "--intent", "benchmark"], { cwd });
    if (result.status !== 0) throw new Error(`cold CLI warmup failed: ${result.stderr}`);
  }
  const cold = [];
  for (let index = 0; index < coldSamples; index += 1) {
    const start = performance.now();
    const result = spawnSync(coldCommand, [...cli, "preflight", "--intent", "benchmark"], { cwd });
    cold.push(performance.now() - start);
    if (result.status !== 0) throw new Error(`cold CLI failed: ${result.stderr}`);
  }
  const metrics = {
    formal_p95_ms: summarize(formal),
    warm_incremental_p95_ms: summarize(warm),
    cold_cli_p95_ms: summarize(cold),
  };
  const thresholds = { formal_p95_ms: 50, warm_incremental_p95_ms: 500, cold_cli_p95_ms: 3000 };
  const passed = metrics.formal_p95_ms.p95_ms <= 50
    && metrics.warm_incremental_p95_ms.p95_ms <= 500
    && metrics.cold_cli_p95_ms.p95_ms <= 3000;
  process.stdout.write(`${JSON.stringify({
    schema_version: "seg_m0_performance_v1",
    status: passed ? "PASS" : "FAIL",
    p95_method: p95Method,
    environment: { node: process.version, platform: process.platform, arch: process.arch, ci: Boolean(process.env.CI), cli: dist ? "dist" : "source_tsx" },
    sample_counts: { formal: formalSamples, warm_incremental: warmSamples, cold_cli: coldSamples, warmup_each: warmup },
    thresholds,
    metrics,
  }, null, 2)}\n`);
  if (!passed) process.exitCode = 1;
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
