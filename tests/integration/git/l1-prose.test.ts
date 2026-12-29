import { afterAll, describe, expect, it } from "vitest";
import { analyzeL1Governance } from "@seg/app";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { configAt, writeSegConfig } from "./l1-fixtures.js";
import { expectValidFinding } from "./report-contract.js";

afterAll(cleanupSandboxes);

describe("L1 prose governance on immutable Git trees", () => {
  it("reports only real dead links and code references while enforcing ADR and root budgets", () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, {
      budgets: {
        prose_and_docs: {
          active_adr_warn_count: 1,
          repo_root_agents_md_warn_bytes: 10,
        },
      },
    });
    const base = sandbox.commitAll("config");
    sandbox.write("src/a.ts", "export function hello(): string {\n  return 'hello';\n}\n");
    sandbox.write("docs/guide.md", `# Guide

[missing](../missing.md)
[bad anchor](./guide.md#absent-section)
[code symbol](../src/a.ts#hello)
[code line](../src/a.ts:2)
[external](https://example.com/does-not-exist)
[template]({{DOCS_URL}}/missing.md)

\`\`\`md
[fake](missing-in-code.md)
\`\`\`

\`\`\`ts
src/nope.ts#missing
src/nope.ts:999
\`\`\`
`);
    for (const [name, status] of [["0001-one", "accepted"], ["0002-two", "accepted"]]) {
      sandbox.write(`docs/adr/${name}.md`, `# ${name}\n\nStatus: ${status}\n`);
    }
    sandbox.write("docs/adr/archive/0003-old.md", `# old\n\nStatus: superseded\n\n[old dead link](../absent.md)\n`);
    sandbox.write("AGENTS.md", "short instruction but over ten bytes\n");
    const target = sandbox.commitAll("prose");

    const result = analyzeL1Governance({
      cwd: sandbox.cwd,
      targetOid: target,
      diffBaseOid: base,
      config: configAt(sandbox, base),
      asOf: "2026-12-29",
    });

    const dead = result.findings.filter((finding) => finding.rule_id === "prose.dead-code-or-spec-reference");
    expect(dead).toHaveLength(2);
    expect(dead.map((finding) => finding.evidence[0]?.locator))
      .toEqual(expect.arrayContaining(["docs/guide.md:3", "docs/guide.md:4"]));
    for (const finding of result.findings) {
      expectValidFinding(finding);
      expect(finding.evidence[0]?.revision).toBe(target);
      expect(finding.evidence[0]?.blob_oid).toMatch(/^[0-9a-f]{40}$/);
    }
    expect(result.findings.some((finding) => finding.rule_id === "prose.active-adr-ceiling-warning")).toBe(true);
    expect(result.findings.some((finding) => finding.rule_id === "prose.cold-start-budget-exceeded")).toBe(true);
    expect(result.not_measured).toEqual([]);
    expect(result.detector_errors).toEqual([]);
  });

  it("marks an undecodable reference as not measured instead of guessing", () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const base = sandbox.commitAll("config");
    sandbox.write("docs/unparsed.md", "[bad](./guide.md#%E0%A4%A)\n");
    const target = sandbox.commitAll("unparsed");

    const result = analyzeL1Governance({
      cwd: sandbox.cwd,
      targetOid: target,
      config: configAt(sandbox, base),
    });

    expect(result.findings).toEqual([]);
    expect(result.not_measured).toContain("prose_reference_not_measured:docs/unparsed.md:1");
  });
});
