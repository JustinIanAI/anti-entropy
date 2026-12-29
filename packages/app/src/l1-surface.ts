import { TextDecoder } from "node:util";
import { matchArchitectureGlob } from "@seg/core";
import { readBlobBuffer, type GitTreeEntry } from "@seg/infra";
import { asList, asRecord, stringList } from "./architecture-layers.js";
import { l1Finding, uniqueStrings } from "./l1-findings.js";
import type { AnalyzeL1GovernanceRequest, L1SectionResult } from "./l1-types.js";
import { countSourceMetrics } from "./source-metrics.js";

const decoder = new TextDecoder("utf-8", { fatal: true });
const SOURCE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py)$/;
const IO_IMPORT = /(?:from\s+|import\s*\()\s*["'](?:node:)?(?:fs|fs\/promises|child_process|http|https|net|sqlite)["']|from\s+["']@seg\/infra["']/;
const IO_CALL = /\b(?:readFileSync|writeFileSync|readFile|writeFile|execFileSync|spawnSync|execFile|spawn)\s*\(/;

export function analyzeSurface(
  request: AnalyzeL1GovernanceRequest,
  entries: Map<string, GitTreeEntry>,
): L1SectionResult {
  const findings = [];
  const notMeasured: string[] = [];
  for (const path of [...entries.keys()].sort()) {
    if (!SOURCE.test(path) || !isSurfacePath(request, path)) continue;
    const entry = entries.get(path)!;
    let text: string;
    try {
      text = decoder.decode(readBlobBuffer(request.cwd, entry.oid));
    } catch {
      notMeasured.push(`surface_source_not_measured:${path}`);
      continue;
    }
    const layer = surfaceLayer(request, path);
    const configured = layer?.file_code_lines_warning;
    const limit = typeof configured === "number" && configured > 0 ? configured : 300;
    const metrics = countSourceMetrics(text, path);
    if (metrics.codeLines > limit) {
      findings.push(l1Finding(
        "arch.surface-thickness-warning",
        `surface file ${path} has ${metrics.codeLines} effective code lines; warning budget is ${limit}`,
        { path, revision: request.targetOid, line: metrics.codeLineNumbers[limit] ?? 1, entry },
      ));
    }
    text.split(/\r?\n/).forEach((line, index) => {
      if (!IO_IMPORT.test(line) && !IO_CALL.test(line)) return;
      findings.push(l1Finding(
        "arch.surface-thickness-warning",
        `surface ${path} contains direct IO or infrastructure orchestration; keep adapters behind app/infra services`,
        { path, revision: request.targetOid, line: index + 1, entry },
      ));
    });
  }
  return { findings, not_measured: uniqueStrings(notMeasured) };
}

function isSurfacePath(request: AnalyzeL1GovernanceRequest, path: string): boolean {
  if (path.startsWith("packages/surfaces/") || path.startsWith("bin/")) return true;
  return surfaceLayer(request, path) !== undefined;
}

function surfaceLayer(request: AnalyzeL1GovernanceRequest, path: string): Record<string, unknown> | undefined {
  const layers = asList(request.config.architecture.layers).map(asRecord);
  return layers.find((layer) => {
    const id = typeof layer.id === "string" ? layer.id : "";
    if (!id.includes("surface") && id !== "cli") return false;
    return stringList(layer.paths).some((pattern) => matchArchitectureGlob(path, pattern));
  });
}
