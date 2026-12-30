import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import formatsPlugin from "ajv-formats";
import { parse } from "yaml";
import {
  isValidOid,
  readGitBlob,
  readTreeEntry,
  resolveCommitOid,
} from "@seg/infra";
import type { ValidateFunction } from "ajv";

const addFormats = formatsPlugin as unknown as (ajv: Ajv2020) => void;

export interface ArchitectureConfig {
  schema_version: "seg_architecture_v1";
  project: { id: string; [key: string]: unknown };
  layers: Array<{ id: string; paths: string[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface CapabilitiesConfig {
  schema_version: "seg_capabilities_v1";
  capabilities: unknown[];
  [key: string]: unknown;
}

export interface BudgetsConfig {
  schema_version: "seg_budgets_v1";
  fast_lane?: {
    max_production_files?: number;
    max_production_net_additions?: number;
    max_production_deletions?: number;
  };
  scope_drift_alert?: {
    max_commits_per_pr?: number;
    max_production_net_additions?: number;
    max_non_mechanical_files?: number;
  };
  foundation_convergence_exemption?: {
    enabled?: boolean;
    min_caller_files_migrated?: number;
    require_net_boilerplate_reduction?: boolean;
  };
  [key: string]: unknown;
}

export interface TrustedConfig {
  architecture: ArchitectureConfig;
  capabilities: CapabilitiesConfig;
  budgets: BudgetsConfig;
  optional_missing: Array<"capabilities" | "budgets">;
}

export class TrustedConfigError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly missingPath?: string,
  ) {
    super(message);
    this.name = "TrustedConfigError";
  }
}

const FILES = {
  architecture: { file: "architecture.yaml", version: "seg_architecture_v1" },
  capabilities: { file: "capabilities.yaml", version: "seg_capabilities_v1" },
  budgets: { file: "budgets.yaml", version: "seg_budgets_v1" },
} as const;

const validators = new Map<keyof typeof FILES, ValidateFunction>();

function schemaPath(filename: string): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = resolve(directory, "schemas", filename);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new TrustedConfigError("schema_unavailable", `schema not found: ${filename}`);
}

function validator(name: keyof typeof FILES): ValidateFunction {
  const cached = validators.get(name);
  if (cached) return cached;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const filename = `seg-${name}-v1.schema.json`;
  const schema = JSON.parse(readFileSync(schemaPath(filename), "utf8")) as object;
  const validate = ajv.compile(schema);
  validators.set(name, validate);
  return validate;
}

function readOne(
  cwd: string,
  oid: string,
  name: keyof typeof FILES,
  optional = false,
): ArchitectureConfig | CapabilitiesConfig | BudgetsConfig | undefined {
  const { file, version } = FILES[name];
  const path = `.seg/${file}`;
  const entry = readTreeEntry(cwd, oid, path);
  if (entry?.mode === "120000") {
    throw new TrustedConfigError("symlink_escape", `symlink_escape: ${path}`);
  }
  if (!entry) {
    if (optional) return undefined;
    throw new TrustedConfigError("missing_config", `missing or unreadable ${path}`, path);
  }
  if (entry.type !== "blob") {
    throw new TrustedConfigError("invalid_config", `${path}: expected a YAML blob`);
  }

  let document: unknown;
  try {
    document = parse(readGitBlob(cwd, oid, path));
  } catch (error) {
    throw new TrustedConfigError(
      "invalid_config_yaml",
      `${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    throw new TrustedConfigError("invalid_config", `${path}: expected a YAML object`);
  }
  const record = document as Record<string, unknown>;
  if (record.schema_version !== version) {
    throw new TrustedConfigError(
      "unknown_schema_version",
      `unknown_schema_version in ${path}: ${String(record.schema_version)}`,
    );
  }

  const validate = validator(name);
  if (!validate(document)) {
    throw new TrustedConfigError(
      "invalid_config_schema",
      `${path}: ${ajvErrors(validate)}`,
    );
  }
  return document as ArchitectureConfig | CapabilitiesConfig | BudgetsConfig;
}

function ajvErrors(validate: ValidateFunction): string {
  return (validate.errors ?? [])
    .slice(0, 5)
    .map((error) => `${error.instancePath || "/"} ${error.message ?? "invalid"}`)
    .join("; ");
}

export function readTrustedConfig(cwd: string, configBaseOid: string): TrustedConfig {
  const oid = isValidOid(configBaseOid)
    ? configBaseOid
    : resolveCommitOid(cwd, configBaseOid);
  const seg = readTreeEntry(cwd, oid, ".seg");
  if (seg?.mode === "120000") {
    throw new TrustedConfigError("symlink_escape", "symlink_escape: .seg");
  }

  const capabilities = readOne(cwd, oid, "capabilities", true) as CapabilitiesConfig | undefined;
  const budgets = readOne(cwd, oid, "budgets", true) as BudgetsConfig | undefined;
  const optionalMissing: Array<"capabilities" | "budgets"> = [];
  if (!capabilities) optionalMissing.push("capabilities");
  if (!budgets) optionalMissing.push("budgets");

  return {
    architecture: readOne(cwd, oid, "architecture") as ArchitectureConfig,
    capabilities: capabilities ?? { schema_version: "seg_capabilities_v1", capabilities: [] },
    budgets: budgets ?? { schema_version: "seg_budgets_v1" },
    optional_missing: optionalMissing,
  };
}
