import { stableStringify } from "@seg/core";
import { describe, expect, it } from "vitest";
import { PreflightService, type PreflightRequest } from "@seg/app";

const asOf = "2026-12-29T06:00:00.000Z";
const oid = (value: string) => value.repeat(40);

function service(): PreflightService {
  return new PreflightService({ now: () => asOf });
}

function request(overrides: Partial<PreflightRequest> = {}): PreflightRequest {
  return {
    intent: "reuse safe state IO",
    paths: ["src/runtime/state.ts"],
    asOf,
    ...overrides,
  };
}

function capability(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    status: "active",
    canonical_owner: "@runtime",
    canonical_paths: ["src/runtime/state.ts"],
    exported_symbols: ["read_safe_state"],
    ...overrides,
  };
}

function change(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    source_kind: "local_input",
    target_content_oid: oid(id === "foundation" ? "a" : "b"),
    role: "point_fix",
    health: "ready",
    as_of: asOf,
    ...overrides,
  };
}

function kinds(result: ReturnType<PreflightService["inspect"]>, kind: string) {
  return result.signposts.filter((signpost) => signpost.kind === kind);
}

describe("PreflightService canonical and foundation signposts", () => {
  it("reuses a unique canonical owner and marks foundation absence as not measured without a queue", () => {
    const result = service().inspect(request({ capabilities: [capability("safe_state_io")] }));

    expect(kinds(result, "reuse")).toHaveLength(1);
    expect(kinds(result, "overlap")).toEqual([]);
    expect(result.signposts.every((signpost) => signpost.blocking === false)).toBe(true);
    for (const signpost of result.signposts) {
      expect(signpost.id).toMatch(/^preflight:[a-z]+:[a-f0-9]{16}$/);
      expect(signpost.evidence_refs.length).toBeGreaterThan(0);
      expect(signpost.action.length).toBeGreaterThan(0);
      expect(signpost.source_as_of).toBe(asOf);
      expect(["high", "medium", "low"]).toContain(signpost.confidence);
      expect(["info", "warning"]).toContain(signpost.severity);
    }
    expect(result.coverage.open_pr_queue).toBe("unavailable");
    expect(result.coverage.not_measured).toContain("in_flight_foundation_absence");
    expect(result.data_completeness.missing).toContain("open_pr_queue");
  });

  it("retains queue-reported source gaps in missing and not_measured", () => {
    const result = service().inspect(request({
      queue: { coverage: "partial", missing: ["worktree_inventory"], changes: [] },
    }));

    expect(result.coverage.missing).toContain("worktree_inventory");
    expect(result.coverage.not_measured).toContain("worktree_inventory");
    expect(result.data_completeness.missing).toContain("worktree_inventory");
  });

  it("reports overlapping canonical owners instead of selecting one by input order", () => {
    const result = service().inspect(request({
      capabilities: [
        capability("safe_state_io", { canonical_owner: "@one" }),
        capability("safe_state_io", { canonical_owner: "@two" }),
      ],
    }));

    expect(kinds(result, "overlap")).toHaveLength(1);
    expect(kinds(result, "overlap")[0]).toMatchObject({
      severity: "warning",
      confidence: "high",
      blocking: false,
    });
    expect(kinds(result, "reuse")).toEqual([]);
  });

  it("waits for a blocked in-flight foundation and reuses it when ready", () => {
    const foundation = change("synthetic:foundation", {
      role: "foundation",
      health: "blocked",
      files: ["src/runtime/state.ts"],
      symbols: ["src/runtime/state.ts#read_safe_state"],
    });
    const blocked = service().inspect(request({ queue: { changes: [foundation] } }));
    expect(kinds(blocked, "wait")).toHaveLength(1);
    expect(kinds(blocked, "wait")[0]?.action).toContain("Align");
    expect(blocked.foundations).toContain("synthetic:foundation");

    const ready = service().inspect(request({
      queue: { changes: [{ ...foundation, health: "ready" }] },
    }));
    expect(kinds(ready, "wait")).toEqual([]);
    expect(kinds(ready, "reuse").some((item) => item.subject === "synthetic:foundation")).toBe(true);
  });

  it("matches an in_flight capability record independently of the queue", () => {
    const result = service().inspect(request({
      capabilities: [capability("safe_state_io", {
        status: "in_flight",
        in_flight: {
          change_id: "synthetic:catalog-foundation",
          health: "blocked",
          as_of: "2026-12-28T00:00:00.000Z",
        },
      })],
    }));

    expect(kinds(result, "wait")).toHaveLength(1);
    expect(kinds(result, "wait")[0]).toMatchObject({
      subject: "synthetic:catalog-foundation",
      source_as_of: "2026-12-28T00:00:00.000Z",
    });
  });

  it("matches a catalog foundation through its own paths and exposes its fallback id", () => {
    const result = service().inspect(request({
      intent: "investigate network adapter",
      paths: ["src/runtime/foundation-only.ts"],
      capabilities: [capability("safe_state_io", {
        canonical_paths: ["src/runtime/state.ts"],
        in_flight: {
          id: "synthetic:catalog-foundation-id",
          health: "blocked",
          paths: ["src/runtime/foundation-only.ts"],
        },
      })],
    }));

    expect(kinds(result, "wait")).toHaveLength(1);
    expect(kinds(result, "wait")[0]?.subject).toBe("synthetic:catalog-foundation-id");
    expect(result.foundations).toContain("synthetic:catalog-foundation-id");
  });

  it("fails closed to unknown rather than treating unknown foundation health as absent", () => {
    const result = service().inspect(request({
      queue: {
        coverage: "full",
        changes: [change("synthetic:mystery", {
          role: "foundation",
          health: "unknown",
          files: ["src/runtime/state.ts"],
        })],
      },
    }));

    expect(kinds(result, "wait")).toHaveLength(1);
    expect(kinds(result, "wait")[0]?.confidence).toBe("low");
    expect(result.coverage.not_measured).toContain("foundation_health_unknown:synthetic:mystery");
  });
});

