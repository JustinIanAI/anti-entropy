import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { InputError } from "@seg/app/errors";
import { PreflightService } from "@seg/app/preflight";
import type {
  PreflightArchitecture,
  PreflightCapability,
  PreflightRequest,
  PreflightSnapshot,
  UpstreamCapability,
} from "@seg/app/preflight-contracts";
import { stableStringify } from "@seg/core/serialization";
import { parse as parseYaml } from "yaml";
import type { ParsedCli } from "./cli-options.js";
import { inspectQueueFromSources, readQueueInput } from "./local-commands.js";

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : undefined;
}

function readDocument(cwd: string, path: string): unknown {
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  try {
    const text = readFileSync(absolute, "utf8");
    return path.endsWith(".yaml") || path.endsWith(".yml") ? parseYaml(text) : JSON.parse(text);
  } catch (error) {
    throw new InputError("invalid_preflight_config", error instanceof Error ? error.message : String(error));
  }
}

function loadSnapshot(cwd: string, value: string | undefined): PreflightSnapshot | undefined {
  if (!value) return undefined;
  const path = isAbsolute(value) ? value : resolve(cwd, value);
  if (!existsSync(path)) return { snapshot_id: value };
  const document = asRecord(readDocument(cwd, path));
  if (!document) throw new InputError("invalid_snapshot", "snapshot must be an object");
  const snapshot = asRecord(document.snapshot) ?? document;
  return {
    ...(typeof snapshot.snapshot_id === "string" ? { snapshot_id: snapshot.snapshot_id } : {}),
    ...(typeof snapshot.config_base_oid === "string" ? { config_base_oid: snapshot.config_base_oid } : {}),
    ...(typeof snapshot.target_content_oid === "string" ? { target_content_oid: snapshot.target_content_oid } : {}),
    ...(typeof snapshot.as_of === "string" ? { as_of: snapshot.as_of } : {}),
    ...(typeof snapshot.captured_at === "string" ? { captured_at: snapshot.captured_at } : {}),
  };
}

function arrayField<T>(value: unknown, field: string): T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new InputError("invalid_preflight_config", `${field} must be an array`);
  return value as T[];
}

export async function runPreflightCommand(parsed: ParsedCli): Promise<number> {
  const values = parsed.values;
  const cwd = values.cwd ?? process.cwd();
  const queueFile = values.queue ?? values.input;
  const data = queueFile ? readQueueInput(cwd, queueFile) : undefined;
  const snapshot = loadSnapshot(cwd, values.snapshot);
  const configPath = values.config;
  const snapshotDocument = values.snapshot && existsSync(isAbsolute(values.snapshot)
    ? values.snapshot : resolve(cwd, values.snapshot))
    ? asRecord(readDocument(cwd, values.snapshot)) : undefined;
  const configDocument = asRecord(configPath ? readDocument(cwd, configPath) : snapshotDocument?.config) ?? {};
  const capabilityDocument = asRecord(configDocument.capabilities);
  const architecture = (asRecord(configDocument.architecture)
    ?? (Array.isArray(configDocument.layers) ? configDocument : undefined)) as PreflightArchitecture | undefined;
  const capabilities = arrayField<PreflightCapability>(
    Array.isArray(configDocument.capabilities) ? configDocument.capabilities : capabilityDocument?.capabilities,
    "capabilities",
  );
  const upstreamDocument = asRecord(configDocument.upstream);
  const upstreamCatalog = arrayField<UpstreamCapability>(
    configDocument.upstream_catalog ?? upstreamDocument?.capabilities,
    "upstream_catalog",
  );
  const asOf = values["as-of"] ?? data?.as_of ?? snapshot?.captured_at ?? snapshot?.as_of ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(asOf))) throw new InputError("invalid_as_of", "as_of must be an RFC3339 timestamp");

  const queue = values.github || values.worktrees || data
    ? await inspectQueueFromSources({ cwd, values, data, asOf })
    : undefined;
  const paths = (values.paths ?? "").split(",").map((path) => path.trim()).filter(Boolean);
  const request: PreflightRequest = {
    intent: values.intent,
    paths,
    asOf,
    snapshot,
    ...(architecture ? { architecture } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(upstreamCatalog ? { upstreamCatalog } : {}),
    ...(queue ? { queue } : {}),
    ...(configPath ? { contextRefs: [`config:${configPath}`] } : {}),
  };
  const result = new PreflightService({ now: () => asOf }).inspect(request);
  process.stdout.write(`${stableStringify(result)}\n`);
  return 0;
}
