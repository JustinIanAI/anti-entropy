import type { SnapshotRequest } from "@seg/app";
import { stableStringify } from "@seg/core/serialization";
import type { ParsedCli } from "./cli-options.js";
import { UsageError } from "./cli-options.js";

function targetKind(value: string | undefined, hasPr: boolean): SnapshotRequest["targetKind"] {
  const requested = value ?? (hasPr ? "remote_pr_head" : "head");
  if (requested === "head" || requested === "commit") return "commit";
  if (requested === "staged" || requested === "worktree") return requested;
  if (requested === "remote" || requested === "remote_pr_head") return "remote_pr_head";
  throw new UsageError(`unsupported --target: ${requested}`);
}

export async function runCheckCommand(parsed: ParsedCli): Promise<number> {
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();

  const { inspectSnapshot, verifySnapshot } = await import("@seg/app");
  const result = inspectSnapshot({
    cwd,
    repository: values.repository ?? values.repo,
    configBaseOid: values["config-base"],
    baseOid: values["base-oid"] ?? values.base,
    targetKind: targetKind(values.target, values.pr !== undefined),
    targetOid: values["target-oid"],
    expectedHeadOid: values["expected-head"],
    remotePrHeadOid: values["remote-pr-head"] ?? values["remote-head"],
    prNumber: values.pr === undefined ? undefined : Number(values.pr),
    remote: values.remote,
    capturedAt: values["captured-at"],
    goal: values.goal,
    intent: values.intent,
  });
  if (result.ok) {
    const report = await verifySnapshot({
      cwd,
      snapshot: result.snapshot,
      config: result.config,
      targetOid: result.snapshot.target_content_oid!,
      capturedAt: values["captured-at"],
      levelB: values["level-b"] === true || values["lang-level-b"] === true,
    });
    process.stdout.write(`${stableStringify(report)}\n`);
    const internalError = report.detector_errors.length > 0;
    return values["strict-self-check"]
      && (report.analysis_status === "input_error" || internalError) ? 1 : 0;
  }
  process.stdout.write(`${stableStringify(result.report)}\n`);
  return values["strict-self-check"] ? 1 : 0;
}
