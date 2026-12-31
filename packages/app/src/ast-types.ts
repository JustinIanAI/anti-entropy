import type { DetectorError, Finding, AstParsedFile } from "@seg/core";
import type { GitTreeEntry } from "@seg/infra";
import type { TrustedConfig } from "./trusted-config.js";

export interface AstSourceFile {
  path: string;
  source: string;
  entry: GitTreeEntry;
  parsed: AstParsedFile;
}

export interface AstPathChange {
  path: string;
  oldPath?: string;
  status?: string;
}

export interface AstQualityOptions {
  minJaccard?: number;
  minOtherFiles?: number;
  minGrams?: number;
  minHashBands?: number;
  minHashRows?: number;
}

export interface AnalyzeAstQualityRequest {
  cwd: string;
  targetOid: string;
  diffBaseOid?: string;
  config: TrustedConfig;
  changedPaths?: readonly string[];
  changes?: readonly AstPathChange[];
  options?: AstQualityOptions;
  oracle?: import("@seg/core").AstOraclePort;
  useBlobIndex?: boolean;
}

export interface AstQualityAnalysis {
  findings: Finding[];
  not_measured: string[];
  detector_errors: DetectorError[];
  stats: {
    target_files: number;
    target_functions: number;
    eligible_functions: number;
    changed_files: number;
  };
}
