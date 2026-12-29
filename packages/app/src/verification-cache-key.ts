import { createHash } from "node:crypto";
import { stableStringify, type SnapshotBinding } from "@seg/core";

export const VERIFICATION_CACHE_KEY_VERSION = "seg_verify_cache_v7";

export interface VerificationCacheKeyInput {
  snapshot: SnapshotBinding;
  inputHash: string;
  targetOid?: string;
  config: unknown;
  ruleVersions: Readonly<Record<string, string>>;
  detectorVersions: Readonly<Record<string, string>>;
  ruleOverrides?: unknown;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export function createVerificationInputHash(input: {
  changedPaths: readonly string[];
  externalInputDigest?: string;
  options?: unknown;
}): string {
  return sha256({
    changedPaths: [...input.changedPaths].sort(),
    externalInputDigest: input.externalInputDigest ?? null,
    options: input.options ?? null,
  });
}

export function createVerificationCacheKey(input: VerificationCacheKeyInput): string {
  return sha256({
    schema_version: VERIFICATION_CACHE_KEY_VERSION,
    snapshot: {
      config_base_oid: input.snapshot.config_base_oid,
      diff_base_oid: input.snapshot.diff_base_oid,
      target_content_oid: input.snapshot.target_content_oid,
    },
    input_hash: input.inputHash,
    effective_target_oid: input.targetOid ?? null,
    config: input.config,
    rule_versions: input.ruleVersions,
    detector_versions: input.detectorVersions,
    rule_overrides: input.ruleOverrides ?? {},
  });
}
