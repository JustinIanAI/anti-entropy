import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");
const cases = [
  {
    id: "Q1",
    title: "input self-defense and staged/remote snapshot binding",
    suites: [
      "tests/integration/git/snapshot-service.test.ts",
      "tests/integration/git/cli-snapshot.test.ts",
      "tests/integration/git/verify-tree-check.test.ts",
      "tests/integration/git/diff-analysis.test.ts",
      "tests/integration/git/real-repo-235.test.ts",
      "tests/integration/git/real-pr-replay.test.ts",
      "tests/contracts/pr-evidence.test.ts",
      "tests/integration/cli/self-test.test.ts",
    ],
    external: ["real #235-class and fixed-PR replay tests are skipped unless SEG_RUN_REAL_REPO_TESTS=1 and SEG_REFERENCE_REPOS_ROOT are explicitly supplied; no fetch, checkout, worktree write or Shadow is performed"],
  },
  {
    id: "Q2",
    title: "preflight and in-flight foundation folding",
    suites: [
      "tests/unit/reasoning/scope-convergence.test.ts",
      "tests/unit/reasoning/root-cause-folder.test.ts",
      "tests/integration/cli/m0-commands.test.ts",
      "tests/unit/preflight/preflight-service.test.ts",
      "tests/unit/preflight/preflight-timeline.test.ts",
      "tests/unit/preflight/preflight-performance.test.ts",
      "tests/integration/cli/t15-preflight.test.ts",
    ],
    external: ["real-time GitHub PR/search foundation matching and historical PR replay are not claimed without original snapshots; T17 live-pr-required remains later"],
  },
  {
    id: "Q3",
    title: "queue identity, native receipts and orthogonal preserve",
    suites: [
      "tests/unit/reasoning/root-cause-folder.test.ts",
      "tests/unit/reasoning/report-integration.test.ts",
      "tests/unit/queue-receipts/github-queue.test.ts",
      "tests/unit/queue-receipts/native-receipts.test.ts",
      "tests/integration/git/worktrees.test.ts",
      "tests/integration/cli/t13-queue-sources.test.ts",
      "tests/integration/git/volatile-completeness-cache.test.ts",
      "tests/unit/queue-graph/queue-graph.test.ts",
      "tests/integration/cli/t14-queue-graph.test.ts",
    ],
    external: ["live GitHub queue evidence and real loopx writer receipt interoperability require external authorization; automated tests use local mocks and synthetic fixtures", "historical PR replay is not claimed without the original PR snapshots"],
  },
  {
    id: "Q4",
    title: "formal counterexamples and deterministic report semantics",
    suites: [
      "tests/unit/formal/solver.test.ts",
      "tests/unit/verify-tree/execution.test.ts",
      "tests/unit/verify-tree/report.test.ts",
      "tests/unit/verify-tree/cache-key.test.ts",
      "tests/integration/git/architecture-analysis.test.ts",
      "tests/integration/git/ast-errors-verify.test.ts",
      "tests/unit/reasoning/obligations-comment.test.ts",
    ],
    external: [],
  },
  {
    id: "Q5",
    title: "five-dimension folding, non-blocking comments and 10KB obligations",
    suites: [
      "tests/unit/reasoning/scope-convergence.test.ts",
      "tests/unit/reasoning/root-cause-folder.test.ts",
      "tests/unit/reasoning/obligations-comment.test.ts",
      "tests/unit/reasoning/report-integration.test.ts",
      "tests/unit/citations/citation-verifier.test.ts",
      "tests/unit/review-lens/markdown-evidence.test.ts",
      "tests/integration/cli/t16-citations-pr-review.test.ts",
      "tests/unit/playbooks/catalog.test.ts",
      "tests/integration/cli/playbook.test.ts",
    ],
    external: ["blind review against real #56/#11639 and GitHub write-back require external authorization; synthetic #56 is not real PR evidence", "the 100% hallucination interception result applies only to the synthetic negative-anchor fixture, not to real LLM output or live GitHub PRs"],
  },
  {
    id: "Q6",
    title: "one-minute demotion, local multi-host assets, hooks and cache reproducibility",
    suites: [
      "tests/unit/cli/cli.test.ts",
      "tests/integration/cli/m0-commands.test.ts",
      "tests/unit/plugins/skills-hooks.test.ts",
      "tests/unit/plugins/m0-delivery.test.ts",
      "tests/unit/verify-tree/cache-key.test.ts",
      "tests/integration/git/l1-ratchet.test.ts",
      "tests/unit/feedback/feedback.test.ts",
      "tests/unit/feedback/promotion-visibility.test.ts",
      "tests/integration/git/rule-retreat.test.ts",
    ],
    external: ["published plugin marketplace installation and external host UI discovery are not measured"],
  },
];

const results = [];
for (const item of cases) {
  const command = "npx";
  const args = ["vitest", "run", "--maxWorkers=2", ...item.suites];
  if (dryRun) {
    results.push({ id: item.id, title: item.title, status: "planned", command: `${command} ${args.join(" ")}`, suites: item.suites });
    continue;
  }
  const execution = spawnSync(command, args, { cwd: root, encoding: "utf8", timeout: 300_000 });
  results.push({
    id: item.id,
    title: item.title,
    status: execution.status === 0 ? "PASS" : "FAIL",
    exit_code: execution.status,
    suites: item.suites,
    failure_tail: execution.status === 0 ? undefined : `${execution.stdout}\n${execution.stderr}`.slice(-6000),
  });
}

const externalEvidence = cases.flatMap((item) => item.external.map((evidence) => ({
  q: item.id,
  status: "blocked",
  reason: evidence,
})));
const output = {
  schema_version: "seg_m0_q_acceptance_v1",
  mode: dryRun ? "dry_run" : "offline_automated",
  results,
  external_evidence: externalEvidence,
};
process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
if (results.some((result) => result.status === "FAIL")) process.exitCode = 1;
