import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const guardSource = resolve(root, "scripts/seg-arch-guard.mjs");

describe("T23A-5 GitHub PR artifact workflow", () => {
  it("uses read-only PR analysis, a fixed release and always retains report artifacts", () => {
    const workflowPath = resolve(root, "examples/ci/github/pr-review.yml");
    const workflow = parse(readFileSync(workflowPath, "utf8"));
    expect(workflow.on.pull_request).toBeDefined();
    expect(workflow.permissions).toEqual({ contents: "read", "pull-requests": "read" });

    const steps = workflow.jobs.review.steps as any[];
    expect(steps.some((step) => step.uses === "actions/checkout@v4")).toBe(true);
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

function guardFixture() {
  const cwd = mkdtempSync(join(tmpdir(), "seg-loopx-guard-"));
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  copyFileSync(guardSource, join(cwd, "scripts/seg-arch-guard.mjs"));
  writeFileSync(join(cwd, "scripts/seg-loc-baseline.json"), JSON.stringify({ max_total_lines: 100000 }));
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ private: true }));
  return {
    cwd,
    write(path: string, content: string) {
      const absolute = join(cwd, path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
    },
    run() {
      const result = spawnSync(process.execPath, [join(cwd, "scripts/seg-arch-guard.mjs")], {
        cwd,
        encoding: "utf8",
      });
      return { status: result.status, report: JSON.parse(result.stdout) };
    },
    cleanup() {
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

describe("T23A-5 LoopX-free architecture guard", () => {
  it.each([
    ["packages/app/package.json", JSON.stringify({ dependencies: { "@loopx/private-verify": "1.0.0" } }), "forbidden LoopX package dependency"],
    ["package.json", JSON.stringify({ devDependencies: { loopx: "1.0.0" } }), "forbidden LoopX package dependency"],
    ["packages/core/src/private.ts", "export const dir = process.env.LOOPX_PRIVATE_VERIFY_TREES_DIR;", "LOOPX_PRIVATE_VERIFY_TREES_DIR"],
    ["packages/app/src/external.ts", "export const binding = 'external-pack-binding';", "external-pack"],
    ["packages/surfaces/src/legacy-path.ts", "export const path = '.loopx/receipt.json';", ".loopx"],
    ["packages/infra/src/private.ts", "export const dir = process.env.LOOPX_PRIVATE_VERIFY_TREES_DIR;", "LOOPX_PRIVATE_VERIFY_TREES_DIR"],
    ["packages/infra/src/external.ts", "export const binding = 'external-pack-binding';", "external-pack"],
    ["packages/infra/src/other-path.ts", "export const path = '.loopx/other.json';", ".loopx"],
  ])("blocks %s", (path, content, expected) => {
    const fixture = guardFixture();
    try {
      fixture.write(path, content);
      const result = fixture.run();
      expect(result.status).toBe(1);
      expect(result.report.violations.join("\n")).toContain(expected);
    } finally {
      fixture.cleanup();
    }
  });

  it("allows only the explicit infra legacy receipt adapter and historical documentation", () => {
    const fixture = guardFixture();
    try {
      fixture.write("packages/app/package.json", JSON.stringify({ dependencies: { yaml: "^2.9.1" } }));
      fixture.write("packages/infra/src/native/receipt-v0.ts", "export const path = '.loopx/anti_entropy_receipt.json';");
      fixture.write("docs/research/history.md", "@loopx/* LOOPX_PRIVATE_VERIFY_TREES_DIR external-pack .loopx");
      const result = fixture.run();
      expect(result.status, result.report.violations.join("\n")).toBe(0);
    } finally {
      fixture.cleanup();
    }
  });
});
