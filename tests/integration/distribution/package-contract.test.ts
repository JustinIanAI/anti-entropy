import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const packageNames = ["core", "infra", "app", "surfaces"] as const;

function manifest(name: string): any {
  return JSON.parse(readFileSync(resolve(root, `packages/${name}/package.json`), "utf8"));
}

describe("T23A-4 publishable package contracts", () => {
  it("keeps the monorepo root private and publishes all runtime packages with dist type entries", () => {
    const rootPackage = manifest("..");
    expect(rootPackage.private).toBe(true);

    for (const name of packageNames) {
      const pkg = manifest(name);
      expect(pkg.name).toBe(`@seg/${name}`);
      expect(pkg.private, name).toBe(false);
      expect(pkg.publishConfig, name).toMatchObject({ access: "public" });
      expect(pkg.files, name).toContain("dist");
      expect(pkg.scripts?.prepack, name).toContain("npm run build");
      for (const entry of Object.values(pkg.exports ?? {}) as any[]) {
        expect(entry.types, `${name} types`).toMatch(/^\.\/dist\/.*\.d\.ts$/);
        expect(entry.default, `${name} runtime`).toMatch(/^\.\/dist\/.*\.js$/);
      }
    }
    expect(manifest("surfaces").bin.seg).toBe("./dist/cli/seg.js");
  });

  it("declares third-party runtime dependencies at their actual package owners", () => {
    const app = manifest("app");
    expect(app.dependencies).toMatchObject({
      ajv: expect.any(String),
      "ajv-formats": expect.any(String),
      yaml: expect.any(String),
      "web-tree-sitter": expect.any(String),
      "tree-sitter-wasms": expect.any(String),
    });
    expect(manifest("surfaces").dependencies).toMatchObject({ yaml: expect.any(String) });
    expect(manifest("infra").dependencies).toMatchObject({
      "web-tree-sitter": expect.any(String),
      "tree-sitter-wasms": expect.any(String),
    });
  });

  it("ships generated schemas and skills without making them source-of-truth files", () => {
    const app = manifest("app");
    const surfaces = manifest("surfaces");
    expect(app.files).toContain("schemas");
    expect(surfaces.files).toContain("skills");
    expect(app.scripts?.prepack).toContain("copy-runtime-assets.mjs");
    expect(surfaces.scripts?.prepack).toContain("copy-runtime-assets.mjs");

    const rootPackage = manifest("..");
    expect(rootPackage.scripts.build).toContain("copy-runtime-assets.mjs");
    const ignore = readFileSync(resolve(root, ".gitignore"), "utf8");
    expect(ignore).toContain("packages/app/schemas/");
    expect(ignore).toContain("packages/surfaces/skills/");
    expect(existsSync(resolve(root, "scripts/copy-runtime-assets.mjs"))).toBe(true);
    expect(existsSync(resolve(root, "scripts/verify-package.mjs"))).toBe(true);
  });
});
