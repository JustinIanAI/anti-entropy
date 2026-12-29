import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { analyzeArchitecture, readTrustedConfig, type AnalyzeArchitectureRequest } from "@seg/app";
import { listTreeEntries } from "@seg/infra";
import { cleanupSandboxes, GitSandbox } from "./helpers.js";
import { expectValidFinding } from "./report-contract.js";

afterEach(cleanupSandboxes);

function architecture(formal: Record<string, unknown> = {}) {
  return {
    schema_version: "seg_architecture_v1",
    project: {
      id: "acme/widgets",
      coverage_entrypoints: ["src/**/*.ts", "bin/**/*.ts", "scripts/**/*.py"],
    },
    layers: [
      { id: "core", paths: ["src/core/**"], may_depend_on: [], forbid_io_imports: true },
      { id: "infra", paths: ["src/infra/**"], may_depend_on: ["core"] },
      { id: "app", paths: ["src/app/**"], may_depend_on: ["core", "infra"] },
      { id: "surfaces", paths: ["bin/**", "scripts/**"], may_depend_on: ["app", "core"] },
    ],
    formal_invariants: formal,
  };
}

function commitArchitecture(
  sandbox: GitSandbox,
  config: Record<string, unknown>,
  capabilities: unknown[] = [],
): string {
  sandbox.write(".seg/architecture.yaml", stringify(config));
  sandbox.write(".seg/capabilities.yaml", stringify({
    schema_version: "seg_capabilities_v1",
    capabilities,
  }));
  return sandbox.commitAll("architecture fixture");
}

function request(
  sandbox: GitSandbox,
  oid: string,
  extra: Partial<AnalyzeArchitectureRequest> = {},
): AnalyzeArchitectureRequest {
  return {
    cwd: sandbox.cwd,
    targetOid: oid,
    config: readTrustedConfig(sandbox.cwd, oid),
    ...extra,
  };
}

