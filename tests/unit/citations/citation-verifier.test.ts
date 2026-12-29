import { describe, expect, it } from "vitest";
import { createTreeSitterAstOracle } from "@seg/infra";
import { verifyCitations, type CitationGitReader } from "@seg/app";

const TARGET = "c".repeat(40);
const BASE = "b".repeat(40);
const OTHER = "d".repeat(40);
const BLOB = "e".repeat(40);
const oracle = createTreeSitterAstOracle();

const TS_SOURCE = `export function safeState(value: string): string {
  const normalized = value.trim();
  return normalized;
}

export function unrelated(): void {
  console.log("unrelated");
}
`;
const PY_SOURCE = `class StateOwner:
    def commit(self, value):
        return value
`;
const JS_SOURCE = `class Gateway {
  read(value) {
    return value;
  }
}
`;

function snapshot() {
  return {
    snapshot_id: "snapshot-citation-1",
    repository: "acme/widgets",
    config_base_oid: BASE,
    diff_base_oid: BASE,
    target_kind: "remote_pr_head" as const,
    target_content_oid: TARGET,
    captured_at: "2026-12-29T00:00:00Z",
  };
}

function fakeReader(files: Record<string, Record<string, string | null>>): CitationGitReader {
  return {
    async read(revision, path) {
      const source = files[revision]?.[path];
      if (source === undefined) return { status: "missing" };
      if (source === null) return { status: "non_blob" };
      return { status: "blob", entry: { oid: BLOB, type: "blob" }, source };
    },
  };
}

function verdict(citations: Array<Record<string, unknown>>) {
  return {
    schema_version: "seg_llm_adjudication_v1",
    snapshot_id: "snapshot-citation-1",
    repository: "acme/widgets",
    pr_number: 123,
    head_oid: TARGET,
    citations,
  };
}

async function verify(
  citations: Array<Record<string, unknown>>,
  options: {
    reader?: CitationGitReader;
    verdict?: Record<string, unknown>;
    expectedPrNumber?: number | null;
    snapshotPrNumber?: number;
  } = {},
) {
  return verifyCitations({
    verdict: options.verdict ?? verdict(citations),
    snapshot: {
      ...snapshot(),
      ...(options.snapshotPrNumber === undefined ? {} : { pr_number: options.snapshotPrNumber }),
    },
    ...(options.expectedPrNumber === null
      ? {}
      : { expectedPrNumber: options.expectedPrNumber ?? 123 }),
    reader: options.reader ?? fakeReader({ [TARGET]: { "src/state.ts": TS_SOURCE, "src/owner.py": PY_SOURCE, "src/gateway.js": JS_SOURCE } }),
    oracle,
  });
}

function citation(overrides: Record<string, unknown> = {}) {
  return {
    citation_id: "cite-valid",
    path: "src/state.ts",
    revision: TARGET,
    symbol: "safeState",
    start_line: 1,
    end_line: 3,
    pr_number: 123,
    repository: "acme/widgets",
    ...overrides,
  };
}

