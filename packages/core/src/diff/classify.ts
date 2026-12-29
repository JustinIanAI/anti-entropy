import {
  createEmptyDiffBuckets,
  type DiffBucketName,
  type DiffBuckets,
  type DiffFile,
} from "./numstat.js";

export interface ClassifyOptions {
  behavioralGlobs?: readonly string[];
  mechanicalCallerGlobs?: readonly string[];
}

const DEFAULT_BEHAVIORAL_GLOBS = [
  "AGENTS.md",
  "**/AGENTS.md",
  "CLAUDE.md",
  "**/CLAUDE.md",
  "SKILL.md",
  "**/SKILL.md",
  ".github/workflows/**",
  ".gitlab-ci.yml",
  ".seg/**",
];

function escapeRegex(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

export function matchGlob(path: string, pattern: string): boolean {
  const normalized = path.replace(/^\.\//, "");
  const glob = pattern.replace(/^\.\//, "");
  let source = "^";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    if (char === "*") {
      if (glob[index + 1] === "*") {
        while (glob[index + 1] === "*") index += 1;
        if (glob[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += escapeRegex(char);
    }
  }
  return new RegExp(`${source}$`).test(normalized);
}

function matchesAny(path: string, globs: readonly string[]): boolean {
  return globs.some((glob) => matchGlob(path, glob));
}

function isTestPath(path: string): boolean {
  const segments = path.split("/");
  const directory = segments.slice(0, -1);
  const base = segments.at(-1) ?? path;
  if (directory.some((part) => ["test", "tests", "__tests__", "__fixtures__", "fixtures"].includes(part))) {
    return true;
  }
  return /(?:^|\.)(?:test|spec)\.[^.]+$/.test(base)
    || /_test\.[^.]+$/.test(base)
    || /^test_[^/]*\.py$/.test(base)
    || base === "conftest.py";
}

function isSpecDocsLocation(path: string): boolean {
  return path.split("/").slice(0, -1)
    .some((part) => ["docs", "doc", "spec", "specs", "adr", "rfcs"].includes(part));
}

function isStandaloneDocumentation(path: string): boolean {
  const base = path.split("/").at(-1) ?? path;
  return /^README(?:\.[^.]+)?$/i.test(base)
    || /^CHANGELOG(?:\.[^.]+)?$/i.test(base)
    || /\.(?:md|mdx|rst)$/i.test(base);
}

export function classifyDiffPath(path: string, options: ClassifyOptions = {}): DiffBucketName {
  if (isTestPath(path)) return "test_code";
  if (isSpecDocsLocation(path)) return "spec_docs";
  if (matchesAny(path, options.behavioralGlobs ?? DEFAULT_BEHAVIORAL_GLOBS)) {
    return "behavioral_prose";
  }
  if (isStandaloneDocumentation(path)) return "spec_docs";
  if (options.mechanicalCallerGlobs && matchesAny(path, options.mechanicalCallerGlobs)) {
    return "mechanical_caller_migration";
  }
  return "production_code";
}

export function summarizeDiff(files: readonly DiffFile[], options: ClassifyOptions = {}): DiffBuckets {
  const buckets = createEmptyDiffBuckets();
  for (const file of files) {
    const name = classifyDiffPath(file.path, options);
    const bucket = buckets[name];
    bucket.files += 1;
    bucket.additions += file.additions;
    bucket.deletions += file.deletions;
    bucket.net_additions = bucket.additions - bucket.deletions;
  }
  return buckets;
}
