import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { analyzeQueueEvidence, analyzeQueueSequence } from "@seg/app";

const sampleCount = 80;
const warmupCount = 10;
const changes = Array.from({ length: 50 }, (_, index) => {
  const group = index % 5;
  const topic = `synthetic-topic-${index % 6}`;
  return {
    id: `synthetic-${index}`,
    source_kind: "local_worktree",
    target_content_oid: String(index + 1).padStart(40, "0"),
    role: index % 5 === 0 ? "independent" : "point_fix",
    health: "unknown",
    files: [`src/shared-${group}.ts`, `src/module-${index % 10}/change-${index}.ts`],
    symbols: [`sharedSymbol${index % 4}`],
    topics: [topic],
    depends_on: index > 0 && index % 7 === 0 ? [`synthetic-${index - 1}`] : [],
    hunks: [{
      path: `src/shared-${group}.ts`,
      start: (index % 8) * 4 + 1,
      end: (index % 8) * 4 + 3,
      symbols: [`sharedSymbol${index % 4}`],
      topics: [topic],
      depends_on: index > 0 && index % 7 === 0 ? [`synthetic-${index - 1}`] : [],
    }],
  };
});
const edges = Array.from({ length: 7 }, (_, index) => ({
  from: `synthetic-${(index + 1) * 7}`,
  to: `synthetic-${(index + 1) * 7 - 1}`,
  kind: "depends_on",
  refs: [`synthetic:dependency:${index}`],
}));

function runOnce() {
  const graphStart = performance.now();
  const graph = analyzeQueueEvidence({ changes, edges });
  const graphMs = performance.now() - graphStart;
  const sequenceStart = performance.now();
  const sequence = analyzeQueueSequence(graph.changes, graph.edges, graph.relationships);
  const sequenceMs = performance.now() - sequenceStart;
  return { graphMs, sequenceMs, totalMs: graphMs + sequenceMs, sequence: sequence.sequence };
}

for (let index = 0; index < warmupCount; index += 1) runOnce();
const samples = [];
for (let index = 0; index < sampleCount; index += 1) {
  const result = runOnce();
  samples.push({ sample: index + 1, graph_ms: result.graphMs, sequence_ms: result.sequenceMs, total_ms: result.totalMs });
}
function values(key) {
  return samples.map((sample) => sample[key]).sort((left, right) => left - right);
}
function summary(key) {
  const sorted = values(key);
  return {
    min_ms: sorted[0],
    median_ms: sorted[Math.floor(sorted.length * 0.5)],
    p95_ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max_ms: sorted.at(-1),
  };
}
const last = runOnce();
const output = {
  schema_version: "seg_queue_performance_v1",
  dataset: "explicitly_synthetic_50_changes_not_real_prs",
  real_pr_sample_count: 0,
  changes: changes.length,
  explicit_edges: edges.length,
  sample_count: sampleCount,
  warmup_count: warmupCount,
  application_cache: "none_for_queue_graph_or_sequence; measured JIT-warm deterministic functions",
  budget_p95_ms: 3000,
  graph: summary("graph_ms"),
  sequence: summary("sequence_ms"),
  total: summary("total_ms"),
  deterministic_sequence: last.sequence.length === 50 && new Set(last.sequence).size === 50,
  raw_samples_ms: samples,
};
const outputIndex = process.argv.indexOf("--output");
if (outputIndex >= 0) {
  const path = process.argv[outputIndex + 1];
  if (!path) throw new Error("--output requires a path");
  writeFileSync(path, `${JSON.stringify(output, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify({ ...output, raw_samples_ms: undefined }, null, 2)}\n`);
if (output.graph.p95_ms > 3000 || output.sequence.p95_ms > 3000 || !output.deterministic_sequence) {
  process.exitCode = 1;
}
