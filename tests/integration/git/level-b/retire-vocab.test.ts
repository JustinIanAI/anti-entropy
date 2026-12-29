import { afterAll, describe, expect, it } from "vitest";
import * as app from "@seg/app";
import type { TrustedConfig } from "@seg/app";
import { cleanupSandboxes, GitSandbox } from "../helpers.js";
import { configAt, writeSegConfig } from "../l1-fixtures.js";
import { evidencePath, expectValidFinding } from "../report-contract.js";

interface GovernanceResult {
  completeness: "full" | "partial" | "off";
  findings: Array<{
    rule_id: string;
    title: string;
    evidence: Array<Record<string, unknown>>;
  }>;
  not_measured: string[];
}

type AnalyzeGovernance = (input: {
  cwd: string;
  targetOid: string;
  config: TrustedConfig;
  enabled?: boolean;
  retiredSymbols?: Array<{ symbol: string; path?: string }>;
  pathAliases?: Readonly<Record<string, readonly string[]>>;
}) => Promise<GovernanceResult>;

async function analyze(input: Parameters<AnalyzeGovernance>[0]): Promise<GovernanceResult> {
  const fn = (app as Record<string, unknown>).analyzeLevelBGovernance as AnalyzeGovernance;
  return fn(input);
}

afterAll(cleanupSandboxes);

