import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "docs/design/04-seg-contracts-and-schemas-v1.0.md");
const markdown = readFileSync(source, "utf8");
const pattern = /#### `skills\/([^/`]+)\/SKILL\.md`[^\n]*\n```markdown\n([\s\S]*?)\n```/g;
const skills = [...markdown.matchAll(pattern)].map((match) => ({
  name: match[1],
  body: `${match[2]}\n`,
}));

if (skills.length !== 3) throw new Error(`Expected three canonical skills, found ${skills.length}`);
const check = process.argv.includes("--check");
const drift = [];
for (const skill of skills) {
  const path = resolve(root, "skills", skill.name, "SKILL.md");
  let current;
  try {
    current = readFileSync(path, "utf8");
  } catch {
    current = undefined;
  }
  if (current === skill.body) continue;
  if (check) {
    drift.push(`skills/${skill.name}/SKILL.md`);
    continue;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, skill.body);
}

if (check && drift.length > 0) {
  console.error(`Skill drift detected; run npm run skills:sync: ${drift.join(", ")}`);
  process.exit(1);
}
console.log(check ? "Skill assets match 04 templates." : `Synchronized ${skills.length} skills.`);
