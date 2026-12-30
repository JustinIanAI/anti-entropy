import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const maxFileLines = 300;

function files(directory, extension) {
  const absolute = join(root, directory);
  const result = [];
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith(extension)) result.push(child);
    }
  };
  try {
    walk(absolute);
  } catch {
    return [];
  }
  return result.sort();
}

const sourceFiles = [
  ...files("packages", ".ts").filter((path) => path.includes(`${join("src", "")}`)),
  ...files("scripts", ".mjs"),
];
const violations = [];
let totalLines = 0;
let maximum = 0;
for (const path of sourceFiles) {
  const source = readFileSync(path, "utf8");
  const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
  totalLines += lines;
  maximum = Math.max(maximum, lines);
  if (lines >= maxFileLines) {
    violations.push(`${relative(root, path)}: ${lines} lines (must be < ${maxFileLines})`);
  }
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
  const module = relative(root, path);
  if (module.startsWith("packages/core/") && imports.some((name) => name.startsWith("node:") || /^@seg\/(app|infra|surfaces)/.test(name))) {
    violations.push(`${module}: core has forbidden IO or upward imports`);
  }
  if (module.startsWith("packages/app/") && imports.some((name) => name.startsWith("@seg/surfaces"))) {
    violations.push(`${module}: app must not depend on surfaces`);
  }
  if (module.startsWith("packages/") && /\b(11639|12359|12462)\b/.test(source)) {
    violations.push(`${module}: real PR identifiers must not be hardcoded in production logic`);
  }
  if (/^packages\/(core|app|infra|surfaces)\//.test(module)) {
    const forbiddenMarkers = [
      ["LOOPX_PRIVATE_VERIFY_TREES_DIR", /LOOPX_PRIVATE_VERIFY_TREES_DIR/],
      ["external-pack binding", /external[-_ ]?pack/i],
      [".loopx default path", /\.loopx\b/],
    ];
    for (const [marker, pattern] of forbiddenMarkers) {
      const legacyReceiptAdapter = module === "packages/infra/src/native/receipt-v0.ts"
        && marker === ".loopx default path";
      if (!legacyReceiptAdapter && pattern.test(source)) {
        violations.push(`${module}: forbidden ${marker}`);
      }
    }
  }
}

const manifestPaths = [join(root, "package.json"), ...files("packages", "package.json")];
for (const path of manifestPaths) {
  const module = relative(root, path);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    violations.push(`${module}: invalid package manifest`);
    continue;
  }
  for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const name of Object.keys(manifest[section] ?? {})) {
      if (name === "loopx" || name.startsWith("@loopx/")) {
        violations.push(`${module}: forbidden LoopX package dependency ${name}`);
      }
    }
  }
}

const baselinePath = join(root, "scripts/seg-loc-baseline.json");
if (process.argv.includes("--update-baseline")) {
  writeFileSync(baselinePath, `${JSON.stringify({ max_total_lines: totalLines }, null, 2)}\n`);
}
let baseline;
try {
  baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
} catch {
  violations.push("scripts/seg-loc-baseline.json is missing; run node scripts/seg-arch-guard.mjs --update-baseline");
}
if (baseline && totalLines > baseline.max_total_lines) {
  violations.push(`total LOC ${totalLines} exceeds ratchet ${baseline.max_total_lines}`);
}

const output = {
  status: violations.length === 0 ? "PASS" : "FAIL",
  files: sourceFiles.length,
  total_lines: totalLines,
  loc_ratchet: baseline?.max_total_lines ?? null,
  max_file_lines: maximum,
  per_file_limit_exclusive: maxFileLines,
  violations,
};
process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
if (violations.length > 0) process.exitCode = 1;
