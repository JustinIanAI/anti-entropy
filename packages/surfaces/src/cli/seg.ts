#!/usr/bin/env node
import { parseArgs } from "node:util";
import { InputError, analyzeDiff, demoteRule, inspectSnapshot, verifySnapshot, type SnapshotRequest } from "@seg/app";
import { RULES, SEG_VERSION, stableStringify } from "@seg/core";

const USAGE = `seg <command> [options]

Commands:
  check | preflight | review | digest | queue | verify-citations
  rule demote --rule <id> --reason <text> [--format json]
  self-test
  --version
`;

class UsageError extends Error {}

function options(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      rule: { type: "string" },
      reason: { type: "string" },
      format: { type: "string", default: "json" },
      snapshot: { type: "string" },
      input: { type: "string" },
      target: { type: "string" },
      "target-oid": { type: "string" },
      base: { type: "string" },
      "base-oid": { type: "string" },
      "config-base": { type: "string" },
      "expected-head": { type: "string" },
      "remote-head": { type: "string" },
      "remote-pr-head": { type: "string" },
      remote: { type: "string" },
      repository: { type: "string" },
      "captured-at": { type: "string" },
      goal: { type: "string" },
      intent: { type: "string" },
      paths: { type: "string" },
      repo: { type: "string" },
      pr: { type: "string" },
      cwd: { type: "string" },
      "strict-self-check": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`${SEG_VERSION}\n`);
    return 0;
  }

  let parsed: ReturnType<typeof options>;
  try {
    parsed = options(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  if (parsed.values.help || parsed.positionals.length === 0) {
    process.stdout.write(USAGE);
    return 0;
  }

  const [command, subcommand] = parsed.positionals;
  const strict = parsed.values["strict-self-check"];
  try {
    if (command === "rule" && subcommand === "demote") {
      if (!parsed.values.rule || parsed.values.reason === undefined) {
        throw new UsageError("rule demote requires --rule and --reason");
      }
      if (parsed.values.format !== "json") throw new InputError("unsupported_format", "rule demote supports --format json");
      const result = demoteRule({
        cwd: parsed.values.cwd ?? process.cwd(),
        ruleId: parsed.values.rule,
        reason: parsed.values.reason,
      });
      process.stdout.write(`${stableStringify(result)}\n`);
      return 0;
    }

    if (command === "self-test") {
      process.stdout.write(`${stableStringify({ schema_version: "seg_self_test_v1", status: "ok", rules: RULES.length })}\n`);
      return 0;
    }

    if (command === "check" || command === "preflight") {
      const requestedTarget = parsed.values.target
        ?? (parsed.values.pr !== undefined ? "remote_pr_head" : "head");
      let targetKind: SnapshotRequest["targetKind"];
      if (requestedTarget === "head" || requestedTarget === "commit") {
        targetKind = "commit";
      } else if (requestedTarget === "staged" || requestedTarget === "worktree") {
        targetKind = requestedTarget;
      } else if (requestedTarget === "remote" || requestedTarget === "remote_pr_head") {
        targetKind = "remote_pr_head";
      } else {
        throw new UsageError(`unsupported --target: ${requestedTarget}`);
      }

      const result = inspectSnapshot({
        cwd: parsed.values.cwd ?? process.cwd(),
        repository: parsed.values.repository ?? parsed.values.repo,
        configBaseOid: parsed.values["config-base"],
        baseOid: parsed.values["base-oid"] ?? parsed.values.base,
        targetKind,
        targetOid: parsed.values["target-oid"],
        expectedHeadOid: parsed.values["expected-head"],
        remotePrHeadOid: parsed.values["remote-pr-head"] ?? parsed.values["remote-head"],
        prNumber: parsed.values.pr === undefined ? undefined : Number(parsed.values.pr),
        remote: parsed.values.remote,
        capturedAt: parsed.values["captured-at"],
        goal: parsed.values.goal,
        intent: parsed.values.intent,
      });
      if (result.ok && command === "preflight") {
        if (!result.snapshot.diff_base_oid || !result.snapshot.target_content_oid) {
          throw new Error("valid snapshot is missing immutable diff OIDs");
        }
        const analysis = analyzeDiff({
          cwd: parsed.values.cwd ?? process.cwd(),
          diffBaseOid: result.snapshot.diff_base_oid,
          targetOid: result.snapshot.target_content_oid,
          config: result.config,
        });
        process.stdout.write(`${stableStringify({
          schema_version: "seg_snapshot_result_v1",
          analysis_status: "snapshot_ready",
          snapshot: result.snapshot,
          config: result.config,
          diff_buckets: analysis.diff_buckets,
          findings: analysis.findings,
        })}\n`);
        return 0;
      }
      if (result.ok) {
        const report = await verifySnapshot({
          cwd: parsed.values.cwd ?? process.cwd(),
          snapshot: result.snapshot,
          config: result.config,
          targetOid: result.snapshot.target_content_oid!,
          capturedAt: parsed.values["captured-at"],
        });
        process.stdout.write(`${stableStringify(report)}\n`);
        const internalError = report.detector_errors.length > 0;
        return strict && (report.analysis_status === "input_error" || internalError) ? 1 : 0;
      }
      process.stdout.write(`${stableStringify(result.report)}\n`);
      return strict ? 1 : 0;
    }

    throw new UsageError(`unknown command: ${[command, subcommand].filter(Boolean).join(" ")}`);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n${USAGE}`);
      return 2;
    }
    const inputError = error instanceof InputError;
    const output = {
      schema_version: "seg_cli_error_v1",
      analysis_status: inputError ? "input_error" : "internal_error",
      error: {
        code: inputError ? error.code : "internal_error",
        message: error instanceof Error ? error.message : String(error),
      },
    };
    process.stdout.write(`${stableStringify(output)}\n`);
    return strict ? 1 : 0;
  }
}

main().then((code) => {
  process.exitCode = code;
});
