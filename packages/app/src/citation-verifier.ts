import type {
  AstOraclePort, CitationLocator, CitationResult, ResolvedCitationAnchor, SnapshotBinding,
} from "@seg/core";
import { InputError } from "@seg/app/errors";
import { createGitCitationReader, type CitationGitReader } from "./citation-git-reader.js";
import { indexSymbols, locateSymbol, supportedLanguage, type SymbolIndex } from "./citation-symbols.js";

export interface CitationVerdict {
  schema_version?: "seg_llm_adjudication_v1" | string;
  snapshot_id: string;
  repository?: string;
  pr_number?: number;
  head_oid?: string;
  citations: CitationLocator[];
}

export interface VerifyCitationsRequest {
  verdict: unknown;
  snapshot: SnapshotBinding;
  expectedPrNumber?: number;
  cwd?: string;
  reader?: CitationGitReader;
  oracle: AstOraclePort;
}

type InvalidReason = string;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InputError("invalid_citation_verdict", "verdict must be an object");
  }
  return value as Record<string, unknown>;
}

function optionalString(item: Record<string, unknown>, field: string): string | undefined {
  const value = item[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new InputError("invalid_citation_verdict", `${field} must be a non-empty string`);
  }
  return value;
}

function optionalPositiveInteger(item: Record<string, unknown>, field: string): number | undefined {
  const value = item[field];
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new InputError("invalid_citation_verdict", `${field} must be a positive integer`);
  }
  return value as number;
}

export function parseCitationVerdict(input: unknown): CitationVerdict {
  const value = record(input);
  const schemaVersion = optionalString(value, "schema_version");
  const snapshotId = optionalString(value, "snapshot_id");
  const citations = value.citations;
  if (!snapshotId || !Array.isArray(citations)) {
    throw new InputError("invalid_citation_verdict", "verdict requires snapshot_id and citations[]");
  }
  const parsed = citations.map((entry): CitationLocator => {
    const item = record(entry);
    const citationId = optionalString(item, "citation_id");
    if (!citationId) throw new InputError("invalid_citation_verdict", "citation_id is required");
    return {
      citation_id: citationId,
      path: optionalString(item, "path"),
      revision: optionalString(item, "revision"),
      snapshot_id: optionalString(item, "snapshot_id"),
      repository: optionalString(item, "repository"),
      head_oid: optionalString(item, "head_oid"),
      blob_oid: optionalString(item, "blob_oid"),
      symbol: optionalString(item, "symbol"),
      start_line: optionalPositiveInteger(item, "start_line"),
      end_line: optionalPositiveInteger(item, "end_line"),
      pr_number: optionalPositiveInteger(item, "pr_number"),
    };
  });
  return {
    ...(schemaVersion ? { schema_version: schemaVersion } : {}),
    snapshot_id: snapshotId,
    repository: optionalString(value, "repository"),
    pr_number: optionalPositiveInteger(value, "pr_number"),
    head_oid: optionalString(value, "head_oid"),
    citations: parsed,
  };
}

function resolveRevision(citation: CitationLocator, snapshot: SnapshotBinding): string | InvalidReason {
  const revision = citation.revision ?? "target";
  if (revision === "head" || revision === "target") {
    return snapshot.target_content_oid ?? "revision_mismatch";
  }
  if (revision === "base") {
    return snapshot.diff_base_oid ?? snapshot.config_base_oid ?? "revision_mismatch";
  }
  const allowed = [snapshot.target_content_oid, snapshot.diff_base_oid, snapshot.config_base_oid]
    .filter((oid): oid is string => Boolean(oid));
  return allowed.includes(revision) ? revision : "revision_mismatch";
}