describe("PreflightService overlap, gateways and polyfill retirement", () => {
  it("turns duplicate topic/co-touch evidence into overlap and carries orthogonal preserve anchors", () => {
    const left = change("synthetic:downstream-a", {
      files: ["src/runtime/state.ts"],
      topics: ["atomic state migration"],
      hunks: [{ path: "src/runtime/state.ts", start: 10, end: 20, symbols: ["src/runtime/state.ts#atomic"] }],
    });
    const right = change("synthetic:downstream-b", {
      files: ["src/runtime/state.ts"],
      topics: ["atomic state migration"],
      hunks: [{ path: "src/runtime/state.ts", start: 80, end: 90, symbols: ["src/runtime/state.ts#typed_retry"] }],
    });
    const result = service().inspect(request({ queue: { changes: [right, left] } }));

    expect(kinds(result, "overlap")).toHaveLength(1);
    expect(kinds(result, "overlap")[0]?.evidence_refs).toEqual(expect.arrayContaining([
      "topic:atomic state migration",
      "path:src/runtime/state.ts",
    ]));
    expect(result.preserve).toHaveLength(2);
    expect(result.preserve.every((anchor) => anchor.includes("#orthogonal"))).toBe(true);
  });

  it("emits the mandatory gateway route for a candidate path in a regulated layer", () => {
    const result = service().inspect(request({
      paths: ["packages/surfaces/src/github.ts"],
      architecture: {
        layers: [{ id: "surfaces", paths: ["packages/surfaces/**"] }],
        formal_invariants: {
          non_bypass_gateways: [{
            id: "synthetic-gateway",
            from_layers: ["surfaces"],
            protected_sink_pattern: "fetch",
            must_pass_through: ["packages/infra/src/github-queue.ts"],
          }],
        },
      },
    }));

    expect(kinds(result, "reuse").some((item) => item.subject === "synthetic-gateway")).toBe(true);
    expect(kinds(result, "reuse")[0]?.evidence_refs).toContain("invariant:synthetic-gateway");
    expect(result.coverage.base_graph).toBe("full");
  });

  it("migrates a downstream polyfill only when upstream and parity retirement conditions are ready", () => {
    const polyfill = capability("synthetic_topic_polyfill", {
      kind: "polyfill",
      downstream_polyfill: true,
      owned_paths: ["src/polyfills/topic.ts"],
      target_upstream: { namespace: "synthetic-core", capability_id: "topic_dedup", min_status: "active" },
      retire_when: { upstream_declared_and_ready: true, parity_suite_passed: true },
    });
    const upstream = [{
      capability_id: "topic_dedup",
      status: "active",
      entry_protocols: [],
      cli_entrypoints: [],
      summary: "synthetic upstream capability",
    }];
    const ready = service().inspect(request({
      paths: ["src/polyfills/topic.ts"],
      capabilities: [polyfill],
      upstreamCatalog: upstream,
    }));
    expect(kinds(ready, "migrate")).toHaveLength(1);

    const incomplete = service().inspect(request({
      paths: ["src/polyfills/topic.ts"],
      capabilities: [{ ...polyfill, retire_when: { upstream_declared_and_ready: true, parity_suite_passed: false } }],
      upstreamCatalog: upstream,
    }));
    expect(kinds(incomplete, "migrate")).toEqual([]);
    expect(kinds(incomplete, "wait")).toHaveLength(1);
  });
});

