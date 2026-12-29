import { afterAll, describe, expect, it } from "vitest";
import { analyzeL1Governance } from "@seg/app";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";
import { evidencePath, expectValidFinding } from "./report-contract.js";

afterAll(cleanupSandboxes);

const ceilings = {
  "src/big.ts": { max_code_lines: 4, max_functions: 1 },
  "src/authorized.ts": { max_code_lines: 1, max_functions: 1 },
  "src/expired.ts": { max_code_lines: 1, max_functions: 1 },
  "src/reason.ts": { max_code_lines: 1, max_functions: 1 },
  "src/inline-valid.ts": { max_code_lines: 1, max_functions: 1 },
  "src/inline-expired.ts": { max_code_lines: 1, max_functions: 1 },
  "src/inline-malformed.ts": { max_code_lines: 1, max_functions: 1 },
};

function longSource(functionCount: number): string {
  return Array.from({ length: functionCount }, (_, index) => `export function fn${index}() {\n  return ${index};\n}`).join("\n");
}

describe("module ratchet and temporary split authorization", () => {
  it("reports increased violations first and never turns expired or malformed shortcuts into exemptions", () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, {
      budgets: {
        module_ratchet: {
          ceilings,
          base_authorized_splits: [
            { path: "src/authorized.ts", expires: "2099-01-01", reason: "planned split" },
            { path: "src/expired.ts", expires: "2026-01-01", reason: "late split" },
            { path: "src/reason.ts", expires: "2099-01-01" },
            { path: "src/missing.ts", expires: "2099-01-01", reason: "unknown path" },
            { path: "src/big.ts", expires: "not-a-date", reason: "invalid date" },
            "src/string-entry.ts",
          ],
        },
      },
    });
    sandbox.write("src/big.ts", "export function first() {\n  return 1;\n}\n");
    sandbox.write("src/authorized.ts", longSource(2));
    sandbox.write("src/expired.ts", longSource(2));
    sandbox.write("src/reason.ts", longSource(2));
    const base = sandbox.commitAll("base");
    sandbox.write("src/big.ts", longSource(3));
    const target = sandbox.commitAll("worsened");

    const result = analyzeL1Governance({
      cwd: sandbox.cwd,
      targetOid: target,
      diffBaseOid: base,
      config: configAt(sandbox, base),
      asOf: "2026-12-29",
    });

    const ceilingFindings = result.findings.filter((finding) => finding.rule_id === "ratchet.module-ceiling-exceeded");
    expect(ceilingFindings.length).toBeGreaterThanOrEqual(5);
    expect(ceilingFindings[0]?.evidence[0]?.locator).toMatch(/^src\/big\.ts:/);
    expect(ceilingFindings[0]?.title).toContain("new or increased");
    const paths = new Set(ceilingFindings.map(evidencePath));
    expect(paths.has("src/authorized.ts")).toBe(false);
    expect(paths.has("src/expired.ts")).toBe(true);
    expect(paths.has("src/reason.ts")).toBe(true);

    const shortcuts = result.findings.filter((finding) => finding.rule_id === "ratchet.shortcut-expired-or-malformed");
    const text = shortcuts.map((finding) => finding.title).join("\n");
    expect(text).toContain("src/expired.ts");
    expect(text).toContain("expired");
    expect(text).toContain("src/reason.ts");
    expect(text).toContain("reason");
    expect(text).toContain("src/missing.ts");
    expect(text).toContain("unknown");
    expect(text).toContain("not-a-date");
    expect(text).toContain("src/string-entry.ts");
    for (const finding of result.findings) {
      expectValidFinding(finding);
      expect(finding.evidence[0]?.revision).toBe(target);
      expect(finding.evidence[0]?.blob_oid).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it("honors valid inline metadata and reports expired or missing-reason markers", () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, { budgets: { module_ratchet: { ceilings } } });
    const base = sandbox.commitAll("config");
    sandbox.write("src/inline-valid.ts", `// seg-shortcut: expires=2099-01-01 reason="temporary"\n${longSource(2)}`);
    sandbox.write("src/inline-expired.ts", `// seg-shortcut: expires=2026-01-01 reason="temporary"\n${longSource(2)}`);
    sandbox.write("src/inline-malformed.ts", `// seg-shortcut: expires=2099-01-01\n${longSource(2)}`);
    const target = sandbox.commitAll("inline");

    const result = analyzeL1Governance({
      cwd: sandbox.cwd, targetOid: target, config: configAt(sandbox, base), asOf: "2026-12-29",
    });
    const ceilingPaths = result.findings
      .filter((finding) => finding.rule_id === "ratchet.module-ceiling-exceeded")
      .map(evidencePath);
    expect(ceilingPaths).not.toContain("src/inline-valid.ts");
    expect(ceilingPaths).toContain("src/inline-expired.ts");
    expect(ceilingPaths).toContain("src/inline-malformed.ts");
    const shortcutText = result.findings
      .filter((finding) => finding.rule_id === "ratchet.shortcut-expired-or-malformed")
      .map((finding) => finding.title).join("\n");
    expect(shortcutText).toContain("src/inline-expired.ts");
    expect(shortcutText).toContain("src/inline-malformed.ts");
  });
});
