import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("SEG workspace bootstrap", () => {
  it.each(["core", "app", "infra", "surfaces"])("has the %s package", (name) => {
    const packageRoot = resolve(root, "packages", name);
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8")) as {
      name: string;
      type: string;
      exports: { ".": { development: string; default: string } };
    };

    expect(manifest.name).toBe(`@seg/${name}`);
    expect(manifest.type).toBe("module");
    expect(manifest.exports["."].development).toBe("./src/index.ts");
    expect(manifest.exports["."].default).toBe("./dist/index.js");
    expect(existsSync(resolve(packageRoot, "src/index.ts"))).toBe(true);
  });

  it("enforces dependency direction between packages", () => {
    const allowedDependencies: Record<string, string[]> = {
      core: [],
      infra: ["@seg/core"],
      app: ["@seg/core", "@seg/infra"],
      surfaces: ["@seg/app", "@seg/core", "@seg/infra"],
    };

    for (const [name, allowed] of Object.entries(allowedDependencies)) {
      const manifest = JSON.parse(
        readFileSync(resolve(root, "packages", name, "package.json"), "utf8"),
      ) as { dependencies?: Record<string, string> };
      const dependencies = Object.keys(manifest.dependencies ?? {}).filter((dependency) =>
        dependency.startsWith("@seg/"),
      );
      expect(dependencies.sort()).toEqual([...allowed].sort());
    }
  });

  it("rejects forbidden package imports in source files", () => {
    const allowedImports: Record<string, string[]> = {
      core: ["@seg/core"],
      infra: ["@seg/core", "@seg/infra"],
      app: ["@seg/core", "@seg/infra", "@seg/app"],
      surfaces: ["@seg/core", "@seg/infra", "@seg/app", "@seg/surfaces"],
    };

    for (const [name, allowed] of Object.entries(allowedImports)) {
      for (const file of sourceFiles(resolve(root, "packages", name, "src"))) {
        const source = readFileSync(file, "utf8");
        const imports = [...source.matchAll(/from\s+["'](@seg\/[^/"']+)/g)].map((match) => match[1]!);
        for (const dependency of imports) {
          expect(allowed, `${file} imports ${dependency}`).toContain(dependency);
        }
      }
    }
  });

  it("runs the source and built CLI with the same version", () => {
    const source = execFileSync(process.execPath, ["--conditions=development", "--import", "tsx", "packages/surfaces/src/cli/seg.ts", "--version"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    const built = execFileSync(process.execPath, ["packages/surfaces/dist/cli/seg.js", "--version"], {
      cwd: root,
      encoding: "utf8",
    }).trim();

    expect(source).toBe("0.1.0");
    expect(built).toBe("0.1.0");
  });

  it("keeps real repository replay explicitly opt-in", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(root, "tests/fixtures/reference-manifest.json"), "utf8"),
    ) as { schema_version: string; replay: { enabled_env: string; root_env: string }; repositories: unknown[] };

    expect(manifest.schema_version).toBe("seg_reference_manifest_v1");
    expect(manifest.replay).toEqual({
      enabled_env: "SEG_RUN_REAL_REPO_TESTS=1",
      root_env: "SEG_REFERENCE_REPOS_ROOT",
    });
    expect(manifest.repositories.length).toBeGreaterThan(0);
  });
});
