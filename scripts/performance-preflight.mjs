import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { PreflightService } from "@seg/app/preflight";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? Number(process.argv[index + 1]) : fallback;
}
const samples = argument("--samples", 80);
const warmup = argument("--warmup", 5);
const maxP95 = argument("--max-p95-ms", 200);
const asOf = "2026-12-29T00:00:00.000Z";
const capabilities = Array.from({ length: 80 }, (_, index) => ({
  id: `synthetic_capability_${index}`,
  status: "active",
  canonical_owner: `@owner-${index % 4}`,
  canonical_paths: [`src/runtime/module-${index}.ts`],
  exported_symbols: [`read_value_${index}`],
}));
const changes = Array.from({ length: 40 }, (_, index) => ({
  id: `synthetic:change-${index}`,
  source_kind: "local_input",
  target_content_oid: `${index + 1}`.repeat(40),
  role: index === 0 ? "foundation" : "point_fix",
  health: index === 0 ? "blocked" : "ready",
  files: [`src/runtime/module-${index % 8}.ts`],
  topics: ["atomic state migration", `module ${index % 8}`],
  symbols: [`src/runtime/module-${index % 8}.ts#read_value_${index % 8}`],
}));
const request = {
  intent: "reuse atomic state migration",
  paths: ["src/runtime/module-0.ts"],
  asOf,
  capabilities,
  queue: { as_of: asOf, coverage: "full", changes },
};

function summarize(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    p50_ms: Number(sorted[Math.floor(sorted.length * 0.5)].toFixed(3)),
    p95_ms: Number(sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)].toFixed(3)),
    max_ms: Number(Math.max(...values).toFixed(3)),
    raw_samples_ms: values.map((value) => Number(value.toFixed(3))),
  };
}

const service = new PreflightService({ now: () => asOf });
for (let index = 0; index < warmup; index += 1) service.inspect(request);
const serviceSamples = [];
for (let index = 0; index < samples; index += 1) {
  const start = performance.now();
  service.inspect(request);
  serviceSamples.push(performance.now() - start);
}
const serviceResult = summarize(serviceSamples);

let cliResult = null;
if (process.argv.includes("--dist")) {
  const directory = mkdtempSync(resolve(tmpdir(), "seg-preflight-bench-"));
  const queuePath = resolve(directory, "queue.json");
  const configPath = resolve(directory, "config.json");
  writeFileSync(queuePath, JSON.stringify(request.queue));
  writeFileSync(configPath, JSON.stringify({
    capabilities: { schema_version: "seg_capabilities_v1", capabilities },
  }));
  const cli = resolve(root, "packages/surfaces/dist/cli/seg.js");
  const args = ["preflight", "--intent", request.intent, "--paths", request.paths.join(","),
    "--queue", queuePath, "--config", configPath, "--as-of", asOf];
  const run = () => {
    const start = performance.now();
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: directory, encoding: "utf8", timeout: 60_000 });
    const elapsed = performance.now() - start;
    if (result.status !== 0) throw new Error(result.stderr || `CLI exited ${result.status}`);
    return elapsed;
  };
  const cliWarmup = Math.max(5, warmup);
  for (let index = 0; index < cliWarmup; index += 1) run();
  const cliSamples = [];
  for (let index = 0; index < samples; index += 1) cliSamples.push(run());
  const cliSummary = summarize(cliSamples);
  cliResult = {
    ...cliSummary,
    sample_count: cliSamples.length,
    warmup_count: cliWarmup,
    measurement: "spawnSync node dist CLI wall time, includes process startup",
    budget_p95_ms: maxP95,
    within_budget: cliSummary.p95_ms <= maxP95,
  };
  rmSync(directory, { recursive: true, force: true });
}

const report = {
  schema_version: "seg_preflight_benchmark_v1",
  synthetic_fixture: { capabilities: capabilities.length, changes: changes.length, note: "No real PR data or network access" },
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  method: "nearest-rank P95; warmup excluded; same process/service instance",
  sample_count: samples,
  service: { ...serviceResult, budget_p95_ms: maxP95, within_budget: serviceResult.p95_ms <= maxP95 },
  dist_cli_process: cliResult,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (!report.service.within_budget || (cliResult && !cliResult.within_budget)) process.exitCode = 1;
