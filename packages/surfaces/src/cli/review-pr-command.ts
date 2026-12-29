import { InputError } from "@seg/app/errors";
import { stableStringify } from "@seg/core/serialization";
import type { ParsedCli } from "./cli-options.js";

function normalizeRepository(value: string): string | undefined {
  const scp = /^[^@]+@[^:]+:(.+)$/.exec(value);
  const https = /^https?:\/\/[^/]+\/(.+)$/.exec(value);
  const repository = scp?.[1] ?? https?.[1] ?? value;
  const normalized = repository.replace(/\.git$/, "").replace(/\/+$/, "");
  return /^[^/\s]+\/[^/\s]+$/.test(normalized) ? normalized : undefined;
}

function resolveRepository(values: ParsedCli["values"], cwd: string, runGit: typeof import("@seg/infra").runGit): string {
  const requested = values.repo ?? values.repository ?? process.env.GITHUB_REPOSITORY;
  if (requested) {
    const repository = normalizeRepository(requested);
    if (!repository) throw new InputError("invalid_repository", "repository must be owner/name");
    return repository;
  }
  try {
    const repository = normalizeRepository(runGit(cwd, ["remote", "get-url", "origin"]));
    if (repository) return repository;
  } catch {
    // The explicit error below is the only CLI fallback.
  }
  throw new InputError("repo_required", "review-lens --pr requires --repo owner/name or an origin remote");
}

export async function runPullRequestReview(parsed: ParsedCli, pr: number): Promise<number> {
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();
  const infra = await import("@seg/infra");
  const repository = resolveRepository(values, cwd, infra.runGit);
  const options = {
    repository,
    prNumber: pr,
    ...(values["github-token"] ? { token: values["github-token"] } : {}),
    ...(values["github-api"] ? { apiBaseUrl: values["github-api"] } : {}),
  };
  const readPull = async () => {
    try {
      return await infra.fetchPullRequest(options);
    } catch (error) {
      if (error instanceof infra.GitHubPullRequestError) {
        throw new InputError(error.code, error.message);
      }
      throw error;
    }
  };
  const pull = await readPull();
  const { inspectSnapshot, verifySnapshot, projectReviewComment } = await import("@seg/app");
  const inspected = inspectSnapshot({
    cwd,
    repository,
    configBaseOid: values["config-base"] ?? pull.base_oid,
    baseOid: values["base-oid"] ?? values.base ?? pull.base_oid,
    targetKind: "remote_pr_head",
    targetOid: pull.head_oid,
    expectedHeadOid: pull.head_oid,
    remotePrHeadOid: pull.head_oid,
    prNumber: pr,
    remote: values.remote,
    capturedAt: pull.as_of,
    ...(values.goal ? { goal: values.goal } : {}),
  });
  if (!inspected.ok) {
    const problem = inspected.problems[0];
    const code = problem?.code === "unresolved_target_content_oid"
      ? "pr_head_object_unavailable"
      : problem?.code ?? "snapshot_binding_failed";
    throw new InputError(
      code,
      inspected.problems.map((item) => `${item.code}: ${item.message}`).join("; "),
    );
  }

  const report = await verifySnapshot({
    cwd,
    snapshot: inspected.snapshot,
    config: inspected.config,
    targetOid: pull.head_oid,
    capturedAt: pull.as_of,
    asOf: pull.as_of,
    useCache: false,
    mode: "advisory_review",
    completeness: {
      open_pr_queue: "unavailable",
      not_measured: ["open_pr_queue:not_collected_for_single_pr_review"],
    },
  });
  const confirmation = await readPull();
  if (confirmation.head_oid !== pull.head_oid) {
    throw new InputError(
      "pr_head_drift",
      `PR #${pr} head changed from ${pull.head_oid} to ${confirmation.head_oid} during analysis; no local fallback was used`,
    );
  }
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
    pull_request: pull,
    report,
    review_comment: projection,
    ...projection,
  })}\n`);
  return 0;
}