describe("PreflightService determinism and compatibility", () => {
  it("is byte-stable when capabilities, queue changes and events are reordered", () => {
    const capabilities = [capability("safe_state_io"), capability("other", {
      canonical_owner: "@other",
      canonical_paths: ["src/other.ts"],
    })];
    const changes = [
      change("synthetic:b", { topics: ["atomic state migration"], files: ["src/runtime/state.ts"] }),
      change("synthetic:a", { topics: ["atomic state migration"], files: ["src/runtime/state.ts"] }),
    ];
    const first = service().inspect(request({ capabilities, queue: { changes } }));
    const second = service().inspect(request({
      capabilities: [...capabilities].reverse(),
      queue: { changes: [...changes].reverse() },
    }));

    expect(stableStringify(second)).toBe(stableStringify(first));
    expect(new Set(first.signposts.map((item) => item.id)).size).toBe(first.signposts.length);
  });

  it("deduplicates candidate paths without using their input order as evidence", () => {
    const result = service().inspect(request({
      paths: ["src/runtime/state.ts", "src/runtime/state.ts"],
      capabilities: [capability("safe_state_io")],
    }));
    expect(result.paths).toEqual(["src/runtime/state.ts"]);
  });

  it("treats an upstream catalog as supplied evidence even without other sources", () => {
    const result = service().inspect(request({
      paths: [],
      upstreamCatalog: [{
        capability_id: "synthetic_upstream",
        status: "active",
        entry_protocols: [],
        cli_entrypoints: [],
        summary: "synthetic upstream",
      }],
    }));

    expect(result.mode).toBe("evidence_assisted");
    expect(result.coverage.upstream_catalog).toBe("full");
  });

  it("keeps the old intent-only fields and adds a non-blocking none signpost", () => {
    const result = service().inspect({ intent: "benchmark", asOf });

    expect(result).toMatchObject({
      schema_version: "seg_preflight_result_v1",
      analysis_status: "ready",
      mode: "intent_only",
      intent: "benchmark",
      root_causes: [],
      foundations: [],
    });
    expect(result.guidance).toBeTruthy();
    expect(kinds(result, "none")).toHaveLength(1);
    expect(result.coverage.capabilities).toBe("unavailable");
    expect(result.coverage.base_graph).toBe("unavailable");
  });
});
