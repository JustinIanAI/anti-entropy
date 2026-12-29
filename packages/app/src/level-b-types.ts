import type { LevelBTarget } from "@seg/core";

export interface LevelBSource {
  path: string;
  source: string;
  oid?: string;
}

export interface LevelBReference {
  target_id: string;
  symbol: string;
  local_symbol: string;
  path: string;
  line: number;
  blob_oid?: string;
  resolved_target: string;
}

export interface LevelBUnresolved {
  path: string;
  code: string;
  line?: number;
  target_id?: string;
}

export interface LevelBSourceResult {
  references: LevelBReference[];
  unresolved: LevelBUnresolved[];
  files: LevelBFile[];
}

export interface LevelBBinding {
  local: string;
  imported: string;
  module?: string;
  line: number;
  star?: boolean;
}

export interface LevelBExport {
  name: string;
  imported?: string;
  local?: string;
  module?: string;
  line: number;
  star?: boolean;
}

export interface LevelBRawReference {
  name: string;
  local?: string;
  receiver?: string;
  module?: string;
  imported?: string;
  line: number;
  kind: "identifier" | "member" | "reexport" | "definition";
}

export interface LevelBFile {
  path: string;
  source: string;
  oid?: string;
  language: "typescript" | "javascript" | "python";
  bindings: LevelBBinding[];
  exports: LevelBExport[];
  references: LevelBRawReference[];
  definitions: Array<{ name: string; line: number }>;
  unresolved: LevelBUnresolved[];
  all?: string[];
  value_sets?: Record<string, LevelBValueSet>;
}

export interface LevelBValueSet {
  line: number;
  values?: string[];
  code?: "dynamic_vocabulary" | "non_closed_vocabulary" | "external_open_enum";
}

export interface TwinGroupConfig {
  id: string;
  producers: string[];
  consumers: string[];
  allowed_variants?: string[];
}

export interface LevelBVocabDrift {
  group_id: string;
  path: string;
  line: number;
  blob_oid?: string;
  symbol: string;
  producer_only: string[];
  consumer_only: string[];
  dead_literals: string[];
}

export interface LevelBVocabUnresolved {
  group_id: string;
  path?: string;
  code: string;
  symbol?: string;
}

export interface AnalyzeLevelBInput {
  sources: LevelBSource[];
  targets?: readonly LevelBTarget[];
  oracle: import("@seg/core").LevelBOraclePort;
  pathAliases?: Readonly<Record<string, readonly string[]>>;
}
