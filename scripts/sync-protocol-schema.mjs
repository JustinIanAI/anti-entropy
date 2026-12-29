import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const documentPath = resolve(root, "docs/design/04-seg-contracts-and-schemas-v1.0.md");
const outputPath = resolve(root, "schemas/seg-protocols-v1.schema.json");
const document = readFileSync(documentPath, "utf8");
const match = document.match(/```json\n([\s\S]*?)```/);
if (!match) throw new Error("Protocol JSON Schema block not found in SEG-04");
const schema = JSON.stringify(JSON.parse(match[1]), null, 2) + "\n";

if (process.argv.includes("--check")) {
  const current = readFileSync(outputPath, "utf8");
  if (current !== schema) {
    console.error("seg-protocols schema is out of sync; run node scripts/sync-protocol-schema.mjs");
    process.exit(1);
  }
} else {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, schema);
}
