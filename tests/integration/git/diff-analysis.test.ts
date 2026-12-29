import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeDiff, readTrustedConfig } from "@seg/app";
import { cleanupSandboxes, GitSandbox, git } from "./helpers.js";
import { expectValidFinding } from "./report-contract.js";

afterEach(cleanupSandboxes);

function analysis(sandbox: GitSandbox, baseOid: string, targetOid = sandbox.head()) {
  return analyzeDiff({
    cwd: sandbox.cwd,
    diffBaseOid: baseOid,
    targetOid,
    config: readTrustedConfig(sandbox.cwd, baseOid),
  });
}

describe("immutable Git diff analysis", () => {
  it("keeps core old/new rename paths, classifies the PR and reports .seg mutation", () => {
    const sandbox = new GitSandbox();
    sandbox.write("core/a.ts", "export const a = 1;\nexport const keep = 'unchanged';\nexport const shared = true;\n");
    const base = sandbox.commitAll("add rename source");

    git(sandbox.cwd, ["mv", "core/a.ts", "core/b é.ts"]);
    sandbox.write("core/b é.ts", "export const a = 1;\nexport const keep = 'unchanged';\nexport const shared = true;\nexport const added = true;\n");
    sandbox.write("tests/core/b.test.ts", "it('works', () => expect(true).toBe(true));\n");
    sandbox.write("docs/design/b.md", "# B\n\nDocumented behavior.\n");
    sandbox.write(".seg/architecture.yaml", `${readFileSync(sandbox.path(".seg/architecture.yaml"), "utf8")}\n# target-only policy mutation\n`);
    const target = sandbox.commitAll("mixed PR");
    const indexBefore = readFileSync(sandbox.path(".git/index"));
    const statusBefore = git(sandbox.cwd, ["status", "--porcelain"]);

    const result = analysis(sandbox, base, target);
    const rename = result.files.find((file) => file.oldPath === "core/a.ts");
    expect(rename).toMatchObject({ path: "core/b é.ts", status: "renamed" });
    expect(result.diff_buckets.production_code.files).toBe(1);
    expect(result.diff_buckets.test_code.files).toBe(1);
    expect(result.diff_buckets.spec_docs.files).toBe(1);
    expect(result.diff_buckets.behavioral_prose.files).toBe(1);

    const policy = result.findings.find((finding) => finding.rule_id === "gov.policy-or-baseline-mutation");
    expect(policy).toBeDefined();
    expectValidFinding(policy!);
    expect(policy!.evidence[0]).toMatchObject({
      revision: target,
      locator: ".seg/architecture.yaml",
      blob_oid: git(sandbox.cwd, ["rev-parse", `${target}:.seg/architecture.yaml`]),
    });
    expect(readFileSync(sandbox.path(".git/index"))).toEqual(indexBefore);
    expect(git(sandbox.cwd, ["status", "--porcelain"])).toBe(statusBefore);
  });

  it("binds runtime, secret, absolute-path, receipt and symlink findings to target blobs", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("runtime/cache/result.db", "not a real database but a tracked runtime artifact\n");
    sandbox.write("src/credentials.ts", 'export const key = "AKIAZ3T5M7K2Q9X4L8CW";\n');
    sandbox.write("src/path.ts", 'export const home = "/Users/alice/private/project";\n');
    sandbox.write("receipts/review.json", `{"schema":"loopx_anti_entropy_receipt_v0","bound_head":"${base}"}\n`);
    mkdirSync(sandbox.path("links"), { recursive: true });
    symlinkSync("../../outside", sandbox.path("links/escape"));
    const target = sandbox.commitAll("track pollution");

    const result = analysis(sandbox, base, target);
    const pollution = result.findings.filter((finding) => finding.rule_id === "pollute.runtime-or-secret-tracked");
    const serialized = JSON.stringify(pollution);
    for (const kind of ["runtime_tracked", "credential_or_secret", "absolute_path", "self_bound_head_receipt", "symlink_escape"]) {
      expect(serialized).toContain(kind);
    }
    expect(pollution.length).toBeGreaterThanOrEqual(5);
    for (const finding of pollution) {
      expectValidFinding(finding);
      const evidence = finding.evidence[0]!;
      expect(evidence.revision).toBe(target);
      expect(evidence.blob_oid).toMatch(/^[0-9a-f]{40,64}$/);
      const path = evidence.locator.split(":")[0]!;
      expect(evidence.blob_oid).toBe(git(sandbox.cwd, ["rev-parse", `${target}:${path}`]));
    }
  });

  it("reads changed blobs larger than the Node child-process default buffer", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("src/large-generated.txt", `${"x".repeat(1_100_000)}\n`);
    sandbox.commitAll("large text blob");

    const result = analysis(sandbox, base);
    expect(result.files).toHaveLength(1);
    expect(result.files[0]?.path).toBe("src/large-generated.txt");
    expect(result.detector_errors).toEqual([]);
  });

  it("keeps legitimate tests, docs, .seg reads, relative paths, source fields and safe symlinks silent", () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("tests/fixtures/fake-secret.ts", 'const key = "AKIAIOSFODNN7EXAMPLE";\nconst home = "/Users/alice/fake";\n');
    sandbox.write("docs/examples.md", "```txt\nAKIAIOSFODNN7EXAMPLE\n/home/alice/example\n```\n");
    sandbox.write("src/config-reader.ts", 'const config = ".seg/architecture.yaml";\nconst receipt = "reports/result.json";\nconst bound_head = "0123456789abcdef0123456789abcdef01234567";\n');
    mkdirSync(sandbox.path("docs"), { recursive: true });
    symlinkSync("../README.md", sandbox.path("docs/current-readme"));
    sandbox.commitAll("legitimate examples and references");

    const result = analysis(sandbox, base);
    expect(result.findings).toEqual([]);
  });
});
