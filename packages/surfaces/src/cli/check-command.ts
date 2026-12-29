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

export async function runCheckCommand(
  command: "check" | "preflight",
  parsed: ParsedCli,
): Promise<number> {
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();
  const hasSnapshotAnchor = Boolean(
    values["base-oid"] || values.base || values["target-oid"] || values.pr || values["remote-pr-head"],
  );
  if (command === "preflight" && !hasSnapshotAnchor && !values.target) {
    const { runPreflightCommand } = await import("./preflight-command.js");
    return runPreflightCommand(parsed);
  }

  const { analyzeDiff, inspectSnapshot, verifySnapshot } = await import("@seg/app");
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
  if (result.ok && command === "preflight") {
    if (!result.snapshot.diff_base_oid || !result.snapshot.target_content_oid) {
      throw new Error("valid snapshot is missing immutable diff OIDs");
    }
    const analysis = analyzeDiff({
      cwd,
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
    const receipt = values["native-receipt"] ? (await import("@seg/infra")).probeNativeReceipt({
      cwd,
      receiptPath: values["native-receipt"],
      expectedDiffHash: values["receipt-diff-hash"],
      expected: {
        baseOid: result.snapshot.diff_base_oid ?? undefined,
        headOid: values["expected-head"] ?? values["remote-pr-head"] ?? values["remote-head"] ?? values["target-oid"],
        targetContentOid: result.snapshot.target_content_oid ?? undefined,
      },
    }) : undefined;
    const report = await verifySnapshot({
      cwd,
      snapshot: result.snapshot,
      config: result.config,
      targetOid: result.snapshot.target_content_oid!,
      capturedAt: values["captured-at"],
      levelB: values["level-b"] === true || values["lang-level-b"] === true,
      ...(receipt ? {
        completeness: {
          open_pr_queue: "unavailable" as const,
          native_receipts: receipt.status,
          not_measured: receipt.status === "consumed" ? [] : [`native_receipt:${receipt.reason}`],
        },
      } : {}),
    });
    process.stdout.write(`${stableStringify(report)}\n`);
    const internalError = report.detector_errors.length > 0;
    return values["strict-self-check"]
      && (report.analysis_status === "input_error" || internalError) ? 1 : 0;
  }
  process.stdout.write(`${stableStringify(result.report)}\n`);
  return values["strict-self-check"] ? 1 : 0;
}
