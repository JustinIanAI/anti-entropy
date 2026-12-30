import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import {
  AMBIGUOUS_OBLIGATIONS_MAX_BYTES,
  ANALYSIS_STATUSES,
  DETECTOR_OUTCOMES,
  NODE_STATES,
  validateCitationResult,
  validateDag,
  validateReportSemantics,
  type EvaluationReport,
} from "@seg/core";

const root = resolve(import.meta.dirname, "../..");
const doc = readFileSync(resolve(root, "docs/design/04-seg-contracts-and-schemas-v1.0.md"), "utf8");
const jsonBlocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => JSON.parse(match[1]!));
const yamlBlocks = [...doc.matchAll(/```yaml\n([\s\S]*?)```/g)].map((match) => parseYaml(match[1]!));
const executableSchema = JSON.parse(readFileSync(resolve(root, "schemas/seg-protocols-v1.schema.json"), "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateProtocol = ajv.compile(executableSchema);

function validReport(): EvaluationReport {
  return structuredClone(jsonBlocks[1]) as EvaluationReport;
}

function expectInvalid(value: unknown): void {
  expect(validateProtocol(value), JSON.stringify(validateProtocol.errors?.slice(0, 3))).toBe(false);
}

describe("executable protocol schemas", () => {
  it("keeps the Markdown schema and executable JSON identical", () => {
    expect(jsonBlocks[0]).toEqual(executableSchema);
  });

  it("accepts every valid protocol example in document order", () => {
    expect(jsonBlocks).toHaveLength(5);
    for (const example of jsonBlocks.slice(1)) {
      expect(validateProtocol(example), JSON.stringify(validateProtocol.errors?.slice(0, 3))).toBe(true);
    }
  });

  it("accepts all four documented .seg configuration examples", () => {
    const files = ["seg-architecture-v1", "seg-capabilities-v1", "seg-budgets-v1", "seg-review-v1"];
    expect(yamlBlocks).toHaveLength(4);
    yamlBlocks.forEach((example, index) => {
      const schema = JSON.parse(readFileSync(resolve(root, `schemas/${files[index]}.schema.json`), "utf8"));
      const validate = ajv.getSchema(schema.$id) ?? ajv.compile(schema);
      expect(validate(example), JSON.stringify(validate.errors?.slice(0, 3))).toBe(true);
    });
  });

  it.each(["seg-architecture-v1", "seg-capabilities-v1", "seg-budgets-v1", "seg-review-v1"])(
    "rejects unknown versions and fields in %s config",
    (name) => {
      const schema = JSON.parse(readFileSync(resolve(root, `schemas/${name}.schema.json`), "utf8"));
      const validate = ajv.getSchema(schema.$id) ?? ajv.compile(schema);
      const example = structuredClone(yamlBlocks[["seg-architecture-v1", "seg-capabilities-v1", "seg-budgets-v1", "seg-review-v1"].indexOf(name)]);
      expect(validate({ ...example, schema_version: "unknown" })).toBe(false);
      expect(validate({ ...example, unknown_setting: true })).toBe(false);
    },
  );

  it.each([
    ["unknown schema version", { schema_version: "seg_unknown_v9" }],
    ["unknown report field", { ...validReport(), unexpected: true }],
    ["missing snapshot", (() => { const report = validReport(); delete (report as Partial<EvaluationReport>).snapshot; return report; })()],
    ["invalid status", { ...validReport(), analysis_status: "CLEAN" }],
    ["empty workflow items", { ...jsonBlocks[3], items: [] }],
    ["empty evidence", { ...validReport(), findings: [{ ...validReport().findings[0]!, evidence: [] }] }],
    ["empty blueprint steps", { ...validReport(), root_causes: [{ ...validReport().root_causes[0]!, remediation_blueprint: { ...validReport().root_causes[0]!.remediation_blueprint, ordered_steps: [] } }] }],
    ["bad evidence kind", { ...validReport(), findings: [{ ...validReport().findings[0]!, evidence: [{ ...validReport().findings[0]!.evidence[0]!, kind: "guess" }] }] }],
    ["bad similarity", { ...validReport(), findings: [{ ...validReport().findings[0]!, evidence: [{ ...validReport().findings[0]!.evidence[0]!, ast_jaccard: 1.1 }] }] }],
    ["bad fingerprint", { ...validReport(), findings: [{ ...validReport().findings[0]!, fingerprint: "bad" }] }],
  ])("rejects %s", (_name, value) => {
    expectInvalid(value);
  });

  it("allows unresolved snapshot OIDs only for input_error reports", () => {
    const report = validReport();
    report.analysis_status = "input_error";
    report.snapshot.config_base_oid = null;
    report.snapshot.diff_base_oid = null;
    report.snapshot.target_content_oid = null;
    report.missing = ["config_base_oid", "diff_base_oid", "target_content_oid"];
    report.guidance.recommended_route = "fix_input_source";

    expect(validateProtocol(report), JSON.stringify(validateProtocol.errors?.slice(0, 3))).toBe(true);
    expect(validateReportSemantics(report)).toEqual([]);
    expectInvalid({ ...validReport(), snapshot: { ...validReport().snapshot, config_base_oid: null } });
    expectInvalid({ ...report, snapshot: { ...report.snapshot, config_base_oid: "not-an-oid" } });
  });

  it("validates LLM adjudication input and citation output", () => {
    const input = {
      schema_version: "seg_llm_adjudication_v1",
      snapshot_id: "snap-1",
      repository: "acme/widgets",
      pr_number: 56,
      head_oid: "a".repeat(40),
      citations: [{
        citation_id: "c1", path: "src/a.ts", snapshot_id: "snap-1", repository: "acme/widgets",
        head_oid: "a".repeat(40), blob_oid: "b".repeat(40), start_line: 3, end_line: 8,
      }],
    };
    const output = {
      schema_version: "seg_citation_check_v1",
      snapshot_id: "snap-1",
      all_valid: true,
      citations: [{ citation_id: "c1", valid: true, resolved_anchor: { path: "src/a.ts", revision: "abc123", repository: "acme/widgets", start_line: 3, end_line: 8 } }],
    };
    expect(validateProtocol(input)).toBe(true);
    expect(validateProtocol(output)).toBe(true);
    expect(validateCitationResult(output)).toEqual([]);
    expectInvalid({ ...input, citations: [{ citation_id: "c1", unknown: true }] });
    expectInvalid({ ...output, citations: [{ citation_id: "c1", valid: false }] });
    expect(validateCitationResult({ ...output, all_valid: false })).not.toEqual([]);
  });
});

describe("report and DAG semantic invariants", () => {
  it("enforces verify tree count conservation", () => {
    const report = validReport();
    expect(validateReportSemantics(report)).toEqual([]);
    report.verify_tree_summary.total_nodes += 1;
    expect(validateReportSemantics(report).join("\n")).toContain("total_nodes");
  });

  it("rejects dangling root cause, symptom and finding references", () => {
    const missingSymptom = validReport();
    missingSymptom.root_causes[0]!.symptom_finding_ids = ["missing"];
    expect(validateReportSemantics(missingSymptom).join("\n")).toContain("symptom_finding_ids");

    const missingRoot = validReport();
    missingRoot.findings[0]!.folded_into_root_cause_id = "missing";
    expect(validateReportSemantics(missingRoot).join("\n")).toContain("folded_into_root_cause_id");
  });

  it("keeps NodeState, AnalysisStatus and DetectorOutcome distinct", () => {
    expect(NODE_STATES).toEqual(["CLEAN", "VERIFIED_FACT", "AMBIGUOUS_SLICE"]);
    expect(ANALYSIS_STATUSES).toEqual(["clean", "entropy_detected", "ambiguous_needs_host_llm", "input_error"]);
    expect(DETECTOR_OUTCOMES).toEqual(["fact", "candidate", "insufficient", "error"]);
  });

  it("validates unique DAG ids, closed references and cycles", () => {
    expect(validateDag([
      { id: "a", depends_on: [] },
      { id: "b", depends_on: ["a"] },
      { id: "c", depends_on: ["a", "b"] },
    ])).toEqual([]);
    expect(validateDag([{ id: "a", depends_on: [] }, { id: "a", depends_on: [] }]).join("\n")).toContain("duplicate");
    expect(validateDag([{ id: "a", depends_on: ["missing"] }]).join("\n")).toContain("unknown");
    expect(validateDag([{ id: "a", depends_on: ["b"] }, { id: "b", depends_on: ["a"] }]).join("\n")).toContain("cycle");
  });

  function obligation(id: string, question: string) {
    return {
      obligation_id: id,
      tree_node_id: "L1.test",
      question_for_host_llm: question,
      goal_alignment_check: "goal",
      slice_bytes: 1,
      candidate_locators: [],
    };
  }

  it("enforces both per-slice and total UTF-8 obligation budgets", () => {
    const report = validReport();
    const base = obligation("obl-1", "");
    const overhead = Buffer.byteLength(JSON.stringify([base]), "utf8");
    base.question_for_host_llm = "x".repeat(AMBIGUOUS_OBLIGATIONS_MAX_BYTES - overhead);
    report.ambiguous_obligations = [base];
    expect(Buffer.byteLength(JSON.stringify(report.ambiguous_obligations), "utf8")).toBe(10240);
    expect(validateReportSemantics(report)).toEqual([]);

    base.question_for_host_llm += "x";
    expect(Buffer.byteLength(JSON.stringify(report.ambiguous_obligations), "utf8")).toBe(10241);
    expect(validateReportSemantics(report).join("\n")).toContain("10240");

    const unicode = obligation("obl-2", "界".repeat(4000));
    report.ambiguous_obligations = [base, unicode];
    expect(validateReportSemantics(report).join("\n")).toContain("not_measured");
  });
});
