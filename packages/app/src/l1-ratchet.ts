import { TextDecoder } from "node:util";
import type { Finding } from "@seg/core";
import { listTreeEntries, readBlobBuffer, type GitTreeEntry } from "@seg/infra";
import { asList, asRecord } from "./architecture-layers.js";
import { l1Finding, uniqueStrings } from "./l1-findings.js";
import type { AnalyzeL1GovernanceRequest, L1SectionResult } from "./l1-types.js";
import {
  countSourceMetrics,
  isExpiredDate,
  parseShortcutMarkers,
  validCalendarDate,
  type SourceMetrics,
} from "./source-metrics.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

export function analyzeRatchet(
  request: AnalyzeL1GovernanceRequest,
  entries: Map<string, GitTreeEntry>,
): L1SectionResult {
  const settings = asRecord(asRecord(request.config.budgets.module_ratchet));
  const ceilings = asRecord(settings.ceilings);
  const asOf = request.asOf ?? new Date().toISOString().slice(0, 10);
  const findings: Finding[] = [];
  const notMeasured: string[] = [];
  const authorized = new Set<string>();
  const configEntry = entries.get(".seg/budgets.yaml");

  for (const value of asList(settings.base_authorized_splits)) {
    const auth = asRecord(value);
    const path = typeof value === "string" ? value : typeof auth.path === "string" ? auth.path : "<missing-path>";
    const rawExpires = auth.expires;
    const expires = typeof rawExpires === "string" ? rawExpires : undefined;
    const reason = typeof auth.reason === "string" ? auth.reason.trim() : "";
    const errors: string[] = [];
    if (typeof value !== "object" || value === null || Array.isArray(value)) errors.push("malformed_entry");
    if (!Object.hasOwn(ceilings, path)) errors.push("unknown_path");
    if (!expires) errors.push("missing_expires");
    else if (!validCalendarDate(expires)) errors.push("invalid_expires");
    if (!reason) errors.push("missing_reason");

    if (errors.length > 0) {
      findings.push(shortcutFinding(
        request, configEntry, ".seg/budgets.yaml", 1,
        `invalid base_authorized_splits for ${path}: ${errors.join(",")}`
          + `${rawExpires !== undefined ? ` (expires=${String(rawExpires)})` : ""}`,
      ));
      continue;
    }
    if (isExpiredDate(expires!, asOf)) {
      findings.push(shortcutFinding(
        request, configEntry, ".seg/budgets.yaml", 1,
        `temporary split authorization for ${path} expired on ${expires}`,
      ));
      continue;
    }
    authorized.add(path);
  }

  const baseEntries = request.diffBaseOid ? listTreeEntries(request.cwd, request.diffBaseOid) : undefined;
  for (const path of Object.keys(ceilings).sort()) {
    const entry = entries.get(path);
    const ceiling = asRecord(ceilings[path]);
    if (!entry) continue;
    const text = readText(request, entry, notMeasured);
    if (text === undefined) continue;
    const metrics = countSourceMetrics(text, path);
    for (const marker of parseShortcutMarkers(text)) {
      if (marker.errors.length > 0) {
        findings.push(shortcutFinding(
          request, entry, path, marker.line,
          `${path}:${marker.line} malformed seg-shortcut: ${marker.errors.join(",")}`
            + `${marker.expires ? ` (expires=${marker.expires})` : ""}`,
        ));
      } else if (isExpiredDate(marker.expires!, asOf)) {
        findings.push(shortcutFinding(
          request, entry, path, marker.line,
          `${path}:${marker.line} seg-shortcut expired on ${marker.expires}`,
        ));
      } else {
        authorized.add(path);
      }
    }
    if (authorized.has(path)) continue;

    const baseEntry = baseEntries?.get(path);
    let baseMetrics: SourceMetrics | undefined;
    if (baseEntry && baseEntry.oid !== entry.oid) {
      const baseText = readText(request, baseEntry, notMeasured, true);
      if (baseText !== undefined) baseMetrics = countSourceMetrics(baseText, path);
    } else if (baseEntry) {
      baseMetrics = metrics;
    }
    addCeilingFindings(request, entry, path, ceiling, metrics, baseMetrics, findings);
  }

  const ordered = [...findings];
  ordered.sort((left, right) => {
    const priority = Number(right.title.startsWith("new or increased"))
      - Number(left.title.startsWith("new or increased"));
    return priority || left.evidence[0]!.uri.localeCompare(right.evidence[0]!.uri);
  });
  return { findings: ordered, not_measured: uniqueStrings(notMeasured) };
}

function addCeilingFindings(
  request: AnalyzeL1GovernanceRequest,
  entry: GitTreeEntry,
  path: string,
  ceiling: Record<string, unknown>,
  metrics: SourceMetrics,
  base: SourceMetrics | undefined,
  findings: Finding[],
): void {
  const checks = [
    { key: "max_code_lines", actual: metrics.codeLines, base: base?.codeLines, lines: metrics.codeLineNumbers },
    { key: "max_functions", actual: metrics.functions, base: base?.functions, lines: metrics.functionLines },
  ] as const;
  for (const check of checks) {
    const limit = ceiling[check.key];
    if (typeof limit !== "number" || check.actual <= limit) continue;
    const increased = base === undefined || check.actual > (check.base ?? 0);
    const line = check.lines[limit] ?? 1;
    const finding = l1Finding(
      "ratchet.module-ceiling-exceeded",
      `${increased ? "new or increased" : "pre-existing"} module ceiling violation: `
        + `${path} ${check.key} ${check.actual} > ${limit}`,
      { path, revision: request.targetOid, line, entry },
    );
    findings.push(finding);
  }
}

function shortcutFinding(
  request: AnalyzeL1GovernanceRequest,
  entry: GitTreeEntry | undefined,
  path: string,
  line: number,
  title: string,
): Finding {
  return l1Finding(
    "ratchet.shortcut-expired-or-malformed",
    title,
    { path, revision: request.targetOid, line, entry },
  );
}

function readText(
  request: AnalyzeL1GovernanceRequest,
  entry: GitTreeEntry,
  notMeasured: string[],
  baseline = false,
): string | undefined {
  try {
    return decoder.decode(readBlobBuffer(request.cwd, entry.oid));
  } catch {
    notMeasured.push(`${baseline ? "ratchet_base_source_not_measured" : "ratchet_source_not_measured"}:${entry.path}`);
    return undefined;
  }
}
