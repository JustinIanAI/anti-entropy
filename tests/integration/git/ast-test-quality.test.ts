import { afterAll, describe, expect, it } from "vitest";
import { analyzeAstQuality, type AnalyzeAstQualityRequest } from "@seg/app";
import { cleanupSandboxes, git, GitSandbox } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";
import { evidencePath } from "./report-contract.js";

afterAll(cleanupSandboxes);

function request(sandbox: GitSandbox, base: string, target: string, changedPaths: string[]): AnalyzeAstQualityRequest {
  return {
    cwd: sandbox.cwd,
    targetOid: target,
    diffBaseOid: base,
    config: configAt(sandbox, base),
    changedPaths,
  };
}

describe("AST test-quality detection", () => {
  it("finds empty tests, unjustified full skips and stateless call-only mocks in TS and Python", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    const files: Record<string, string> = {
      "tests/empty.test.ts": `it("does nothing", () => {});\n`,
      "tests/skip.test.ts": `describe.skip("legacy suite", () => {
        it("one", () => { expect(true).toBe(true); });
        it("two", () => { expect(false).toBe(false); });
      });\n`,
      "tests/mock.test.ts": `it("calls the client", () => {
        const client = vi.fn();
        client();
        expect(client).toHaveBeenCalled();
      });\n`,
      "tests/test_empty.py": `def test_does_nothing():
    pass
`,
      "tests/tautology.test.ts": `it("always true", () => { expect(true).toBe(true); });\n`,
      "tests/test_tautology.py": `def test_always_true():
    assert True
`,
      "tests/legal.test.ts": `it("rejects forbidden access", () => {
        expect(() => authorize(user, "delete")).toThrow(PermissionError);
      });
      it("passes the exact contract", () => {
        const client = vi.fn();
        client({ id: 1 });
        expect(client).toHaveBeenCalledWith({ id: 1 });
      });
      // reason: ISSUE-42 supplies the missing platform emulator
      it.skip("needs an emulator", () => {});
`,
      "tests/test_legal.py": `import pytest

def test_rejects_forbidden_access():
    with pytest.raises(PermissionError):
        authorize(user, "delete")

@pytest.mark.skip(reason="requires the platform emulator")
def test_platform_only():
    assert False

@pytest.mark.skip
def test_one_skip_among_active_tests():
    pass
`,
    };
    for (const [path, source] of Object.entries(files)) sandbox.write(path, source);
    const target = sandbox.commitAll("test quality");

    const result = await analyzeAstQuality(request(sandbox, base, target, Object.keys(files)));
    const findings = result.findings.filter((finding) =>
      finding.rule_id === "verify.stateless-mock-or-empty-test");
    const paths = findings.map(evidencePath);

    expect(paths).toContain("tests/empty.test.ts");
    expect(paths).toContain("tests/skip.test.ts");
    expect(paths).toContain("tests/mock.test.ts");
    expect(paths).toContain("tests/test_empty.py");
    expect(paths).toContain("tests/tautology.test.ts");
    expect(paths).toContain("tests/test_tautology.py");
    expect(paths).not.toContain("tests/legal.test.ts");
    expect(paths).not.toContain("tests/test_legal.py");
    expect(result.not_measured).toEqual([]);
  });

  it("reports net deletion of never_cut permission assertions with base and target evidence", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, {
      layers: [{ id: "security", paths: ["src/security/**"], never_cut: true }],
    });
    const authTest = "tests/security/auth.test.ts";
    const expandedTest = "tests/security/expanded.test.ts";
    const deletedTest = "tests/security/deleted.test.ts";
    sandbox.write(authTest, `it("checks permissions", () => {
      expect(canAccess(user, "read")).toBe(true);
      expect(canAccess(user, "write")).toBe(true);
      expect(canAccess(user, "delete")).toBe(false);
    });\n`);
    sandbox.write(expandedTest, `it("adds a security regression", () => {
      expect(canAccess(user, "read")).toBe(true);
    });\n`);
    sandbox.write(deletedTest, `it("checks deletion", () => {
      expect(canDelete(user, "project")).toBe(true);
      expect(canDelete(user, "repository")).toBe(false);
    });\n`);
    const base = sandbox.commitAll("security baseline");

    sandbox.write(authTest, `it("checks permissions", () => {
      expect(canAccess(user, "read")).toBe(true);
    });\n`);
    sandbox.write(expandedTest, `it("adds security regressions", () => {
      expect(canAccess(user, "read")).toBe(true);
      expect(canAccess(user, "write")).toBe(true);
      expect(canAccess(user, "admin")).toBe(false);
    });\n`);
    git(sandbox.cwd, ["rm", "-q", deletedTest]);
    const target = sandbox.commitAll("remove assertions");

    const result = await analyzeAstQuality(request(
      sandbox,
      base,
      target,
      [authTest, expandedTest, deletedTest],
    ));
    const removed = result.findings.filter((finding) =>
      finding.rule_id === "gov.never-cut-assertion-removed");

    expect(removed).toHaveLength(2);
    expect(removed.map(evidencePath).sort()).toEqual([authTest, deletedTest].sort());
    const authFinding = removed.find((finding) => evidencePath(finding) === authTest)!;
    expect(authFinding.evidence.some((evidence) => evidence.revision === base)).toBe(true);
    expect(authFinding.evidence.some((evidence) => evidence.revision === target)).toBe(true);
    const deletedFinding = removed.find((finding) => evidencePath(finding) === deletedTest)!;
    expect(deletedFinding.evidence.some((evidence) => evidence.role === "missing"
      && evidence.locator === deletedTest)).toBe(true);
    expect(result.findings.some((finding) => evidencePath(finding) === expandedTest
      && finding.rule_id === "gov.never-cut-assertion-removed")).toBe(false);
  });
});
