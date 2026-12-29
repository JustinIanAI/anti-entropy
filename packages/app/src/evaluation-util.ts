import { createHash } from "node:crypto";
import { stableStringify } from "@seg/core";
import { InputError } from "./errors.js";

export type UnknownRecord = Record<string, unknown>;

export function record(value: unknown, code: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InputError(code, `${code}: expected an object`);
  }
  return value as UnknownRecord;
}

export function requiredString(value: unknown, code: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new InputError(code, `${code}: expected a non-empty string`);
  }
  return value;
}

export function array(value: unknown, code: string): unknown[] {
  if (!Array.isArray(value)) throw new InputError(code, `${code}: expected an array`);
  return value;
}

export function sha256(value: unknown): string {
  const text = typeof value === "string" || value instanceof Uint8Array
    ? value
    : stableStringify(value);
  return createHash("sha256").update(text).digest("hex");
}

export function normalizedHash(value: unknown, code = "label_panel_hash_invalid"): string {
  return requiredString(value, code).replace(/^sha256:/, "").toLowerCase();
}

export function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

export function percentile(values: number[], quantile: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(quantile * sorted.length) - 1] ?? null;
}

export function uniqueStrings(values: unknown, code: string): string[] {
  return array(values, code).map((value) => requiredString(value, code));
}