describe("Level-B immutable Git retirement and vocabulary governance", () => {
  it("exposes snapshot governance before integration behavior is implemented", () => {
    expect((app as Record<string, unknown>).analyzeLevelBGovernance).toBeTypeOf("function");
  });

  it("scans the whole target tree and reports only resolved residual references", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox, {
      capabilities: [{
        id: "old-pipeline",
        status: "retired",
        canonical_paths: ["src/old.ts"],
        exported_symbols: ["old"],
        allowed_variants: [{ path: "src/compat.ts", reason: "explicit compatibility seam" }],
      }],
    });
    const configBase = sandbox.commitAll("config");
    sandbox.write("src/old.ts", "export function old() { return 1; }\n");
    sandbox.write("src/caller.ts", "import { old as renamed } from './old';\nrenamed();\n");
    const base = sandbox.commitAll("base");
    sandbox.write("src/old.ts", "export const replacement = 1;\n// old() in a comment\nconst example = 'old()';\n");
    sandbox.write("src/caller.ts", "import { old as renamed } from './old';\nrenamed();\nconst { old: local } = { old: 2 };\nconsole.log(local);\n");
    sandbox.write("src/compat.ts", "export { old } from './old';\n");
    sandbox.write("src/other.ts", "export function old() { return 2; }\n");
    sandbox.write("src/other-caller.ts", "import { old } from './other';\nold();\n");
    const target = sandbox.commitAll("delete declaration");

    const result = await analyze({ cwd: sandbox.cwd, targetOid: target, config: configAt(sandbox, configBase) });
    const residual = result.findings.filter((finding) => finding.rule_id === "retire.symbol-residual-reference");
    expect(residual).toHaveLength(1);
    expect(evidencePath(residual[0] as never)).toBe("src/caller.ts");
    expect(residual[0]!.evidence[0]).toMatchObject({
      revision: target,
      line: 2,
      symbol: "old",
      resolved_target: "src/old.ts#old",
    });
    expect(residual[0]!.evidence[0]!.blob_oid).toMatch(/^[0-9a-f]{40}$/);
    expectValidFinding(residual[0] as never);
    expect(result.completeness).toBe("full");
    expect(result.not_measured).toEqual([]);
    expect(base).toMatch(/^[0-9a-f]{40}$/);
  });

  it("keeps confirmed findings and marks the retirement rule insufficient with unresolved files", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const configBase = sandbox.commitAll("config");
    sandbox.write("src/old.ts", "export function old() { return 1; }\n");
    sandbox.commitAll("base");
    sandbox.write("src/old.ts", "export const replacement = 1;\n");
    sandbox.write("src/caller.ts", "import { old } from './old';\nold();\n");
    sandbox.write("src/broken.ts", "const value = old(\n");
    const target = sandbox.commitAll("broken target");

    const result = await analyze({
      cwd: sandbox.cwd,
      targetOid: target,
      config: configAt(sandbox, configBase),
      retiredSymbols: [{ symbol: "old", path: "src/old.ts" }],
    });
    expect(result.findings.some((finding) => finding.rule_id === "retire.symbol-residual-reference")).toBe(true);
    expect(result.completeness).toBe("partial");
    expect(result.not_measured).toContain("retire.symbol-residual-reference:unresolved_files");
  });

  it("resolves configured path aliases without treating the alias text as a module name", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const configBase = sandbox.commitAll("config");
    sandbox.write("src/old.ts", "export const replacement = 1;\n");
    sandbox.write("src/caller.ts", "import { old } from '@old/old';\nold();\n");
    const target = sandbox.commitAll("path alias");

    const result = await analyze({
      cwd: sandbox.cwd,
      targetOid: target,
      config: configAt(sandbox, configBase),
      retiredSymbols: [{ symbol: "old", path: "src/old.ts" }],
      pathAliases: { "@old/*": ["src/*"] },
    });
    expect(result.findings.filter((finding) => finding.rule_id === "retire.symbol-residual-reference")).toHaveLength(1);
    expect(result.completeness).toBe("full");
  });

  it("fails closed when a relative target module disappears with its declaration", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const configBase = sandbox.commitAll("config");
    sandbox.write("src/caller.ts", "import { old } from './old';\nold();\n");
    const target = sandbox.commitAll("deleted module");

    const result = await analyze({
      cwd: sandbox.cwd,
      targetOid: target,
      config: configAt(sandbox, configBase),
      retiredSymbols: [{ symbol: "old", path: "src/old.ts" }],
    });
    expect(result.findings).toEqual([]);
    expect(result.completeness).toBe("partial");
    expect(result.not_measured).toContain("retire.symbol-residual-reference:unresolved_files");
  });

  it("marks unsupported source languages as unresolved instead of clean", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const configBase = sandbox.commitAll("config");
    sandbox.write("src/old.ts", "export const replacement = 1;\n");
    sandbox.write("src/caller.go", "package caller\nfunc f() { old() }\n");
    const target = sandbox.commitAll("unsupported");

    const result = await analyze({
      cwd: sandbox.cwd,
      targetOid: target,
      config: configAt(sandbox, configBase),
      retiredSymbols: [{ symbol: "old", path: "src/old.ts" }],
    });
    expect(result.completeness).toBe("partial");
    expect(result.unresolved).toContainEqual({ code: "unsupported_language", path: "src/caller.go" });
    expect(result.not_measured).toContain("retire.symbol-residual-reference:unresolved_files");
  });

  it("is off by default for the rule and records insufficiency when targets exist", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    const configBase = sandbox.commitAll("config");
    sandbox.write("src/old.ts", "old();\n");
    const target = sandbox.commitAll("target");

    const result = await analyze({
      cwd: sandbox.cwd,
      targetOid: target,
      config: configAt(sandbox, configBase),
      enabled: false,
      retiredSymbols: [{ symbol: "old", path: "src/old.ts" }],
    });
    expect(result.completeness).toBe("off");
    expect(result.findings).toEqual([]);
    expect(result.not_measured).toContain("retire.symbol-residual-reference:level_b_off");
  });

  it("creates cross-runtime twin drift findings from explicit architecture config", async () => {
    const sandbox = new GitSandbox(false);
    writeSegConfig(sandbox);
    sandbox.write(".seg/architecture.yaml", `schema_version: seg_architecture_v1
project: { id: acme/widgets }
layers: [{ id: domain, paths: ["src/**", "web/**", "server/**"] }]
formal_invariants:
  twin_groups:
    - id: status
      producers: ["web/status.ts#STATUS"]
      consumers: ["server/status.py#Status"]
`);
    const configBase = sandbox.commitAll("config");
    sandbox.write("web/status.ts", "export const STATUS = { OPEN: 'open', CLOSED: 'closed' } as const;\n");
    sandbox.write("server/status.py", "from enum import Enum\nclass Status(str, Enum):\n    OPEN = 'open'\n    RETIRED = 'retired'\n");
    const target = sandbox.commitAll("drift");

    const result = await analyze({ cwd: sandbox.cwd, targetOid: target, config: configAt(sandbox, configBase) });
    const drift = result.findings.filter((finding) => finding.rule_id === "vocab.cross-runtime-twin-drift");
    expect(drift).toHaveLength(1);
    expect(drift[0]!.title).toContain("retired");
    expect(drift[0]!.evidence[0]).toMatchObject({ revision: target, path: "server/status.py", line: 2 });
    expect(evidencePath(drift[0] as never)).toBe("server/status.py");
    expectValidFinding(drift[0] as never);
  });
});
