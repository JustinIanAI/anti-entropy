import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { resolveHeadOid, runGit } from "@seg/infra";
import { stableStringify } from "@seg/core/serialization";
import type { ParsedCli } from "./cli-options.js";
import { UsageError } from "./cli-options.js";

const PROJECT_ID = /^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?)$/i;
const NEXT_STEP = "Commit the .seg files, then run `seg check --target worktree`.";

function validProjectId(value: string): boolean {
  return PROJECT_ID.test(value);
}

function inferProjectId(root: string, explicit: string | undefined): string {
  const requested = explicit?.trim();
  if (requested) {
    if (!validProjectId(requested)) {
      throw new UsageError(`invalid project id: ${requested}; use a package-style owner/name id`);
    }
    return requested;
  }

  const packagePath = join(root, "package.json");
  if (existsSync(packagePath)) {
    let document: unknown;
    try {
      document = JSON.parse(readFileSync(packagePath, "utf8"));
    } catch {
      throw new UsageError("invalid package.json; pass --project-id explicitly");
    }
    const name = typeof document === "object" && document !== null
      ? (document as { name?: unknown }).name
      : undefined;
    if (typeof name === "string" && name.trim()) {
      if (!validProjectId(name)) {
        throw new UsageError(`invalid project id from package.json: ${name}; pass --project-id explicitly`);
      }
      return name;
    }
  }

  const inferred = basename(root);
  if (!validProjectId(inferred)) {
    throw new UsageError(`cannot infer a valid project id from directory ${inferred}; pass --project-id`);
  }
  return inferred;
}

export function runInitCommand(parsed: ParsedCli): number {
  const cwd = resolve(parsed.values.cwd ?? process.cwd());
  const format = parsed.values.format;
  if (format !== "json" && format !== "markdown") {
    throw new UsageError("seg init supports --format json|markdown");
  }

  let root: string;
  try {
    root = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  } catch {
    process.stderr.write("seg init requires a Git worktree\n");
    return 1;
  }

  try {
    const projectId = inferProjectId(root, parsed.values["project-id"]);
    const segDirectory = join(root, ".seg");
    try {
      if (lstatSync(segDirectory).isSymbolicLink()) {
        process.stderr.write("refusing to initialize through symlink: .seg\n");
        return 1;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    const targets = [".seg/architecture.yaml", ".seg/review.yaml"] as const;
    const existing: string[] = [];
    for (const path of targets) {
      try {
        lstatSync(join(root, path));
        existing.push(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (existing.length > 0) {
      process.stderr.write(`refusing to overwrite existing files: ${existing.join(", ")}\n`);
      return 1;
    }

    mkdirSync(segDirectory, { recursive: true });
    const contents = {
      ".seg/architecture.yaml": `schema_version: seg_architecture_v1
project:
  id: ${JSON.stringify(projectId)}
layers: []
`,
      ".seg/review.yaml": `schema_version: seg_review_v1
comment:
  include_shadow_preview: true
`,
    } as const;
    for (const path of targets) {
      writeFileSync(join(root, path), contents[path], { flag: "wx" });
    }

    let configBaseOid: string | null = null;
    try {
      configBaseOid = resolveHeadOid(root);
    } catch {
      // An unborn branch is valid for init; the first commit establishes the baseline.
    }
    const result = {
      schema_version: "seg_init_result_v1",
      project_id: projectId,
      created: [...targets],
      config_base_oid: configBaseOid,
      review: { include_shadow_preview: true },
      notice: "layers: [] means no architecture layers are declared; architecture coverage remains not_measured. Uncommitted .seg changes are not trusted until committed.",
      next_step: configBaseOid
        ? NEXT_STEP
        : "Create an initial Git commit containing .seg, then run `seg check --target worktree`.",
    };
    if (format === "markdown") {
      process.stdout.write([
        `# SEG initialized for ${projectId}`,
        "",
        ...targets.map((path) => `- created \`${path}\``),
        `- config baseline: ${configBaseOid ?? "unborn HEAD; create an initial commit"}`,
        "",
        result.notice,
        "",
        result.next_step,
        "",
      ].join("\n"));
    } else {
      process.stdout.write(`${stableStringify(result)}\n`);
    }
    return 0;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    process.stderr.write(`seg init failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
