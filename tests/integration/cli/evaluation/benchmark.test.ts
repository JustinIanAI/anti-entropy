import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stableStringify } from "@seg/core";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const script = join(root, "scripts/evaluate-benchmark.mjs");
const tsxLoader = join(root, "node_modules/tsx/dist/loader.mjs");
const FROZEN_THRESHOLD_HASH = sha256({
  finding_precision: 0.92,
  pr_precision: 0.9,
  fpr: 0.05,
  folding_pilot: 0.85,
  folding_full: 0.9,
  citation_validity: 1,
  preserve_loss: 0,
  p95_max_regression_ratio: 1.1,
  fpr_zero_event_min_n: 59,
  obligation_limit_bytes: 10240,
});

function sha256(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function run(args: string[], cwd: string) {
  return spawnSync(process.execPath, [
    "--conditions=development",
    "--import",
    tsxLoader,
    script,
    ...args,
  ], { cwd, encoding: "utf8" });
}

function writeJson(cwd: string, name: string, value: unknown): string {
  const path = join(cwd, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

function negativeLabels() {
  return {
    negative_pr: true,
    expected_findings: [],
    expected_root_groups: [],
    preserve_anchors: [],
    citation_ids: [],
  };
}

function prediction(caseId: string) {
  return {
    case_id: caseId,
    findings: [],
    root_cause_groups: [],
    preserve: [],
    citations: [],
    timings: { total_ms: 5 },
    token_usage: { total: 0 },
  };
}

function bundle(variant: "m1" | "m2") {
  return {
    schema_version: "seg_prediction_bundle_v1",
    variant,
    engine_revision: `${variant}-actual-revision`,
    predictions: [prediction("case-1")],
  };
}

function manifest(evidenceClass = "synthetic_self_test", external = false) {
  const labels = negativeLabels();
  return {
    schema_version: "seg_evaluation_manifest_v1",
    benchmark_id: "cli-benchmark",
    evidence_class: evidenceClass,
    cases: [external ? { case_id: "case-1", labels_ref: "labels.json" } : { case_id: "case-1", labels }],
    label_panel_hash: sha256([{ case_id: "case-1", labels }]),
    evaluation_order: ["case-1"],
    engine_revisions: { m1: "m1-actual-revision", m2: "m2-actual-revision" },
    independent_holdout: external,
    annotation_development_separated: external,
    blind_judge: external,
    annotator_count: external ? 2 : undefined,
    threshold_set_hash: external ? FROZEN_THRESHOLD_HASH : undefined,
  };
}

function fixture(cwd: string, value = manifest()) {
  return {
    manifest: writeJson(cwd, "manifest.json", value),
    m1: writeJson(cwd, "m1.json", bundle("m1")),
    m2: writeJson(cwd, "m2.json", bundle("m2")),
  };
}

describe("evaluate-benchmark CLI", () => {
  it("runs from frozen files to stdout without writing a report and keeps synthetic promotion blocked", () => {
    const cwd = mkdtempSync(join(tmpdir(), "seg-eval-cli-"));
    const paths = fixture(cwd);
    const before = readdirSync(cwd).sort();
    const result = run([
      "--manifest", paths.manifest,
      "--m1", paths.m1,
      "--m2", paths.m2,
    ], cwd);
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      schema_version: "seg_evaluation_report_v1",
      benchmark_id: "cli-benchmark",
      evidence_class: "synthetic_self_test",
      promotion_eligible: false,
      external_evidence_status: "blocked",
    });
    expect(report.manifest.raw_sha256).toBe(createHash("sha256")
      .update(readFileSync(paths.manifest, "utf8"))
      .digest("hex"));
    expect(readdirSync(cwd).sort()).toEqual(before);
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["eval:benchmark"])
      .toBe("node scripts/evaluate-benchmark.mjs");
  });

  it("blocks an external manifest until labels are explicitly supplied and never echoes label content", () => {
    const cwd = mkdtempSync(join(tmpdir(), "seg-eval-labels-"));
    const externalManifest = manifest("external_blind", true);
    const paths = fixture(cwd, externalManifest);
    const blocked = run([
      "--manifest", paths.manifest,
      "--m1", paths.m1,
      "--m2", paths.m2,
    ], cwd);
    expect(blocked.status).toBe(0);
    expect(JSON.parse(blocked.stdout)).toMatchObject({
      status: "blocked",
      reason: "external_labels_required",
    });

    const secretLabels = { ...negativeLabels(), secret_marker: "label-secret-do-not-print" };
    const labelsPath = writeJson(cwd, "labels.json", { "case-1": secretLabels });
    externalManifest.label_panel_hash = sha256([{ case_id: "case-1", labels: secretLabels }]);
    writeFileSync(paths.manifest, `${JSON.stringify(externalManifest, null, 2)}\n`);
    const sealed = run([
      "--manifest", paths.manifest,
      "--labels", labelsPath,
      "--m1", paths.m1,
      "--m2", paths.m2,
    ], cwd);
    expect(sealed.status, `${sealed.stderr}\n${sealed.stdout}`).toBe(0);
    const report = JSON.parse(sealed.stdout);
    expect(report.external_evidence_status).toBe("attested");
    expect(JSON.stringify(report)).not.toContain("label-secret-do-not-print");
    expect(JSON.stringify(report)).not.toContain("secret_marker");
  });

  it("returns input_error for malformed predictions and exit 2 for unsupported format", () => {
    const cwd = mkdtempSync(join(tmpdir(), "seg-eval-errors-"));
    const paths = fixture(cwd);
    const bad = bundle("m1");
    bad.predictions[0]!.token_usage.total = -1;
    writeFileSync(paths.m1, JSON.stringify(bad));
    const invalid = run([
      "--manifest", paths.manifest,
      "--m1", paths.m1,
      "--m2", paths.m2,
    ], cwd);
    expect(invalid.status).toBe(1);
    expect(JSON.parse(invalid.stdout)).toMatchObject({
      status: "input_error",
      reason: "negative_tokens",
    });

    const usage = run([
      "--manifest", paths.manifest,
      "--m1", paths.m2,
      "--m2", paths.m2,
      "--format", "markdown",
    ], cwd);
    expect(usage.status).toBe(2);
  });
});
