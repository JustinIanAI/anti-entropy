import { describe, expect, it } from "vitest";
import * as app from "@seg/app";
import { createTreeSitterAstOracle } from "@seg/infra";

interface TwinGroup {
  id: string;
  producers: string[];
  consumers: string[];
  allowed_variants?: string[];
}

interface VocabResult {
  drift: Array<{
    group_id: string;
    path: string;
    dead_literals: string[];
    producer_only: string[];
    consumer_only: string[];
  }>;
  unresolved: Array<{ group_id: string; code: string }>;
}

type AnalyzeVocab = (input: {
  sources: Array<{ path: string; source: string }>;
  groups: TwinGroup[];
  oracle: ReturnType<typeof createTreeSitterAstOracle>;
}) => Promise<VocabResult>;

const sources = [
  {
    path: "web/status.ts",
    source: "export const STATUS = { OPEN: 'open', CLOSED: 'closed' } as const;\n",
  },
  {
    path: "server/status.py",
    source: "from enum import Enum\nclass Status(str, Enum):\n    OPEN = 'open'\n    CLOSED = 'closed'\n",
  },
];

const group: TwinGroup = {
  id: "status",
  producers: ["web/status.ts#STATUS"],
  consumers: ["server/status.py#Status"],
};

async function analyze(groups: TwinGroup[], extra: typeof sources = sources): Promise<VocabResult> {
  const fn = (app as Record<string, unknown>).analyzeLevelBVocab as AnalyzeVocab;
  return fn({ sources: extra, groups, oracle: createTreeSitterAstOracle() });
}

describe("cross-runtime closed vocabularies", () => {
  it("exposes the vocabulary analyzer", () => {
    expect((app as Record<string, unknown>).analyzeLevelBVocab).toBeTypeOf("function");
  });

  it("accepts symmetric explicit constant object and Python Enum", async () => {
    const result = await analyze([group]);
    expect(result.drift).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it("reports producer-only drift and consumer-only dead literals", async () => {
    const changed = [
      sources[0],
      {
        path: "server/status.py",
        source: "from enum import Enum\nclass Status(str, Enum):\n    OPEN = 'open'\n    RETIRED = 'retired'\n",
      },
    ];
    const result = await analyze([group], changed);
    expect(result.unresolved).toEqual([]);
    expect(result.drift).toHaveLength(1);
    expect(result.drift[0]).toMatchObject({
      group_id: "status",
      path: "server/status.py",
      producer_only: ["closed"],
      consumer_only: ["retired"],
      dead_literals: ["retired"],
    });
  });

  it("excludes explicitly allowed variants from drift", async () => {
    const changed = [
      sources[0],
      {
        path: "server/status.py",
        source: "from enum import Enum\nclass Status(str, Enum):\n    OPEN = 'open'\n    CLOSED = 'closed'\n    LEGACY = 'legacy'\n",
      },
    ];
    const result = await analyze([{ ...group, allowed_variants: ["legacy"] }], changed);
    expect(result.drift).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it("treats TypeScript string unions as non-closed and insufficient", async () => {
    const result = await analyze([{ ...group, producers: ["web/status.ts#Status"] }], [
      { path: "web/status.ts", source: "type Status = 'open' | 'closed';\n" },
      sources[1],
    ]);
    expect(result.drift).toEqual([]);
    expect(result.unresolved).toContainEqual(expect.objectContaining({ group_id: "status", code: "non_closed_vocabulary" }));
  });

  it("requires at least one configured producer", async () => {
    const result = await analyze([{ ...group, producers: [] }]);
    expect(result.unresolved).toContainEqual(expect.objectContaining({ group_id: "status", code: "missing_producer_config" }));
  });

  it("marks dynamic Python construction unresolved", async () => {
    const result = await analyze([group], [
      sources[0],
      { path: "server/status.py", source: "Status = frozenset(dynamic_values())\n" },
    ]);
    expect(result.unresolved).toContainEqual(expect.objectContaining({ group_id: "status", code: "dynamic_vocabulary" }));
  });
});
