import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeArchitecture, inspectSnapshot } from "@seg/app";
import { projectRoot } from "./helpers.js";
import { expectValidInputError } from "./report-contract.js";
import { neutralConfig } from "./real-pr-replay-support.js";

const manifest = JSON.parse(readFileSync(resolve(projectRoot, "tests/fixtures/reference-manifest.json"), "utf8"));
const referenceRoot = process.env.SEG_REFERENCE_REPOS_ROOT;
const enabled = process.env.SEG_RUN_REAL_REPO_TESTS === "1"
  && Boolean(referenceRoot)
  && existsSync(referenceRoot ?? "");
const describeReal = enabled ? describe : describe.skip;

describeReal("optional real workflow PR replay", () => {
  it.each(["pr-235", "pr-245", "pr-239", "pr-244"])(
    "%s fails closed with an explicit missing trusted architecture config",
    (reference) => {
      const repository = manifest.repositories.find((item: { id: string }) => item.id === "loopx-workflow");
      const revision = repository.revisions.find((item: { reference: string }) => item.reference === reference);
      const cwd = join(referenceRoot!, repository.path);
      expect(existsSync(cwd)).toBe(true);

      const result = inspectSnapshot({
        cwd,
        repository: `loopx-workflow/${reference}`,
        configBaseOid: revision.oid,
        baseOid: revision.parent_oids[0],
        targetKind: "commit",
        targetOid: revision.oid,
        capturedAt: "2026-12-29T02:00:00Z",
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      const report = expectValidInputError(result.report);
      expect(report.analysis_status).toBe("input_error");
      expect(report.missing).toContain(".seg/architecture.yaml");
      expect(report.snapshot.target_content_oid).toBe(revision.oid);
      expect(report.snapshot.config_base_oid).toBe(revision.oid);
    },
  );

  it("derives Q4 minimal gateway counterexamples from the fixed PR 245 source", () => {
    const repository = manifest.repositories.find((item: { id: string }) => item.id === "loopx-workflow");
    const revision = repository.revisions.find((item: { reference: string }) => item.reference === "pr-245");
    const cwd = join(referenceRoot!, repository.path);
    const config = neutralConfig("offline-q4-pr245");
    config.architecture = {
      schema_version: "seg_architecture_v1",
      project: { id: "offline-q4-pr245", coverage_entrypoints: [] },
      layers: [{ id: "review", paths: ["lib/review/**", "lib/workflows/**"], may_depend_on: [] }],
      formal_invariants: {
        non_bypass_gateways: [{
          id: "INV-Q4-PR245",
          from_layers: ["review"],
          protected_sink_pattern: "sh\\(['\"]gh['\"]",
          must_pass_through: ["lib/adapters/gh.js"],
        }],
      },
    };

    const analysis = analyzeArchitecture({ cwd, targetOid: revision.oid, config });
    const bypasses = analysis.violations.filter((violation) =>
      violation.code === "gateway_bypass" && violation.invariant_id === "INV-Q4-PR245");
    expect(bypasses).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: ["lib/review/cache-store.js"],
        edges: [],
        line: 99,
      }),
      expect.objectContaining({
        path: ["lib/review/packet.js"],
        edges: [],
        line: 146,
      }),
    ]));
    expect(analysis.findings.filter((finding) => finding.rule_id === "arch.adapter-bypass-surface"))
      .toHaveLength(bypasses.length);
  });
});
