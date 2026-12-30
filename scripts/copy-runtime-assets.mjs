import { cpSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function replaceDirectory(source, destination) {
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true });
}

replaceDirectory(resolve(root, "schemas"), resolve(root, "packages/app/schemas"));
replaceDirectory(resolve(root, "skills"), resolve(root, "packages/surfaces/skills"));
