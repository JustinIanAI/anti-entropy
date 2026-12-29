import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { PreflightService } from "@seg/app";

function p95(samples: number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
}

describe("PreflightService performance", () => {
  it("keeps P95 at or below 200ms on a repeatable synthetic indexed graph", () => {
    const service = new PreflightService({ now: () => "2026-12-29T00:00:00.000Z" });
    const capabilities = Array.from({ length: 80 }, (_, index) => ({
      id: `synthetic_capability_${index}`,
      status: "active",
      canonical_owner: `@owner-${index % 4}`,
      canonical_paths: [`src/runtime/module-${index}.ts`],
      exported_symbols: [`read_value_${index}`],
    }));
    const changes = Array.from({ length: 40 }, (_, index) => ({
      id: `synthetic:change-${index}`,
      source_kind: "local_input" as const,
      target_content_oid: `${index + 1}`.repeat(40),
      role: index === 0 ? "foundation" as const : "point_fix" as const,
      health: index === 0 ? "blocked" as const : "ready" as const,
      files: [`src/runtime/module-${index % 8}.ts`],
      topics: ["atomic state migration", `module ${index % 8}`],
      symbols: [`src/runtime/module-${index % 8}.ts#read_value_${index % 8}`],
    }));
    const request = {
      intent: "reuse atomic state migration",
      paths: ["src/runtime/module-0.ts"],
      capabilities,
      queue: { coverage: "full" as const, changes },
    };

    for (let index = 0; index < 3; index += 1) service.inspect(request);
    const samples: number[] = [];
    for (let index = 0; index < 40; index += 1) {
      const start = performance.now();
      service.inspect(request);
      samples.push(performance.now() - start);
    }

    expect(p95(samples)).toBeLessThanOrEqual(200);
  });
});
