import type { DependencyFact } from "@seg/core";

export interface Layer {
  id: string;
  paths: string[];
  mayDependOn: string[];
  forbidIo: boolean;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function stringList(value: unknown): string[] {
  return asList(value).filter((item): item is string => typeof item === "string");
}

export function ioNode(dependency: DependencyFact): string | null {
  if (!dependency.external || dependency.kind === "type" || dependency.kind === "dynamic") return null;
  const specifier = dependency.specifier.replace(/^node:/, "");
  const module = specifier.split("/")[0]!;
  const nodeModules = new Set(["fs", "child_process", "net", "tls", "http", "https", "dns", "dgram"]);
  const pythonModules = new Set([
    "os", "subprocess", "socket", "http", "urllib", "requests", "sqlite3", "shutil", "pathlib",
  ]);
  if (!nodeModules.has(module) && !pythonModules.has(module)) return null;
  return `io:${module}`;
}

export function isSurface(layer: Layer | undefined): boolean {
  return layer?.id === "surfaces" || layer?.id === "surface" || layer?.id.startsWith("surface") === true;
}

export function isInfrastructure(layer: Layer | undefined): boolean {
  return layer?.id === "infra" || layer?.id === "infrastructure"
    || layer?.id.includes("infra") === true || layer?.id.includes("adapter") === true;
}
