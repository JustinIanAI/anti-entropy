import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const names = ["core", "infra", "app", "surfaces"];
const temporary = mkdtempSync(join(tmpdir(), "seg-package-verify-"));
const packDirectory = join(temporary, "packs");
const consumer = join(temporary, "consumer");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: options.capture ? "utf8" : undefined,
    maxBuffer: 32 * 1024 * 1024,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: { ...process.env, ...(options.env ?? {}) },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const output = options.capture ? `${result.stdout}\n${result.stderr}` : "";
    throw new Error(`${command} ${args.join(" ")} failed with ${result.status}\n${output}`);
  }
  return result;
}

function json(command, args, cwd) {
  const result = run(command, args, { cwd, capture: true });
  return JSON.parse(result.stdout);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

try {
  run("npm", ["run", "build"]);
  mkdirSync(packDirectory, { recursive: true });
  const tarballs = {};
  for (const name of names) {
    const directory = join(root, "packages", name);
    const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    run("npm", ["pack", "--pack-destination", packDirectory], {
      cwd: directory,
      env: { npm_config_loglevel: "error" },
    });
    const tarball = join(packDirectory, `seg-${name}-${pkg.version}.tgz`);
    assert(existsSync(tarball), `missing tarball: ${tarball}`);
    tarballs[`@seg/${name}`] = `file:${tarball}`;
  }

  mkdirSync(consumer, { recursive: true });
  writeFileSync(join(consumer, "package.json"), `${JSON.stringify({
    name: "seg-package-consumer",
    version: "1.0.0",
    private: true,
    dependencies: { "@seg/surfaces": tarballs["@seg/surfaces"] },
    overrides: tarballs,
  }, null, 2)}\n`);
  run("npm", ["install", "--no-audit", "--no-fund"], { cwd: consumer });

  for (const name of names) {
    assert(
      existsSync(join(consumer, "node_modules", "@seg", name, "package.json")),
      `consumer did not install @seg/${name}`,
    );
  }

  const segBin = join(consumer, "node_modules", ".bin", process.platform === "win32" ? "seg.cmd" : "seg");
  const help = run(segBin, ["--help"], { cwd: consumer, capture: true });
  assert(help.stdout.includes("seg"), "installed seg --help did not identify the CLI");

  run("git", ["init", "--quiet", "-b", "main"], { cwd: consumer });
  run("git", ["config", "user.name", "SEG Package Test"], { cwd: consumer });
  run("git", ["config", "user.email", "seg-package@example.invalid"], { cwd: consumer });

  const init = json(segBin, ["init", "--format", "json"], consumer);
  assert(init.config_base_oid === null, "seg init should report an unborn HEAD before the first commit");
  for (const file of ["architecture.yaml", "review.yaml"]) {
    assert(existsSync(join(consumer, ".seg", file)), `seg init omitted .seg/${file}`);
  }
  writeFileSync(join(consumer, ".gitignore"), "node_modules/\n");
  run("git", ["add", "."], { cwd: consumer });
  run("git", ["commit", "--quiet", "-m", "Add SEG trusted config"], { cwd: consumer });
  const head = run("git", ["rev-parse", "HEAD"], { cwd: consumer, capture: true }).stdout.trim();

  const check = json(segBin, ["check", "--target", "worktree", "--format", "json"], consumer);
  assert(check.analysis_status !== "input_error", `installed seg check returned input_error: ${JSON.stringify(check.error)}`);
  assert(check.snapshot?.config_base_oid === head, "installed seg check did not default trusted config to HEAD");
  assert(
    check.data_completeness?.not_measured?.includes("architecture_layers_not_declared"),
    "installed seg check lost the empty-layer completeness marker",
  );
  assert(
    existsSync(join(consumer, "node_modules/@seg/app/schemas/seg-protocols-v1.schema.json")),
    "installed @seg/app lacks runtime schemas",
  );

  const skillsTarget = join(temporary, "installed-skills");
  const plugin = json(segBin, [
    "plugin", "install", "--host", "generic", "--target", skillsTarget,
  ], consumer);
  assert(plugin.skills.length === 3, "installed plugin resolver did not find three skills");
  const installedSkills = readdirSync(join(skillsTarget, "skills"));
  assert(installedSkills.length === 3, `unexpected installed skills: ${installedSkills.join(", ")}`);
  for (const name of installedSkills) {
    assert(existsSync(join(skillsTarget, "skills", name, "SKILL.md")), `missing installed skill: ${name}`);
  }

  console.log("Package verification passed: help, init, HEAD-based check, schemas and skills from four local tarballs.");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
