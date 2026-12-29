import { rmSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { analyzeL1Governance } from "@seg/app";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";
import { evidencePath, expectValidFinding } from "./report-contract.js";

afterAll(cleanupSandboxes);

describe("retired path reintroduction", () => {
  it("detects only newly present retired paths and allows deletion, historical prose and allowed variants", () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, {
      capabilities: [{
        id: "old-pipeline",
        status: "retired",
        canonical_paths: ["src/old/**"],
        owned_paths: ["src/owned-gone.ts"],
        allowed_variants: [{ path: "src/old/allowed.ts", reason: "compatibility shim" }],
      }],
    });
    const configBase = sandbox.commitAll("config");
    sandbox.write("src/old/deleted.ts", "export const deleted = true;\n");
    sandbox.write("docs/history.md", "The former implementation lived at `src/old/deleted.ts`.\n");
    const base = sandbox.commitAll("old path exists");
    rmSync(sandbox.path("src/old/deleted.ts"));
    sandbox.write("src/old/revived.ts", "export const revived = true;\n");
    sandbox.write("src/old/allowed.ts", "export const allowed = true;\n");
    sandbox.write("src/owned-gone.ts", "export const owned = true;\n");
    sandbox.write("src/explicit-old/revived.ts", "export const explicit = true;\n");
    const target = sandbox.commitAll("reintroduce");

    const result = analyzeL1Governance({
      cwd: sandbox.cwd,
      targetOid: target,
      diffBaseOid: base,
      config: configAt(sandbox, configBase),
      retiredPaths: ["src/explicit-old/**"],
    });

    const retired = result.findings.filter((finding) => finding.rule_id === "retire.retired-path-reintroduced");
    const paths = retired.map(evidencePath).sort();
    expect(paths).toEqual([
      "src/explicit-old/revived.ts",
      "src/old/revived.ts",
      "src/owned-gone.ts",
    ]);
    expect(paths).not.toContain("src/old/allowed.ts");
    expect(paths).not.toContain("docs/history.md");
    expect(paths).not.toContain("src/old/deleted.ts");
    for (const finding of retired) {
      expectValidFinding(finding);
      expect(finding.evidence[0]?.revision).toBe(target);
      expect(finding.evidence[0]?.blob_oid).toMatch(/^[0-9a-f]{40}$/);
    }
    expect(result.detector_errors).toEqual([]);
  });
});
