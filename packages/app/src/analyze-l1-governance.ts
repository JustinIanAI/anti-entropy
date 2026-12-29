import { listTreeEntries } from "@seg/infra";
import { uniqueStrings } from "./l1-findings.js";
import { analyzeProse } from "./l1-prose.js";
import { analyzeRatchet } from "./l1-ratchet.js";
import { analyzeRetire } from "./l1-retire.js";
import { analyzeSurface } from "./l1-surface.js";
import type {
  AnalyzeL1GovernanceRequest,
  L1GovernanceAnalysis,
  L1SectionResult,
} from "./l1-types.js";

export type { AnalyzeL1GovernanceRequest, L1GovernanceAnalysis } from "./l1-types.js";

export function analyzeL1Governance(request: AnalyzeL1GovernanceRequest): L1GovernanceAnalysis {
  const entries = listTreeEntries(request.cwd, request.targetOid);
  const findings = [];
  const notMeasured: string[] = [];
  const detectorErrors = [];
  const sections: Array<{
    id: string;
    run: () => L1SectionResult;
  }> = [
    { id: "prose", run: () => analyzeProse(request, entries) },
    { id: "ratchet", run: () => analyzeRatchet(request, entries) },
    { id: "retire", run: () => analyzeRetire(request, entries) },
    { id: "surface", run: () => analyzeSurface(request, entries) },
  ];
  for (const section of sections) {
    try {
      const result = section.run();
      findings.push(...result.findings);
      notMeasured.push(...result.not_measured);
    } catch (error) {
      detectorErrors.push({
        detector_id: `l1_${section.id}`,
        message: error instanceof Error ? error.message : String(error),
      });
      notMeasured.push(`l1_${section.id}_not_measured`);
    }
  }
  return {
    findings,
    not_measured: uniqueStrings(notMeasured),
    detector_errors: detectorErrors,
  };
}
