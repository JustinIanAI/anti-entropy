import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectSnapshot } from "@seg/app";
import { projectRoot } from "./helpers.js";
import { expectValidInputError } from "./report-contract.js";

const manifest = JSON.parse(readFileSync(resolve(projectRoot, "tests/fixtures/reference-manifest.json"), "utf8"));
const referenceRoot = process.env.SEG_REFERENCE_REPOS_ROOT;
const enabled = process.env.SEG_RUN_REAL_REPO_TESTS === "1"
  && Boolean(referenceRoot)
  && existsSync(referenceRoot ?? "");
const describeReal = enabled ? describe : describe.skip;

describeReal("optional real workflow PR replay", () => {
  it.each(["pr-235", "pr-245", "pr-239", "pr-244"])(
    "%s reads only fixed commit objects and returns a schema-valid outcome",
    (reference) => {
      const repository = manifest.repositories.find((item: { id: string }) => item.id === "loopx-workflow");
      const revision = repository.revisions.find((item: { reference: string }) => item.reference === reference);
      const cwd = join(referenceRoot!, repository.path);
      expect(existsSync(cwd)).toBe(true);

      const result = inspectSnapshot({
        cwd,
        repository: `loopx-workflow/${reference}`,
        configBaseOid: revision.oid,
        baseOid: revision.parent_oids[0],
        targetKind: "commit",
        targetOid: revision.oid,
        capturedAt: "2026-12-29T02:00:00Z",
      });

      if (!result.ok) {
        const report = expectValidInputError(result.report);
        expect(report.snapshot.target_content_oid).toBe(revision.oid);
        expect(report.snapshot.config_base_oid).toBe(revision.oid);
      } else {
        expect(result.snapshot.target_content_oid).toBe(revision.oid);
        expect(result.config.architecture.schema_version).toBe("seg_architecture_v1");
      }
    },
  );
});
