import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RULES,
  applyRuleOverrides,
  runDetectorSafely,
  stableStringify,
  withoutTelemetry,
  type EvaluationReport,
} from "@seg/core";

const root = resolve(import.meta.dirname, "../../..");
const cli = resolve(root, "packages/surfaces/src/cli/seg.ts");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function gitRepository(): string {
  const directory = mkdtempSync(join(tmpdir(), "seg-cli-"));
  directories.push(directory);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: directory });
  return directory;
}

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [tsxCli, "--conditions", "development", cli, ...args], {
    cwd,
    encoding: "utf8",
  });
}

describe("rule registry and deterministic output", () => {
  it("registers exactly the 24 documented rules in shadow lifecycle", () => {
    const doc = readFileSync(resolve(root, "docs/design/04-seg-contracts-and-schemas-v1.0.md"), "utf8");
    const documented = [...doc.matchAll(/^\| `([a-z][a-z0-9.-]+)` \|/gm)].map((match) => match[1]!).sort();
    expect(documented).toHaveLength(24);
    expect(RULES.map((rule) => rule.id).sort()).toEqual(documented);
    for (const rule of RULES) {
      expect(rule.version).toBe("1.0.0");
      expect(rule.lifecycle).toBe("shadow");
      expect(rule.enabledByDefault).toBe(true);
    }
  });

  it("serializes object keys deterministically and preserves array order", () => {
    const first = { z: 1, a: { b: 2, a: 3 }, list: ["z", "a"] };
    const second = { list: ["z", "a"], a: { a: 3, b: 2 }, z: 1 };
    expect(stableStringify(first)).toBe(stableStringify(second));
    expect(stableStringify(first)).toContain('"list":["z","a"]');

    const report = { telemetry: { formal_solver_ms: 4 }, findings: [1] } as unknown as EvaluationReport;
    expect(stableStringify(withoutTelemetry(report))).toBe('{"findings":[1]}');
  });

  it("isolates detector exceptions without turning them into clean facts", async () => {
    const failed = await runDetectorSafely("broken", () => {
      throw new Error("boom");
    });
    expect(failed.outcome).toBe("error");
    expect(failed.findings).toEqual([]);
    expect(failed.error).toContain("boom");

    const passed = await runDetectorSafely("fact", () => ["finding"]);
    expect(passed.outcome).toBe("fact");
    expect(passed.findings).toEqual(["finding"]);
  });
});

describe("CLI bypass and rule demotion", () => {
  it("returns parseable input errors with Exit 0 unless strict self-check is requested", () => {
    const cwd = gitRepository();
    const args = ["rule", "demote", "--rule", "not.a.rule", "--reason", "test", "--format", "json"];
    const result = runCli(args, cwd);
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.schema_version).toBe("seg_cli_error_v1");
    expect(output.analysis_status).toBe("input_error");

    const strict = runCli([...args, "--strict-self-check"], cwd);
    expect(strict.status).toBe(1);
    expect(JSON.parse(strict.stdout).analysis_status).toBe("input_error");
  });

  it("keeps true usage errors non-zero", () => {
    const result = runCli(["unknown-command"], root);
    expect(result.status).toBe(2);
  });

  it("writes demotion only to the Git common dir and preserves other overrides", () => {
    const cwd = gitRepository();
    const first = runCli([
      "rule", "demote", "--rule", "cluster.boilerplate-clone-wave", "--reason", "false positives", "--format", "json",
    ], cwd);
    expect(first.status, first.stderr).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ rule_id: "cluster.boilerplate-clone-wave", enabled: false });

    const second = runCli([
      "rule", "demote", "--rule", "prose.dead-code-or-spec-reference", "--reason", "pause", "--format", "json",
    ], cwd);
    expect(second.status).toBe(0);

    const overridePath = join(cwd, ".git", "seg", "rule-overrides.json");
    expect(existsSync(overridePath)).toBe(true);
    const stored = JSON.parse(readFileSync(overridePath, "utf8"));
    expect(Object.keys(stored.overrides).sort()).toEqual([
      "cluster.boilerplate-clone-wave",
      "prose.dead-code-or-spec-reference",
    ]);
    expect(existsSync(join(cwd, "rule-overrides.json"))).toBe(false);

    const rules = applyRuleOverrides(RULES, stored.overrides);
    expect(rules.find((rule) => rule.id === "cluster.boilerplate-clone-wave")?.enabledByDefault).toBe(false);
    expect(rules.find((rule) => rule.id === "prose.dead-code-or-spec-reference")?.enabledByDefault).toBe(false);
    expect(rules.find((rule) => rule.id === "gov.coverage-denominator-gap")?.enabledByDefault).toBe(true);
  });
});
