import { describe, expect, it } from "vitest";
import { createTreeSitterAstOracle } from "@seg/infra";
import {
  detectCloneCandidates, inspectLocalQueue, type CloneFunctionEvidence, type QueueChange,
} from "@seg/app";
import {
  architectureReplay, diffReplay, evidence, hasCommit, queueReplay,
  repositoryPath, writeSummary,
} from "./real-pr-replay-support.js";

process.env.GIT_OPTIONAL_LOCKS = "0";
process.env.GIT_TERMINAL_PROMPT = "0";

const enabled = process.env.SEG_RUN_REAL_REPO_TESTS === "1";
const root = process.env.SEG_REFERENCE_REPOS_ROOT;
const summaryPath = process.env.SEG_REAL_REPLAY_SUMMARY;
const requireAllObjects = process.env.SEG_REQUIRE_ALL_FIXED_OBJECTS === "1";

describe.skipIf(!enabled)("opt-in fixed-revision real PR replay", () => {
  it("reports each PR independently and never substitutes a local worktree", async () => {
    if (!root) throw new Error("SEG_REFERENCE_REPOS_ROOT is required when real replay is enabled");
    const oracle = createTreeSitterAstOracle();
    const startedAt = new Date().toISOString();
    const results: Array<Record<string, unknown>> = [];
    const failures: string[] = [];
    const queueChanges = [];
    const cloneChanges: QueueChange[] = [];
    const cloneFunctions: CloneFunctionEvidence[] = [];
    const queuePulls = new Set([12359, 12462, 12343]);
    const cloneCohort = new Set([
      12345, 12346, 12347, 12348, 12349, 12350, 12352, 12353, 12354, 12355,
      12356, 12358, 12360, 12361, 12461, 12465, 12467, 12471, 12472, 12475,
    ]);
    const apiCountPinned = new Set([...cloneCohort, 11602]);
    const architectureExpectations: Record<number, Record<string, unknown>> = {
      62: {
        tree_files: 231,
        scanned_files: 231,
        entrypoints: 31,
        entrypoint_missing: 0,
        declared_bin: 7,
        declared_bin_missing: 0,
        formal_gap: 0,
      },
      83: {
        entrypoint_missing: 3,
        entrypoint_missing_paths: [
          "scripts/goal-harness",
          "scripts/install-local.sh",
          "scripts/macos-dashboard-launchagent.sh",
        ],
        formal_gap: 1,
      },
      131: {
        tree_files: 299,
        scanned_files: 299,
        entrypoints: 37,
        entrypoint_missing: 1,
        entrypoint_missing_paths: [".githooks/pre-commit"],
        declared_bin: 7,
        declared_bin_missing: 0,
        formal_gap: 1,
      },
    };

    for (const repository of evidence.repositories) {
      const cwd = repositoryPath(repository.id, root);
      for (const pull of repository.pull_requests) {
        const key = `${repository.id}#${pull.number}`;
        const result: Record<string, unknown> = { repository: repository.id, pr: pull.number };
        try {
          if (!pull.base_oid || !hasCommit(cwd, pull.head_oid) || !hasCommit(cwd, pull.base_oid)) {
            result.status = "UNAVAILABLE";
            result.reason = "fixed_head_or_base_object_missing";
            if (pull.local_availability !== "missing" || requireAllObjects) failures.push(`${key}:unavailable`);
          } else if (pull.number in architectureExpectations) {
            const metrics = architectureReplay(cwd, pull, oracle);
            Object.assign(result, metrics);
            result.status = "PASS";
            if (metrics.tree_files === 0) failures.push(`${key}:empty_architecture_tree`);
            for (const [metric, expected] of Object.entries(architectureExpectations[pull.number]!)) {
              if (JSON.stringify(metrics[metric]) !== JSON.stringify(expected)) {
                failures.push(`${key}:${metric}_expected_${JSON.stringify(expected)}_actual_${JSON.stringify(metrics[metric])}`);
              }
            }
          } else {
            const replay = await diffReplay(
              cwd, pull, oracle, queuePulls.has(pull.number) || cloneCohort.has(pull.number),
            );
            Object.assign(result, replay.metrics);
            result.status = "PASS";
            if (queuePulls.has(pull.number)) queueChanges.push(replay.change);
            if (cloneCohort.has(pull.number)) {
              cloneChanges.push(replay.change);
              cloneFunctions.push(...replay.cloneFunctions);
              result.clone_functions = replay.cloneFunctions.length;
              if (replay.cloneFunctions.length === 0) failures.push(`${key}:no_changed_ast_functions`);
            }
            if (pull.number === 56 && (!replay.metrics.drift || replay.metrics.commits !== 31)) {
              failures.push(`${key}:expected_severe_scope_drift`);
            }
            if (pull.number === 11639 && (replay.metrics.files as number) === 0) {
              failures.push(`${key}:empty_diff`);
            }
            if (apiCountPinned.has(pull.number) && (replay.metrics.api_file_delta !== 0
              || replay.metrics.api_addition_delta !== 0 || replay.metrics.api_deletion_delta !== 0)) {
              failures.push(`${key}:api_diff_count_mismatch`);
            }
          }
        } catch (error) {
          result.status = "FAIL";
          result.error_name = error instanceof Error ? error.name : "unknown";
          const code = (error as { code?: unknown } | null)?.code;
          if (typeof code === "string") result.error_code = code;
          failures.push(key);
        }
        results.push(result);
      }
    }

    let queue: Record<string, unknown> | undefined;
    try {
      expect(queueChanges).toHaveLength(3);
      queue = queueReplay(queueChanges);
      if (!queue.deterministic || !queue.sequence_deterministic || !queue.direct_edge_present) {
        failures.push("loopx:queue-determinism-or-direct-edge");
      }
    } catch {
      failures.push("loopx:queue");
    }
    let cloneEvidenceSummary: Record<string, unknown> | undefined;
    try {
      const cloneEdges = detectCloneCandidates(cloneFunctions);
      const reordered = detectCloneCandidates([...cloneFunctions].reverse());
      const queueInput = { as_of: startedAt, changes: cloneChanges, clone_functions: cloneFunctions };
      const graph = inspectLocalQueue({ data: queueInput });
      const reorderedGraph = inspectLocalQueue({
        data: {
          ...queueInput,
          changes: [...cloneChanges].reverse(),
          clone_functions: [...cloneFunctions].reverse(),
        },
      });
      const edgesDeterministic = JSON.stringify(cloneEdges) === JSON.stringify(reordered);
      const queueDeterministic = graph.snapshot_id === reorderedGraph.snapshot_id
        && JSON.stringify(graph) === JSON.stringify(reorderedGraph);
      const unavailablePrs = results
        .filter((result) => result.repository === "loopx"
          && cloneCohort.has(result.pr as number) && result.status === "UNAVAILABLE")
        .map((result) => result.pr);
      const coverage = cloneChanges.length === cloneCohort.size ? "complete"
        : cloneChanges.length === 0 ? "unavailable" : "partial";
      if (cloneChanges.length > 0) {
        if (cloneFunctions.length === 0) failures.push("loopx:clone-cohort-no-functions");
        if (cloneEdges.length === 0) failures.push("loopx:clone-cohort-no-candidates");
        if (!edgesDeterministic) failures.push("loopx:clone-edges-order-dependent");
        if (!queueDeterministic) failures.push("loopx:clone-queue-order-dependent");
      }
      const pairSummaries = cloneEdges.map((edge) => ({
        from: edge.from,
        to: edge.to,
        evidence_refs: edge.refs.length,
        max_similarity: Math.max(...edge.refs.map((ref) => Number(/@([0-9.]+)$/.exec(ref)?.[1] ?? 0))),
      }));
      cloneEvidenceSummary = {
        status: coverage,
        expected_prs: cloneCohort.size,
        changes: cloneChanges.length,
        unavailable_prs: unavailablePrs,
        functions: cloneFunctions.length,
        candidate_edges: cloneEdges.length,
        candidate_pr_pairs: new Set(cloneEdges.map((edge) => `${edge.from}\0${edge.to}`)).size,
        prs_with_candidates: new Set(cloneEdges.flatMap((edge) => [edge.from, edge.to])).size,
        edges_deterministic: edgesDeterministic,
        queue_deterministic: queueDeterministic,
        graph_clone_relationships: (graph.relationships ?? [])
          .filter((item) => item.relationship === "clone_candidate").length,
        pairs: pairSummaries,
      };
    } catch {
      failures.push("loopx:cross-pr-clone-candidates");
    }
    const summary = {
      schema_version: "seg_real_pr_replay_summary_v1",
      acquired_at: evidence.acquired_at,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      mode: "opt-in-readonly-fixed-oids",
      ground_truth: "not_inferred_from_review_counts",
      direct_edge: "synthetic_topology_only_not_a_real_pr_dependency_claim",
      rework_accounting: {
        evidence_mode: "historical_fixed_revision_replay",
        actual_rework_avoided: 0,
        live_pilot_net_benefit: "unmeasured",
      },
      fixed_object_coverage: {
        expected: results.length,
        passed: results.filter((result) => result.status === "PASS").length,
        unavailable: results.filter((result) => result.status === "UNAVAILABLE")
          .map((result) => `${result.repository}#${result.pr}`),
        failed: results.filter((result) => result.status === "FAIL").length,
        all_objects_required: requireAllObjects,
      },
      queue,
      clone_cohort: cloneEvidenceSummary,
      results,
      failures,
    };
    writeSummary(summaryPath, summary);
    expect(failures, JSON.stringify(failures)).toEqual([]);
    for (const number of [124, 136]) {
      const result = results.find((item) => item.pr === number);
      if (result?.status === "UNAVAILABLE") {
        expect(result).toMatchObject({ reason: "fixed_head_or_base_object_missing" });
      } else {
        expect(result).toMatchObject({
          status: "PASS", api_file_delta: 0, api_addition_delta: 0, api_deletion_delta: 0,
        });
      }
    }
  }, 600000);
});
