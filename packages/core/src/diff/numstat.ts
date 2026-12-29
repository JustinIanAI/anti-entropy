export const DIFF_BUCKET_NAMES = [
  "production_code",
  "behavioral_prose",
  "test_code",
  "spec_docs",
  "mechanical_caller_migration",
] as const;

export type DiffBucketName = (typeof DIFF_BUCKET_NAMES)[number];
export type DiffBuckets = Record<DiffBucketName, DiffBucketCounts>;
export type DiffFileStatus = "added" | "deleted" | "modified" | "renamed" | "copied";

export interface DiffBucketCounts {
  files: number;
  additions: number;
  deletions: number;
  net_additions: number;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  additions: number;
  deletions: number;
  binary: boolean;
  status: DiffFileStatus;
}

interface NumstatRecord {
  path: string;
  oldPath?: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

export function createEmptyDiffBuckets(): DiffBuckets {
  return Object.fromEntries(
    DIFF_BUCKET_NAMES.map((name) => [
      name,
      { files: 0, additions: 0, deletions: 0, net_additions: 0 },
    ]),
  ) as DiffBuckets;
}

function parseNumstat(input: Buffer | string): NumstatRecord[] {
  const text = typeof input === "string" ? input : input.toString("utf8");
  const fields = text.split("\0");
  const records: NumstatRecord[] = [];
  let index = 0;
  while (index < fields.length) {
    const header = fields[index++];
    if (!header) continue;
    const firstTab = header.indexOf("\t");
    const secondTab = header.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) throw new Error("invalid numstat record");
    const added = header.slice(0, firstTab);
    const deleted = header.slice(firstTab + 1, secondTab);
    const inlinePath = header.slice(secondTab + 1);
    const binary = added === "-" || deleted === "-";
    const oldPath = inlinePath.length === 0 ? fields[index++] : undefined;
    const path = inlinePath.length > 0 ? inlinePath : fields[index++];
    if (!path) throw new Error("numstat record is missing its path");
    records.push({
      path,
      ...(oldPath ? { oldPath } : {}),
      additions: binary ? 0 : Number(added),
      deletions: binary ? 0 : Number(deleted),
      binary,
    });
  }
  return records;
}

function parseNameStatus(input: Buffer | string): Map<string, DiffFileStatus> {
  const text = typeof input === "string" ? input : input.toString("utf8");
  const fields = text.split("\0");
  const statuses = new Map<string, DiffFileStatus>();
  let index = 0;
  while (index < fields.length) {
    const code = fields[index++];
    if (!code) continue;
    const letter = code[0];
    if (letter === "R" || letter === "C") index += 1;
    const path = fields[index++];
    if (!path) throw new Error("name-status record is missing its path");
    const status: DiffFileStatus = letter === "A"
      ? "added"
      : letter === "D"
        ? "deleted"
        : letter === "R"
          ? "renamed"
          : letter === "C"
            ? "copied"
            : "modified";
    statuses.set(path, status);
  }
  return statuses;
}

export function parseDiff(
  numstat: Buffer | string,
  nameStatus: Buffer | string,
): DiffFile[] {
  const statuses = parseNameStatus(nameStatus);
  return parseNumstat(numstat).map((record) => ({
    ...record,
    status: statuses.get(record.path) ?? (record.oldPath ? "renamed" : "modified"),
  }));
}
