import {
  findEnumMismatch,
  findNumericLeViolation,
  normalizeTreePath,
  parseContractValue,
  type ContractValue,
} from "@seg/core";
import type { ArchitectureViolation } from "./architecture-types.js";

interface ContractRef {
  ref: string;
  path: string;
  symbol: string;
}

function parseRef(value: unknown): ContractRef | null {
  if (typeof value !== "string") return null;
  const separator = value.lastIndexOf("#");
  if (separator <= 0 || separator === value.length - 1) return null;
  return {
    ref: value,
    path: normalizeTreePath(value.slice(0, separator)),
    symbol: value.slice(separator + 1),
  };
}

function readValue(
  ref: ContractRef,
  sources: ReadonlyMap<string, string>,
): ContractValue | null {
  const source = sources.get(ref.path);
  if (source === undefined) return null;
  const language = ref.path.endsWith(".py") ? "python" : "typescript";
  return parseContractValue(ref.symbol, source, language);
}

export interface ContractEvaluation {
  violations: ArchitectureViolation[];
  notMeasured: string[];
}

export function evaluateContractSymmetries(
  invariants: readonly unknown[],
  sources: ReadonlyMap<string, string>,
): ContractEvaluation {
  const violations: ArchitectureViolation[] = [];
  const notMeasured: string[] = [];

  for (const value of invariants) {
    if (!value || typeof value !== "object") continue;
    const invariant = value as Record<string, unknown>;
    if (typeof invariant.id !== "string" || typeof invariant.kind !== "string") continue;
    const leftRef = parseRef(invariant.left_const);
    const rightRef = parseRef(invariant.right_const);
    if (!leftRef || !rightRef) {
      notMeasured.push(`contract_unresolved:${invariant.id}:${String(invariant.left_const ?? invariant.right_const)}`);
      continue;
    }

    const left = readValue(leftRef, sources);
    const right = readValue(rightRef, sources);
    const expected = invariant.kind === "numeric_le" ? "number" : "string_set";
    if (!left || left.kind !== expected) notMeasured.push(`contract_unresolved:${invariant.id}:${leftRef.ref}`);
    if (!right || right.kind !== expected) notMeasured.push(`contract_unresolved:${invariant.id}:${rightRef.ref}`);
    if (left?.kind !== expected || right?.kind !== expected) continue;

    const shared = {
      invariant_id: invariant.id,
      left_const: leftRef.ref,
      right_const: rightRef.ref,
      evidence_path: leftRef.path,
      path: [leftRef.path, rightRef.path],
    };

    if (invariant.kind === "numeric_le" && left.kind === "number" && right.kind === "number") {
      const result = findNumericLeViolation(left.value, right.value);
      if (result) violations.push({ ...shared, ...result });
    } else if (invariant.kind === "enum_set_equal" && left.kind === "string_set" && right.kind === "string_set") {
      const result = findEnumMismatch(left.values, right.values);
      if (result) violations.push({ ...shared, ...result });
    }
  }

  return { violations, notMeasured };
}