function lineCount(source: string): number {
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

export async function verifyCitations(request: VerifyCitationsRequest): Promise<CitationResult> {
  const verdict = parseCitationVerdict(request.verdict);
  const snapshot = request.snapshot;
  if (!snapshot || typeof snapshot.snapshot_id !== "string" || !snapshot.repository) {
    throw new InputError("invalid_snapshot_binding", "snapshot_id and repository are required");
  }
  if (!snapshot.target_content_oid) {
    throw new InputError("invalid_snapshot_binding", "a target tree/commit is required for citation verification");
  }
  const reader = request.reader ?? createGitCitationReader(request.cwd ?? process.cwd());
  const indexes = new Map<string, Promise<SymbolIndex | undefined>>();
  const results: CitationResult["citations"] = [];

  for (const citation of verdict.citations) {
    const fail = (reason: string) => {
      results.push({ citation_id: citation.citation_id, valid: false, reason });
    };
    if (verdict.snapshot_id !== snapshot.snapshot_id) {
      fail("snapshot_mismatch");
      continue;
    }
    if (verdict.head_oid && verdict.head_oid !== snapshot.target_content_oid) {
      fail("head_oid_mismatch");
      continue;
    }
    if ((verdict.repository && verdict.repository !== snapshot.repository)
      || (citation.repository && citation.repository !== snapshot.repository)) {
      fail("repository_mismatch");
      continue;
    }
    const expectedPr = snapshot.pr_number ?? request.expectedPrNumber;
    const conflictingBindings = snapshot.pr_number !== undefined
      && request.expectedPrNumber !== undefined
      && snapshot.pr_number !== request.expectedPrNumber;
    if (conflictingBindings
      || (expectedPr && verdict.pr_number && verdict.pr_number !== expectedPr)
      || (expectedPr && citation.pr_number && citation.pr_number !== expectedPr)) {
      fail("pr_number_mismatch");
      continue;
    }
    if (!expectedPr && (verdict.pr_number !== undefined || citation.pr_number !== undefined)) {
      fail("pr_number_unverified");
      continue;
    }
    if (citation.snapshot_id && citation.snapshot_id !== snapshot.snapshot_id
      || citation.head_oid && citation.head_oid !== snapshot.target_content_oid) {
      fail(citation.head_oid && citation.head_oid !== snapshot.target_content_oid ? "head_oid_mismatch" : "snapshot_mismatch");
      continue;
    }
    const revision = resolveRevision(citation, snapshot);
    if (revision === "revision_mismatch") {
      fail(revision);
      continue;
    }
    if (!citation.path) {
      fail("path_missing");
      continue;
    }
    if (citation.start_line !== undefined && citation.end_line !== undefined && citation.end_line < citation.start_line) {
      fail("invalid_line_range");
      continue;
    }

    const object = await reader.read(revision, citation.path);
    if (object.status !== "blob") {
      fail(object.status === "non_blob" ? "path_not_blob" : object.status === "missing" ? "path_missing" : "git_object_unavailable");
      continue;
    }
    if (citation.blob_oid && citation.blob_oid !== object.entry.oid) {
      fail("blob_oid_mismatch");
      continue;
    }
    let symbolIndex: SymbolIndex | undefined;
    if (citation.symbol) {
      if (!supportedLanguage(citation.path)) {
        fail("language_unresolved");
        continue;
      }
      const cacheKey = `${revision}\0${citation.path}`;
      let pending = indexes.get(cacheKey);
      if (!pending) {
        pending = request.oracle.parse({ path: citation.path, source: object.source })
          .then((parsed) => indexSymbols(parsed, object.source))
          .catch(() => undefined);
        indexes.set(cacheKey, pending);
      }
      symbolIndex = await pending;
      if (!symbolIndex) {
        fail("parse_error");
        continue;
      }
      if (locateSymbol(symbolIndex, citation.symbol, undefined, undefined) === "symbol_not_found") {
        fail("symbol_not_found");
        continue;
      }
    }
    const totalLines = lineCount(object.source);
    if ((citation.start_line ?? 1) > totalLines || (citation.end_line ?? citation.start_line ?? 1) > totalLines) {
      fail("line_range_out_of_bounds");
      continue;
    }
    if (citation.symbol && symbolIndex) {
      const located = locateSymbol(symbolIndex, citation.symbol, citation.start_line, citation.end_line);
      if (located !== "found") {
        fail(located);
        continue;
      }
    }

    const anchor: ResolvedCitationAnchor = {
      path: citation.path,
      revision,
      blob_oid: object.entry.oid,
      repository: snapshot.repository,
      ...(citation.symbol ? { symbol: citation.symbol } : {}),
      ...(citation.start_line !== undefined ? { start_line: citation.start_line } : {}),
      ...(citation.end_line !== undefined ? { end_line: citation.end_line } : {}),
      ...((citation.pr_number ?? expectedPr) ? { pr_number: citation.pr_number ?? expectedPr } : {}),
    };
    results.push({ citation_id: citation.citation_id, valid: true, resolved_anchor: anchor });
  }

  return {
    schema_version: "seg_citation_check_v1",
    snapshot_id: snapshot.snapshot_id,
    all_valid: results.every((item) => item.valid),
    citations: results,
  };
}
