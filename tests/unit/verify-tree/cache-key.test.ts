import { describe, expect, it } from "vitest";
import type { SnapshotBinding } from "@seg/core";
import { VERIFICATION_CACHE_KEY_VERSION, createVerificationCacheKey, createVerificationInputHash } from "@seg/app";

const snapshot: SnapshotBinding = {
  snapshot_id: "snapshot-not-part-of-key",
  repository: "acme/widgets",
  config_base_oid: "a".repeat(40),
  diff_base_oid: "b".repeat(40),
  target_kind: "commit",
  target_content_oid: "c".repeat(40),
  captured_at: "2026-12-29T00:00:00Z",
};

const request = {
  snapshot,
  inputHash: "input-v1",
  targetOid: snapshot.target_content_oid,
  config: { architecture: { layers: [] } },
  ruleVersions: { "arch.forbidden-layer-import": "1.0.0" },
  detectorVersions: { runtime: "detector-v1", grammars: "grammar-v1" },
};

describe("verification cache identity", () => {
  it("is deterministic and changes for snapshot, input, config or rule-version changes", () => {
    expect(VERIFICATION_CACHE_KEY_VERSION).toBe("seg_verify_cache_v7");
    const key = createVerificationCacheKey(request);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(createVerificationCacheKey({ ...request })).toBe(key);
    expect(createVerificationCacheKey({
      ...request,
      snapshot: { ...snapshot, target_content_oid: "d".repeat(40) },
    })).not.toBe(key);
    expect(createVerificationCacheKey({ ...request, inputHash: "input-v2" })).not.toBe(key);
    expect(createVerificationCacheKey({ ...request, targetOid: "e".repeat(40) })).not.toBe(key);
    expect(createVerificationCacheKey({ ...request, config: { architecture: { layers: [{ id: "x" }] } } })).not.toBe(key);
    expect(createVerificationCacheKey({
      ...request,
      config: {
        ...request.config,
        review: {
          schema_version: "seg_review_v1",
          comment: { include_shadow_preview: true },
          disabled_rules: [],
        },
      },
    })).not.toBe(key);
    expect(createVerificationCacheKey({
      ...request,
      ruleVersions: { "arch.forbidden-layer-import": "1.0.1" },
    })).not.toBe(key);
    expect(createVerificationCacheKey({
      ...request,
      detectorVersions: { runtime: "detector-v2", grammars: "grammar-v1" },
    })).not.toBe(key);
    expect(createVerificationCacheKey({
      ...request,
      detectorVersions: { runtime: "detector-v1", grammars: "grammar-v2" },
    })).not.toBe(key);
    expect(createVerificationCacheKey({
      ...request,
      ruleOverrides: { "arch.forbidden-layer-import": { enabled: false, lifecycle: "shadow" } },
    })).not.toBe(key);
  });

  it("hashes changed paths independently of order and includes fixed external inputs", () => {
    const hash = createVerificationInputHash({
      changedPaths: ["src/b.ts", "src/a.ts"],
      externalInputDigest: "goal-v1",
      options: { scannedPaths: ["src/**"] },
    });
    expect(createVerificationInputHash({
      changedPaths: ["src/a.ts", "src/b.ts"],
      externalInputDigest: "goal-v1",
      options: { scannedPaths: ["src/**"] },
    })).toBe(hash);
    expect(createVerificationInputHash({
      changedPaths: ["src/a.ts", "src/b.ts"],
      externalInputDigest: "goal-v2",
      options: { scannedPaths: ["src/**"] },
    })).not.toBe(hash);
  });
});
