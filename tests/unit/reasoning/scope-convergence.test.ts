import { describe, expect, it } from "vitest";
import { createEmptyDiffBuckets, type DiffBuckets } from "@seg/core";
import { assessScope } from "@seg/app";

function production(files: number, additions: number, deletions = 0): DiffBuckets {
  const buckets = createEmptyDiffBuckets();
  buckets.production_code = {
    files,
    additions,
    deletions,
    net_additions: additions - deletions,
  };
  return buckets;
}

const converged = {
  commits: 31,
  callerFilesMigrated: 12,
  netBoilerplateReduction: 5_000,
  deletedOldModules: ["old/a.ts", "old/b.ts"],
};

describe("five-bucket scope and foundation convergence", () => {
  it("recognizes the fast lane only when all production budgets pass", () => {
    expect(assessScope({ buckets: production(10, 500, 300) }).fast_lane).toBe(true);
    expect(assessScope({ buckets: production(11, 10, 10) }).fast_lane).toBe(false);
    expect(assessScope({ buckets: production(2, 501, 10) }).fast_lane).toBe(false);
    expect(assessScope({ buckets: production(2, 10, 301) }).fast_lane).toBe(false);
  });

  it("uses commits, net production additions and non-mechanical files for drift", () => {
    expect(assessScope({ buckets: production(3, 10), commits: 13 }).drift).toBe(true);
    expect(assessScope({ buckets: production(3, 1_501) }).drift).toBe(true);
    expect(assessScope({ buckets: production(21, 100) }).drift).toBe(true);
    expect(assessScope({ buckets: production(20, 1_500), commits: 12 }).drift).toBe(false);
  });

  it("does not treat large deletions or mechanical caller migration as drift by themselves", () => {
    const deletionOnly = assessScope({ buckets: production(12, 0, 4_000), commits: 2 });
    expect(deletionOnly.drift).toBe(false);

    const buckets = production(2, 100);
    buckets.mechanical_caller_migration = {
      files: 80,
      additions: 800,
      deletions: 160,
      net_additions: 640,
    };
    expect(assessScope({ buckets, commits: 3 }).drift).toBe(false);
  });

  it("exempts a large convergence only with callers, boilerplate reduction and physical deletion", () => {
    const large = production(30, 3_813);
    expect(assessScope({ buckets: large, ...converged })).toMatchObject({
      drift: false,
      exemption_applied: true,
    });

    for (const missing of [
      { callerFilesMigrated: 2 },
      { netBoilerplateReduction: 0 },
      { deletedOldModules: [] },
    ]) {
      const assessment = assessScope({ buckets: large, ...converged, ...missing });
      expect(assessment.exemption_applied).toBe(false);
      expect(assessment.drift).toBe(true);
    }
  });

  it("never exempts a never_cut assertion removal", () => {
    const assessment = assessScope({
      buckets: production(30, 3_813),
      ...converged,
      neverCutViolation: true,
    });
    expect(assessment).toMatchObject({ drift: true, exemption_applied: false });
    expect(assessment.reasons).toContain("never_cut_not_exemptible");
  });
});
