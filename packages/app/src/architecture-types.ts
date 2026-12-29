import type { Finding, GraphEdge } from "@seg/core";
import type { TrustedConfig } from "./trusted-config.js";

export interface AnalyzeArchitectureRequest {
  cwd: string;
  targetOid: string;
  config: TrustedConfig;
  pathAliases?: Readonly<Record<string, readonly string[]>>;
  allowedAdapterImports?: readonly string[];
  scannedPaths?: readonly string[];
}

export interface ArchitectureViolation {
  code: "layer_dependency" | "io_import" | "adapter_bypass" | "gateway_bypass"
    | "entrypoint_coverage" | "numeric_le" | "enum_mismatch";
  invariant_id?: string;
  fromLayer?: string;
  toLayer?: string;
  path?: string[];
  edges?: string[];
  left?: number;
  right?: number;
  producerOnly?: string[];
  consumerOnly?: string[];
  missing?: string[];
  left_const?: string;
  right_const?: string;
  evidence_path?: string;
  line?: number;
}

export interface EntrypointCoverage {
  entrypoints: string[];
  scanned: string[];
  missing: string[];
  ratio: number;
}

export interface ArchitectureAnalysis {
  files: string[];
  scanned_files: string[];
  graph: { nodes: string[]; edges: GraphEdge[] };
  violations: ArchitectureViolation[];
  findings: Finding[];
  not_measured: string[];
  entrypoint_coverage: EntrypointCoverage;
}
