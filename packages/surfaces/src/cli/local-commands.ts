import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { InputError } from "@seg/app/errors";
import type { LocalQueueInput, QueueView } from "@seg/app/queue-contracts";
import { stableStringify } from "@seg/core/serialization";
import type { SourceCollection } from "@seg/infra";
import type { ParsedCli } from "./cli-options.js";
import { UsageError } from "./cli-options.js";

function readInput(cwd: string, input: string): string {
  if (input === "-") return readFileSync(0, "utf8");
  return readFileSync(isAbsolute(input) ? input : resolve(cwd, input), "utf8");
}

export function readJson(cwd: string, input: string): unknown {
  try {
    return JSON.parse(readInput(cwd, input));
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("invalid_local_json", error instanceof Error ? error.message : String(error));
  }
}

export async function runReviewLens(parsed: ParsedCli): Promise<number> {
  const values = parsed.values;
  if (!values.pr) throw new UsageError("review-lens requires --pr");
  const pr = Number(values.pr);
  if (!Number.isInteger(pr) || pr <= 0) throw new UsageError("--pr must be a positive integer");
  if (!values.input) {
    const { runPullRequestReview } = await import("./review-pr-command.js");
    return runPullRequestReview(parsed, pr);
  }
  const { parseLocalReviewInput, projectReviewComment } = await import("@seg/app");
  const cwd = values.cwd ?? process.cwd();
  const report = parseLocalReviewInput(readInput(cwd, values.input));
  const projection = projectReviewComment(report, 3, { includeShadowPreview: values.trial === true });
  if (values.format === "markdown-comment") {
    process.stdout.write(`${projection.markdown}\n`);
    return 0;
  }
  if (values.format !== "json") throw new InputError("unsupported_format", "use json or markdown-comment");
  process.stdout.write(`${stableStringify({
    schema_version: "seg_review_lens_v1",
    pr_number: pr,
    analysis_status: report.analysis_status,
    report,
    review_comment: projection,
    ...projection,
  })}\n`);
  return 0;
}

export function readQueueInput(cwd: string, input: string): LocalQueueInput {
  const parsedInput = readJson(cwd, input);
  if (Array.isArray(parsedInput)) return { changes: parsedInput as NonNullable<LocalQueueInput["changes"]> };
  if (parsedInput && typeof parsedInput === "object") return parsedInput as LocalQueueInput;
  throw new InputError("invalid_queue", "queue input must be an object or change array");
}

export async function inspectQueueFromSources(options: {
  cwd: string;
  values: ParsedCli["values"];
  data?: LocalQueueInput;
  asOf: string;
}): Promise<QueueView> {
  const { cwd, values, data, asOf } = options;
  const { inspectLocalQueue } = await import("@seg/app/queue");
  if (values.github || values.worktrees) {
    const { combineSourceCollections } = await import("@seg/app/queue-sources");
    const collections: SourceCollection[] = [];
    if (values.github) {
      const repository = values.repo ?? values.repository ?? process.env.GITHUB_REPOSITORY;
      if (!repository || !/^[^/\s]+\/[^/\s]+$/.test(repository)) {
        throw new InputError("repo_required", "--github requires --repo <owner/name>");
      }
      const { createGitGitHubEtagCache, fetchOpenPullRequests } = await import("@seg/infra");
      collections.push(await fetchOpenPullRequests({
        repository,
        asOf,
        cache: createGitGitHubEtagCache(cwd),
        ...(values["github-api"] ? { apiBaseUrl: values["github-api"] } : {}),
      }));
    }
    if (values.worktrees) {
      const { inspectWorktrees } = await import("@seg/infra");
      const inventory = inspectWorktrees({ cwd, asOf });
      collections.push(values.github ? inventory : { ...inventory, missing: [...inventory.missing, "open_pr_queue"] });
    }
    return inspectLocalQueue({
      ...(data ? { data } : {}),
      collection: combineSourceCollections(asOf, collections),
      asOf,
    });
  }
  return inspectLocalQueue({ ...(data ? { data } : {}), asOf });
}

export async function runQueueInspect(parsed: ParsedCli): Promise<number> {
  if (parsed.positionals[1] !== "inspect") throw new UsageError("queue requires inspect");
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();
  const data = values.input ? readQueueInput(cwd, values.input) : undefined;
  const asOf = values["as-of"] ?? data?.as_of ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(asOf))) throw new InputError("invalid_as_of", "as_of must be an RFC3339 timestamp");
  const queue = await inspectQueueFromSources({ cwd, values, data, asOf });
  process.stdout.write(`${stableStringify(queue)}\n`);
  return values["strict-self-check"] && (queue.errors?.length ?? 0) > 0 ? 1 : 0;
}

export async function runDigestBuild(parsed: ParsedCli): Promise<number> {
  if (parsed.positionals[1] !== "build") throw new UsageError("digest requires build");
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();
  if (values.format !== "json" && values.format !== "markdown") {
    throw new InputError("unsupported_format", "use json or markdown");
  }
  const rawInput = values.input ? readJson(cwd, values.input) : undefined;
  let emptyDigest: { markdown: string } | undefined;
  const hasEntries = Array.isArray(rawInput)
    || Boolean(rawInput && typeof rawInput === "object"
      && Object.prototype.hasOwnProperty.call(rawInput, "entries"));
  if (!hasEntries) {
    const { buildEmptyDigest, inspectLocalQueue } = await import("@seg/app/queue");
    const queue = inspectLocalQueue(values.input ? { data: rawInput as LocalQueueInput } : {});
    if (queue.changes.length === 0) emptyDigest = buildEmptyDigest(queue);
  }

  let minOccurrences: number | undefined;
  if (values["min-occurrences"] !== undefined) {
    minOccurrences = Number(values["min-occurrences"]);
    if (!Number.isInteger(minOccurrences) || minOccurrences < 1) {
      throw new UsageError("--min-occurrences must be an integer >= 1");
    }
  }
  const { buildConvergenceDigest } = await import("@seg/app");
  try {
    const digest = buildConvergenceDigest(emptyDigest ? { changes: [] } : rawInput ?? {}, {
      asOf: values["as-of"],
      since: values.since,
      minOccurrences,
    });
    if (emptyDigest) {
      process.stdout.write(values.format === "markdown" ? emptyDigest.markdown : `${stableStringify(emptyDigest)}\n`);
      return 0;
    }
    process.stdout.write(values.format === "markdown" ? digest.markdown : `${stableStringify(digest)}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    const strict = values.strict || values["strict-self-check"];
    const output = {
      schema_version: "seg_convergence_digest_v1",
      status: "input_error",
      analysis_status: "input_error",
      reason: error.code,
      error: { code: error.code, message: error.message },
    };
    process.stdout.write(`${stableStringify(output)}\n`);
    return strict ? 1 : 0;
  }
}
