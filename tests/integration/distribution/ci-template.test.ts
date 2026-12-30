import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

describe("T23A-5 GitHub PR artifact workflow", () => {
  it("uses read-only PR analysis, a fixed release and always retains report artifacts", () => {
    const workflowPath = resolve(root, "examples/ci/github/pr-review.yml");
    const workflow = parse(readFileSync(workflowPath, "utf8"));
    expect(workflow.on.pull_request).toBeDefined();
    expect(workflow.permissions).toEqual({ contents: "read", "pull-requests": "read" });

    const steps = workflow.jobs.review.steps as any[];
    const checkout = steps.find((step) => step.uses === "actions/checkout@v4");
    expect(checkout.with?.["fetch-depth"]).toBe(0);
    const setupNode = steps.find((step) => step.uses === "actions/setup-node@v4");
    expect(setupNode.with["node-version"]).toBe(22);
    expect(steps.some((step) => step.uses === "actions/upload-artifact@v4" && step.if === "always()")).toBe(true);

    const scripts = steps.map((step) => step.run ?? "").join("\n");
    expect(scripts).toContain("@seg/surfaces@0.1.0");
    expect(scripts).toContain("review-lens --pr");
    expect(scripts).toContain("--format json");
    expect(scripts).toContain("report.json");
    expect(scripts).toContain("stderr.log");
    expect(scripts).toContain("review_comment?.markdown");
    expect(scripts.match(/review-lens/g)).toHaveLength(1);

    const upload = steps.find((step) => step.uses === "actions/upload-artifact@v4");
    expect(upload.with.path).toContain("report.json");
    expect(upload.with.path).toContain("report.md");
    expect(upload.with.path).toContain("stderr.log");
    expect(upload.with["include-hidden-files"]).toBe(true);

    const serialized = JSON.stringify(workflow);
    expect(serialized).not.toMatch(/pull-requests"\s*:\s*"write|issues"\s*:\s*"write/);
    expect(serialized).not.toContain("workflow_run");
    expect(serialized).not.toContain("github-script");
    expect(scripts).not.toContain("gh pr comment");
    expect(scripts).not.toContain("pulls/{pull_number}/comments");

    for (const step of steps.filter((item) => typeof item.run === "string")) {
      const bash = spawnSync("bash", ["-n"], { input: step.run, encoding: "utf8" });
      expect(bash.status, bash.stderr).toBe(0);
    }
    const analysis = steps.find((step) => step.name === "Analyze PR and retain reports");
    const nodeScript = analysis.run.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\nNODE/)?.[1];
    expect(nodeScript).toBeTruthy();
    const nodeCheck = spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input: nodeScript,
      encoding: "utf8",
    });
    expect(nodeCheck.status, nodeCheck.stderr).toBe(0);
  });
});
