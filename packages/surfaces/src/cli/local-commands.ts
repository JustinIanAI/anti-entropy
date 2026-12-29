import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  buildEmptyDigest,
  inspectLocalQueue,
  parseLocalReviewInput,
  projectReviewComment,
  type LocalQueueInput,
} from "@seg/app";
import { InputError } from "@seg/app";
import { stableStringify } from "@seg/core";
import type { ParsedCli } from "./cli-options.js";
import { UsageError } from "./cli-options.js";

function readInput(cwd: string, input: string): string {
  if (input === "-") return readFileSync(0, "utf8");
  return readFileSync(isAbsolute(input) ? input : resolve(cwd, input), "utf8");
}

function readJson(cwd: string, input: string): unknown {
  try {
    return JSON.parse(readInput(cwd, input));
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("invalid_local_json", error instanceof Error ? error.message : String(error));
  }
}

export function runReviewLens(parsed: ParsedCli): number {
  const values = parsed.values;
  if (!values.pr || !values.input) throw new UsageError("review-lens requires --pr and --input");
  const pr = Number(values.pr);
  if (!Number.isInteger(pr) || pr <= 0) throw new UsageError("--pr must be a positive integer");
  const cwd = values.cwd ?? process.cwd();
  const report = parseLocalReviewInput(readInput(cwd, values.input));
  const projection = projectReviewComment(report);
  if (values.format === "markdown-comment") {
    process.stdout.write(`${projection.markdown}\n`);
    return 0;
  }
  if (values.format !== "json") throw new InputError("unsupported_format", "use json or markdown-comment");
  process.stdout.write(`${stableStringify({
    schema_version: "seg_review_lens_v1",
    pr_number: pr,
    analysis_status: report.analysis_status,
    ...projection,
  })}\n`);
  return 0;
}

export function runQueueInspect(parsed: ParsedCli): number {
  if (parsed.positionals[1] !== "inspect") throw new UsageError("queue requires inspect");
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();
  let data: LocalQueueInput | undefined;
  if (values.input) {
    const parsedInput = readJson(cwd, values.input);
    if (Array.isArray(parsedInput)) data = { changes: parsedInput as LocalQueueInput["changes"] };
    else if (parsedInput && typeof parsedInput === "object") data = parsedInput as LocalQueueInput;
    else throw new InputError("invalid_queue", "queue input must be an object or change array");
  }
  const queue = inspectLocalQueue({
    ...(data ? { data } : {}),
    ...(values["as-of"] ? { asOf: values["as-of"] } : {}),
  });
  process.stdout.write(`${stableStringify(queue)}\n`);
  return 0;
}

export function runDigestBuild(parsed: ParsedCli): number {
  if (parsed.positionals[1] !== "build") throw new UsageError("digest requires build");
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();
  const queue = inspectLocalQueue(values.input
    ? { data: readJson(cwd, values.input) as LocalQueueInput }
    : {});
  const digest = queue.changes.length === 0
    ? buildEmptyDigest(queue)
    : {
        schema_version: "seg_digest_build_v1" as const,
        status: "unavailable" as const,
        reason: "llm_digest_not_measured",
        queue_snapshot_id: queue.snapshot_id,
        markdown: "## Queue digest\n\nStatus: unavailable (local queue found; semantic digest was not measured).\n",
      };
  if (values.format === "markdown") {
    process.stdout.write(digest.markdown);
    return 0;
  }
  if (values.format !== "json") throw new InputError("unsupported_format", "use json or markdown");
  process.stdout.write(`${stableStringify(digest)}\n`);
  return 0;
}