describe("physical citation verification", () => {
  it("accepts real TS, Python method and JS class method anchors from blob contents", async () => {
    const result = await verify([
      citation({ blob_oid: BLOB }),
      citation({ citation_id: "cite-py", path: "src/owner.py", symbol: "StateOwner.commit", start_line: 2, end_line: 3 }),
      citation({ citation_id: "cite-js", path: "src/gateway.js", symbol: "Gateway.read", start_line: 2, end_line: 4 }),
      citation({ citation_id: "cite-reference", symbol: "normalized", start_line: 2, end_line: 2 }),
    ]);

    expect(result.all_valid).toBe(true);
    expect(result.citations.map((item) => item.valid)).toEqual([true, true, true, true]);
    expect(result.citations[0]?.resolved_anchor).toMatchObject({ path: "src/state.ts", revision: TARGET, blob_oid: BLOB });
  });

  it("rejects every tested hallucination class item by item", async () => {
    const reader = fakeReader({ [TARGET]: {
      "src/state.ts": TS_SOURCE,
      "src/owner.py": PY_SOURCE,
      "src/gateway.js": JS_SOURCE,
      "src/directory": null,
    } });
    const result = await verify([
      citation(),
      citation({ citation_id: "fake-path", path: "src/not-there.ts" }),
      citation({ citation_id: "path-not-blob", path: "src/directory" }),
      citation({ citation_id: "fake-blob", blob_oid: "f".repeat(40) }),
      citation({ citation_id: "fake-symbol", symbol: "nonexistentSymbol" }),
      citation({ citation_id: "out-of-bounds", start_line: 90, end_line: 99 }),
      citation({ citation_id: "wrong-lines", start_line: 3, end_line: 5 }),
      citation({ citation_id: "wrong-revision", revision: OTHER }),
      citation({ citation_id: "wrong-snapshot", snapshot_id: "snapshot-other" }),
      citation({ citation_id: "wrong-head", head_oid: OTHER }),
      citation({ citation_id: "wrong-pr", pr_number: 999 }),
      citation({ citation_id: "wrong-repository", repository: "acme/other" }),
    ], { reader });

    expect(result.all_valid).toBe(false);
    expect(result.citations).toHaveLength(12);
    expect(result.citations.map((item) => item.valid)).toEqual([true, ...Array(11).fill(false)]);
    expect(result.citations.slice(1).map((item) => item.reason)).toEqual([
      "path_missing",
      "path_not_blob",
      "blob_oid_mismatch",
      "symbol_not_found",
      "line_range_out_of_bounds",
      "line_outside_symbol",
      "revision_mismatch",
      "snapshot_mismatch",
      "head_oid_mismatch",
      "pr_number_mismatch",
      "repository_mismatch",
    ]);
    expect(result.all_valid).toBe(result.citations.every((item) => item.valid));
    const negativeAnchors = result.citations.slice(1);
    const intercepted = negativeAnchors.filter((item) => !item.valid).length;
    expect(intercepted / negativeAnchors.length).toBe(1);
  });

  it("does not trust PR numbers asserted by the verdict without an external binding", async () => {
    const result = await verify([citation()], { expectedPrNumber: null });

    expect(result.all_valid).toBe(false);
    expect(result.citations[0]).toMatchObject({ valid: false, reason: "pr_number_unverified" });
  });

  it("accepts the PR number persisted in the immutable snapshot and rejects conflicting explicit expectations", async () => {
    const bound = await verify([citation()], { expectedPrNumber: null, snapshotPrNumber: 123 });
    expect(bound.citations[0]?.valid).toBe(true);
    expect(bound.citations[0]?.resolved_anchor?.pr_number).toBe(123);

    const conflict = await verify([citation()], { snapshotPrNumber: 123, expectedPrNumber: 456 });
    expect(conflict.citations[0]).toMatchObject({ valid: false, reason: "pr_number_mismatch" });
  });

  it("marks unsupported languages and malformed ranges insufficient instead of guessing valid", async () => {
    const reader = fakeReader({ [TARGET]: { "src/unknown.zz": "safeState\n" } });
    const result = await verify([
      citation({ citation_id: "unknown-language", path: "src/unknown.zz" }),
      citation({ citation_id: "reversed-lines", start_line: 4, end_line: 2 }),
    ], { reader });

    expect(result.citations[0]).toMatchObject({ valid: false, reason: "language_unresolved" });
    expect(result.citations[1]).toMatchObject({ valid: false, reason: "invalid_line_range" });
  });

  it("allows a deleted symbol only from the explicitly bound base revision", async () => {
    const reader = fakeReader({
      [TARGET]: { "src/state.ts": "export const replacement = true;\n" },
      [BASE]: { "src/state.ts": "export function removedState() {\n  return true;\n}\n" },
    });
    const baseCitation = citation({ citation_id: "base-only", revision: BASE, symbol: "removedState", start_line: 1, end_line: 3 });
    const result = await verify([
      baseCitation,
      citation({ citation_id: "mixed-target", symbol: "removedState" }),
    ], { reader });

    expect(result.citations[0]?.valid).toBe(true);
    expect(result.citations[1]).toMatchObject({ valid: false, reason: "symbol_not_found" });
  });

  it("invalidates every item when the verdict snapshot or head is inconsistent", async () => {
    const wrongSnapshot = await verify([citation()], { verdict: verdict([citation()]) as Record<string, unknown> });
    const inconsistent = { ...verdict([citation()]), snapshot_id: "snapshot-other", head_oid: OTHER };
    const result = await verify([citation()], { verdict: inconsistent });

    expect(wrongSnapshot.citations[0]?.valid).toBe(true);
    expect(result.all_valid).toBe(false);
    expect(result.citations[0]?.reason).toBe("snapshot_mismatch");
  });
});
