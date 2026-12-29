import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const runtimeDirectory = dirname(fileURLToPath(import.meta.url));

function hashRuntimeSources(): string {
  const hash = createHash("sha256").update(process.versions.node);
  const output = basename(runtimeDirectory);
  const packages = resolve(runtimeDirectory, "../..");
  const visit = (directory: string, prefix: string): void => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relative = `${prefix}/${entry.name}`;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path, relative);
      else if (entry.isFile() && /\.(?:js|ts)$/.test(entry.name)) {
        hash.update(relative).update(readFileSync(path));
      }
    }
  };
  for (const pkg of ["app", "core", "infra"]) {
    visit(join(packages, pkg, output), pkg);
  }
  return hash.digest("hex");
}

function hashGrammars(): string {
  const hash = createHash("sha256");
  const assets = [
    "web-tree-sitter/tree-sitter.wasm",
    "tree-sitter-wasms/out/tree-sitter-typescript.wasm",
    "tree-sitter-wasms/out/tree-sitter-javascript.wasm",
    "tree-sitter-wasms/out/tree-sitter-python.wasm",
  ];
  for (const asset of assets) {
    try {
      hash.update(asset).update(readFileSync(require.resolve(asset)));
    } catch {
      hash.update(asset).update("unavailable");
    }
  }
  return hash.digest("hex");
}

export const DETECTOR_VERSIONS = Object.freeze({
  runtime: hashRuntimeSources(),
  grammars: hashGrammars(),
});
