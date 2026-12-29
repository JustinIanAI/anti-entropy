import type { DetectorError, Finding } from "@seg/core";
import type { TrustedConfig } from "./trusted-config.js";

export interface AnalyzeL1GovernanceRequest {
  cwd: string;
  targetOid: string;
  diffBaseOid?: string;
  config: TrustedConfig;
  asOf?: string;
  retiredPaths?: readonly string[];
}

export interface L1GovernanceAnalysis {
  findings: Finding[];
  not_measured: string[];
  detector_errors: DetectorError[];
}

export interface L1SectionResult {
  findings: Finding[];
  not_measured: string[];
}
