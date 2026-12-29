import { describe, expect, it } from "vitest";
import {
  classifyDiffPath,
  detectPollution,
  parseDiff,
  summarizeDiff,
  symlinkEscapes,
} from "@seg/core";

const ZERO_BUCKET = { files: 0, additions: 0, deletions: 0, net_additions: 0 };

describe("lossless Git numstat parsing", () => {
  it("preserves rename old/new paths, spaces, non-ASCII, binary and empty add/delete statuses", () => {
    const numstat = [
      "3\t1\t\0core/a.ts\0core/b é.ts\0",
      "-\t-\tassets/blob.bin\0",
      "0\t0\tempty-added\0",
      "0\t0\tempty-deleted\0",
    ].join("");
    const nameStatus = [
      "R100\0core/a.ts\0core/b é.ts\0",
      "M\0assets/blob.bin\0",
      "A\0empty-added\0",
      "D\0empty-deleted\0",
    ].join("");

    const files = parseDiff(numstat, nameStatus);

    expect(files).toHaveLength(4);
    expect(files[0]).toMatchObject({
      oldPath: "core/a.ts",
      path: "core/b é.ts",
      additions: 3,
      deletions: 1,
      status: "renamed",
      binary: false,
    });
    expect(files[1]).toMatchObject({ path: "assets/blob.bin", binary: true, additions: 0, deletions: 0 });
    expect(files[2]).toMatchObject({ path: "empty-added", status: "added" });
    expect(files[3]).toMatchObject({ path: "empty-deleted", status: "deleted" });
  });
});

describe("five deterministic diff buckets", () => {
  it("counts each rename once and conserves Git additions and deletions", () => {
    const numstat = [
      "3\t1\t\0core/a.ts\0core/b.ts\0",
      "5\t0\ttests/core/b.test.ts\0",
      "4\t0\tdocs/design/b.md\0",
      "2\t1\tAGENTS.md\0",
      "7\t2\tcallers/generated/migrated.ts\0",
    ].join("");
    const nameStatus = [
      "R100\0core/a.ts\0core/b.ts\0",
      "A\0tests/core/b.test.ts\0",
      "A\0docs/design/b.md\0",
      "M\0AGENTS.md\0",
      "M\0callers/generated/migrated.ts\0",
    ].join("");
    const files = parseDiff(numstat, nameStatus);

    const buckets = summarizeDiff(files, { mechanicalCallerGlobs: ["callers/**"] });

    expect(buckets.production_code).toEqual({ files: 1, additions: 3, deletions: 1, net_additions: 2 });
    expect(buckets.test_code).toEqual({ files: 1, additions: 5, deletions: 0, net_additions: 5 });
    expect(buckets.spec_docs).toEqual({ files: 1, additions: 4, deletions: 0, net_additions: 4 });
    expect(buckets.behavioral_prose).toEqual({ files: 1, additions: 2, deletions: 1, net_additions: 1 });
    expect(buckets.mechanical_caller_migration).toEqual({ files: 1, additions: 7, deletions: 2, net_additions: 5 });
    const totals = Object.values(buckets).reduce(
      (sum, bucket) => ({
        files: sum.files + bucket.files,
        additions: sum.additions + bucket.additions,
        deletions: sum.deletions + bucket.deletions,
        net_additions: sum.net_additions + bucket.net_additions,
      }),
      { ...ZERO_BUCKET },
    );
    expect(totals).toEqual({ files: 5, additions: 21, deletions: 4, net_additions: 17 });
  });

  it("uses test before docs and configured prose before explicit mechanical matching", () => {
    const options = {
      behavioralGlobs: [".seg/**"],
      mechanicalCallerGlobs: ["docs/**", ".seg/**", "tests/**"],
    };
    expect(classifyDiffPath("tests/fixtures/docs/guide.md", options)).toBe("test_code");
    expect(classifyDiffPath("docs/testing-guide.md", options)).toBe("spec_docs");
    expect(classifyDiffPath(".seg/architecture.yaml", options)).toBe("behavioral_prose");
    expect(classifyDiffPath("callers/api.ts", options)).toBe("production_code");
    expect(classifyDiffPath("callers/api.ts", { mechanicalCallerGlobs: ["callers/**"] })).toBe("mechanical_caller_migration");
  });
});

describe("pollution false-positive boundaries", () => {
  const secret = "AKIAZ3T5M7K2Q9X4L8CW";
  const exampleKey = "AKIAIOSFODNN7EXAMPLE";

  it.each([
    ["test fixture", "tests/fixtures/fake.ts", `const key = "${exampleKey}";\nconst home = "/Users/alice/fake";\n`, "test_code"],
    ["documentation example", "docs/examples.md", `AWS key ${exampleKey}\n/home/alice/example\n`, "spec_docs"],
  ])("does not flag fictional secrets or absolute paths in %s", (_label, path, content, bucket) => {
    expect(detectPollution({ path, bucket: bucket as "test_code" | "spec_docs", content })).toEqual([]);
  });

  it("still detects a non-placeholder high-confidence credential in test code", () => {
    const signals = detectPollution({
      path: "tests/security/fixture.ts",
      bucket: "test_code",
      content: `export const liveLikeKey = "${secret}";\n`,
    });
    expect(signals.map((signal) => signal.kind)).toContain("credential_or_secret");
  });

  it("treats a checked-in receipt JSON schema as source rather than runtime state", () => {
    expect(detectPollution({
      path: "packages/core/src/contracts/receipt.schema.json",
      bucket: "production_code",
      content: '{"properties":{"bound_head":{"type":"string"}}}',
    })).toEqual([]);
  });

  it("does not confuse ordinary relative paths, source bound_head fields or safe links with pollution", () => {
    expect(detectPollution({
      path: "src/receipt-reader.ts",
      bucket: "production_code",
      content: 'const receiptPath = "reports/result.json";\nconst bound_head = "0123456789abcdef0123456789abcdef01234567";\n',
    })).toEqual([]);
    expect(symlinkEscapes("docs/current.md", "../README.md")).toBe(false);
    expect(symlinkEscapes("links/current", "../../outside")).toBe(true);
    expect(symlinkEscapes("links/absolute", "/etc/passwd")).toBe(true);
  });

  it("flags runtime files, high-confidence secrets, home paths and bound-head receipts", () => {
    const runtime = detectPollution({ path: "runtime/cache/result.db", bucket: "production_code" });
    const credential = detectPollution({ path: "src/credentials.ts", bucket: "production_code", content: secret });
    const absolute = detectPollution({ path: "src/path.ts", bucket: "production_code", content: 'const p = "/Users/alice/private";' });
    const receipt = detectPollution({
      path: "receipts/review.json",
      bucket: "production_code",
      content: '{"bound_head":"0123456789abcdef0123456789abcdef01234567"}',
    });
    expect(runtime.map((signal) => signal.kind)).toContain("runtime_tracked");
    expect(credential.map((signal) => signal.kind)).toContain("credential_or_secret");
    expect(absolute.map((signal) => signal.kind)).toContain("absolute_path");
    expect(receipt.map((signal) => signal.kind)).toContain("self_bound_head_receipt");
  });
});
