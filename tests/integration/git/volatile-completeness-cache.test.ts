import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { inspectSnapshot, verifySnapshot } from "@seg/app";
import { verificationCachePath } from "@seg/infra";
import { cleanupSandboxes, GitSandbox } from "./helpers";

afterEach(cleanupSandboxes);

describe("verification cache volatile source completeness", () => {
  it("stores offline defaults but overlays fresh queue and receipt status on a cache hit", async () => {
    const sandbox = new GitSandbox();
    const base = sandbox.head();
    sandbox.write("src/feature.ts", "export const feature = true;\n");
    const target = sandbox.commitAll("feature");
    const loaded = inspectSnapshot({
      cwd: sandbox.cwd,
      repository: "acme/widgets",
      configBaseOid: base,
      baseOid: base,
      targetOid: target,
      capturedAt: "2026-12-29T02:00:00Z",
    });
    if (!loaded.ok) throw new Error(`expected snapshot: ${JSON.stringify(loaded.problems)}`);
    const request = {
      cwd: sandbox.cwd,
      snapshot: loaded.snapshot,
      config: loaded.config,
      targetOid: target,
      externalInputDigest: "volatile-completeness-cache",
    };

    const first = await verifySnapshot({
      ...request,
      completeness: {
        open_pr_queue: "stale",
        native_receipts: "consumed",
        not_measured: ["open_pr_page_2", "native_receipt:findings_partial"],
      },
    });
    expect(first.data_completeness.open_pr_queue).toBe("stale");
    expect(first.data_completeness.native_receipts).toBe("consumed");
    expect(first.data_completeness.not_measured).toContain("open_pr_page_2");
    const stableGap = first.data_completeness.not_measured.find((item) =>
      !item.startsWith("open_pr_") && !item.startsWith("native_receipt:"));
    expect(stableGap).toBeDefined();

    const cacheFile = verificationCachePath(sandbox.cwd);
    const db = new DatabaseSync(cacheFile, { readOnly: true });
    let cached: any;
    try {
      const row = db.prepare("SELECT value_json FROM verification_cache LIMIT 1").get() as {
        value_json: string;
      };
      cached = JSON.parse(row.value_json);
    } finally {
      db.close();
    }
    expect(cached.data_completeness.open_pr_queue).toBe("unavailable");
    expect(cached.data_completeness.native_receipts).toBe("off");
    expect(cached.data_completeness.not_measured).toContain(stableGap);
    expect(cached.data_completeness.not_measured).not.toContain("open_pr_page_2");
    expect(cached.data_completeness.not_measured).not.toContain("native_receipt:findings_partial");

    const second = await verifySnapshot({
      ...request,
      completeness: {
        open_pr_queue: "full",
        native_receipts: "partial",
        not_measured: ["open_pr_page_9", "native_receipt:findings_partial"],
      },
    });
    expect(second.data_completeness.open_pr_queue).toBe("full");
    expect(second.data_completeness.native_receipts).toBe("partial");
    expect(second.data_completeness.not_measured).toContain("open_pr_page_9");
    expect(second.data_completeness.not_measured).not.toContain("open_pr_page_2");
  }, 60_000);
});