describe("fixed-tree architecture analysis", () => {
  it("reports layer, transactive IO and direct surface-to-infra paths with real blob evidence", () => {
    const sandbox = new GitSandbox();
    sandbox.write("src/core/a.ts", `import "./b";\n`);
    sandbox.write("src/core/b.ts", `import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n`);
    sandbox.write("src/infra/db.ts", `export const db = true;\n`);
    sandbox.write("src/app/service.ts", `import { db } from "../infra/db";\nexport const service = db;\n`);
    sandbox.write("bin/cli.ts", `import { service } from "../src/app/service";\nimport { db } from "../src/infra/db";\nconsole.log(service, db);\n`);
    const oid = commitArchitecture(sandbox, architecture());

    const result = analyzeArchitecture(request(sandbox, oid));
    expect(result.files).toEqual(expect.arrayContaining([
      "src/core/a.ts",
      "src/core/b.ts",
      "src/infra/db.ts",
      "src/app/service.ts",
      "bin/cli.ts",
    ]));
    expect(result.violations.map((violation) => violation.code)).toEqual(expect.arrayContaining([
      "layer_dependency",
      "io_import",
      "adapter_bypass",
    ]));
    const layer = result.violations.find((violation) => violation.code === "layer_dependency");
    expect(layer?.path).toEqual(["bin/cli.ts", "src/infra/db.ts"]);
    const io = result.violations.find((violation) => violation.code === "io_import");
    expect(io?.path?.at(-1)).toBe("io:fs");
    expect(result.findings.length).toBeGreaterThan(0);
    for (const finding of result.findings) expectValidFinding(finding);

    const entries = listTreeEntries(sandbox.cwd, oid);
    const evidence = result.findings[0]!.evidence[0]!;
    expect(evidence.revision).toBe(oid);
    expect(evidence.blob_oid).toBe(entries.get(evidence.locator!.split(":")[0]!)?.oid);
  });

  it("finds the single gateway bypass and respects authorized adapters and allowed variants", () => {
    const sandbox = new GitSandbox();
    const formal = {
      non_bypass_gateways: [{
        id: "INV-GH",
        from_layers: ["surfaces"],
        protected_sink_pattern: `sh\\(['"]gh['"]`,
        must_pass_through: ["bin/queue.ts"],
      }],
    };
    sandbox.write("bin/review.ts", `sh('gh', ['pr', 'list']);\n`);
    sandbox.write("bin/queue.ts", `sh('gh', ['pr', 'create']);\n`);
    sandbox.write("scripts/legacy.ts", `sh('gh', ['issue', 'list']);\n`);
    sandbox.write("bin/example.ts", `// sh('gh', ['status'])\nconst text = "sh('gh')";\n`);
    const oid = commitArchitecture(sandbox, architecture(formal), [{
      id: "native-gh",
      status: "active",
      allowed_variants: [{ path: "scripts/legacy.ts", reason: "native host adapter" }],
    }]);

    const result = analyzeArchitecture(request(sandbox, oid));
    const bypasses = result.violations.filter((violation) => violation.code === "gateway_bypass");
    expect(bypasses).toHaveLength(1);
    expect(bypasses[0]).toMatchObject({ invariant_id: "INV-GH", path: ["bin/review.ts"] });
    expect(result.findings.map((finding) => finding.rule_id)).toContain("arch.adapter-bypass-surface");
  });

  it("does not report a graph whose only gateway path is authorized", () => {
    const sandbox = new GitSandbox();
    const formal = {
      non_bypass_gateways: [{
        id: "INV-GH",
        from_layers: ["surfaces"],
        protected_sink_pattern: "sh\\(['\"]gh['\"]",
        must_pass_through: ["bin/queue.ts"],
      }],
    };
    sandbox.write("bin/review.ts", `import "../bin/queue";\n`);
    sandbox.write("bin/queue.ts", `sh('gh', ['status']);\n`);
    const oid = commitArchitecture(sandbox, architecture(formal));

    const result = analyzeArchitecture(request(sandbox, oid));
    expect(result.violations.filter((violation) => violation.code === "gateway_bypass")).toEqual([]);
  });

  it("keeps unchanged bin entries in the global denominator and reports actual scan gaps", () => {
    const sandbox = new GitSandbox();
    sandbox.write("bin/unchanged.ts", `#!/usr/bin/env node\nconsole.log("unchanged");\n`);
    sandbox.write("package.json", JSON.stringify({ bin: { seg: "bin/unchanged.ts" } }));
    const base = commitArchitecture(sandbox, architecture());
    sandbox.write("src/feature.ts", `export const feature = true;\n`);
    const target = sandbox.commitAll("source only diff");

    const full = analyzeArchitecture(request(sandbox, target));
    expect(full.entrypoint_coverage.missing).toEqual([]);
    expect(full.entrypoint_coverage.entrypoints).toContain("bin/unchanged.ts");

    const partial = analyzeArchitecture(request(sandbox, target, {
      scannedPaths: ["src/feature.ts"],
    }));
    expect(partial.entrypoint_coverage.missing).toContain("bin/unchanged.ts");
    expect(partial.not_measured).toContain("entrypoint_not_scanned:bin/unchanged.ts");
    expect(partial.findings.map((finding) => finding.rule_id)).toContain("gov.coverage-denominator-gap");
    expect(base).not.toBe(target);
  });

  it("checks numeric and enum contracts and marks unresolved references unmeasured", () => {
    const sandbox = new GitSandbox();
    const formal = {
      contract_symmetries: [
        {
          id: "INV-QUOTA",
          kind: "numeric_le",
          left_const: "src/runtime/writer.py#MAX_WRITE_BYTES",
          right_const: "src/runtime/reader.py#MAX_READ_BYTES",
        },
        {
          id: "INV-ENUM",
          kind: "enum_set_equal",
          left_const: "src/contracts/producer.ts#Direction",
          right_const: "src/contracts/consumer.ts#Direction",
        },
        {
          id: "INV-UNRESOLVED",
          kind: "numeric_le",
          left_const: "src/runtime/writer.py#MISSING",
          right_const: "src/runtime/reader.py#MAX_READ_BYTES",
        },
      ],
    };
    sandbox.write("src/runtime/writer.py", `MAX_WRITE_BYTES = 262145\n`);
    sandbox.write("src/runtime/reader.py", `MAX_READ_BYTES = 262144\n`);
    sandbox.write("src/contracts/producer.ts", `export type Direction = "up" | "down";\n`);
    sandbox.write("src/contracts/consumer.ts", `export enum Direction { Up = "up" }\n`);
    const oid = commitArchitecture(sandbox, architecture(formal));

    const result = analyzeArchitecture(request(sandbox, oid));
    expect(result.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ invariant_id: "INV-QUOTA", code: "numeric_le", left: 262145, right: 262144 }),
      expect.objectContaining({ invariant_id: "INV-ENUM", code: "enum_mismatch", consumerOnly: [], producerOnly: ["down"] }),
    ]));
    expect(result.violations.some((violation) => violation.invariant_id === "INV-UNRESOLVED")).toBe(false);
    expect(result.not_measured).toContain("contract_unresolved:INV-UNRESOLVED:src/runtime/writer.py#MISSING");
    expect(result.findings.map((finding) => finding.rule_id)).toContain("vocab.contract-symmetry-broken");
  });

  it("accepts equal numeric boundaries and identical explicit enum sets", () => {
    const sandbox = new GitSandbox();
    const formal = {
      contract_symmetries: [
        { id: "Q", kind: "numeric_le", left_const: "w.py#MAX", right_const: "r.py#MAX" },
        { id: "E", kind: "enum_set_equal", left_const: "a.ts#E", right_const: "b.ts#E" },
      ],
    };
    sandbox.write("w.py", `MAX = 262144\n`);
    sandbox.write("r.py", `MAX = 262144\n`);
    sandbox.write("a.ts", `export enum E { A = "a" }\n`);
    sandbox.write("b.ts", `export type E = "a";\n`);
    const oid = commitArchitecture(sandbox, architecture(formal));

    const result = analyzeArchitecture(request(sandbox, oid));
    expect(result.violations).toEqual([]);
    expect(result.findings).toEqual([]);
  });

  it("reads only the immutable target tree and leaves dirty worktree and index unchanged", () => {
    const sandbox = new GitSandbox();
    const oid = commitArchitecture(sandbox, architecture({
      non_bypass_gateways: [{
        id: "INV-GH",
        from_layers: ["surfaces"],
        protected_sink_pattern: "sh\\(['\"]gh['\"]",
        must_pass_through: [],
      }],
    }));
    const before = sandbox.head();
    const statusBefore = sandboxCwdStatus(sandbox.cwd);
    sandbox.write("bin/review.ts", `sh('gh', ['dirty']);\n`);
    sandbox.write("untracked.ts", `import "node:fs";\n`);
    const dirtyStatus = sandboxCwdStatus(sandbox.cwd);

    const result = analyzeArchitecture(request(sandbox, oid));
    expect(result.violations.filter((violation) => violation.code === "gateway_bypass")).toEqual([]);
    expect(sandbox.head()).toBe(before);
    expect(sandboxCwdStatus(sandbox.cwd)).toBe(dirtyStatus);
    expect(statusBefore).not.toBe(dirtyStatus);
  });
});

function sandboxCwdStatus(cwd: string): string {
  return execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
}
