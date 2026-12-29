#!/usr/bin/env node
import {
  demoteRule,
  InputError,
  runSelfTest,
  selfTestExitCode,
} from "@seg/app";
import { SEG_VERSION, stableStringify } from "@seg/core";
import { runCheckCommand } from "./check-command.js";
import {
  runDigestBuild,
  runQueueInspect,
  runReviewLens,
} from "./local-commands.js";
import { runPluginInstall } from "./plugin-command.js";
import { parseCliOptions, USAGE, UsageError } from "./cli-options.js";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`${SEG_VERSION}\n`);
    return 0;
  }

  let parsed: ReturnType<typeof parseCliOptions>;
  try {
    parsed = parseCliOptions(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  if (parsed.values.help || parsed.positionals.length === 0) {
    process.stdout.write(USAGE);
    return 0;
  }

  const [command, subcommand] = parsed.positionals;
  const strict = parsed.values["strict-self-check"];
  try {
    if (command === "rule" && subcommand === "demote") {
      if (!parsed.values.rule || parsed.values.reason === undefined) {
        throw new UsageError("rule demote requires --rule and --reason");
      }
      if (parsed.values.format !== "json") {
        throw new InputError("unsupported_format", "rule demote supports --format json");
      }
      const result = demoteRule({
        cwd: parsed.values.cwd ?? process.cwd(),
        ruleId: parsed.values.rule,
        reason: parsed.values.reason,
      });
      process.stdout.write(`${stableStringify(result)}\n`);
      return 0;
    }

    if (command === "self-test") {
      const result = await runSelfTest();
      if (parsed.values.format === "text") {
        for (const check of result.checks) {
          process.stdout.write(`${check.status} ${check.id}${check.detail ? `: ${check.detail}` : ""}\n`);
        }
      } else {
        process.stdout.write(`${stableStringify(result)}\n`);
      }
      return selfTestExitCode(result, strict);
    }
    if (command === "check" || command === "preflight") {
      return await runCheckCommand(command, parsed);
    }
    if (command === "review-lens" || command === "review") return runReviewLens(parsed);
    if (command === "queue" && subcommand === "inspect") return runQueueInspect(parsed);
    if (command === "digest" && subcommand === "build") return runDigestBuild(parsed);
    if (command === "plugin" && subcommand === "install") {
      process.stdout.write(`${stableStringify(runPluginInstall(parsed))}\n`);
      return 0;
    }
    if (command === "queue" || command === "digest" || command === "plugin") {
      throw new UsageError(`unknown subcommand: ${command} ${subcommand ?? ""}`.trim());
    }
    throw new UsageError(`unknown command: ${[command, subcommand].filter(Boolean).join(" ")}`);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n${USAGE}`);
      return 2;
    }
    const inputError = error instanceof InputError;
    const output = {
      schema_version: "seg_cli_error_v1",
      analysis_status: inputError ? "input_error" : "internal_error",
      error: {
        code: inputError ? error.code : "internal_error",
        message: error instanceof Error ? error.message : String(error),
      },
    };
    process.stdout.write(`${stableStringify(output)}\n`);
    return strict ? 1 : 0;
  }
}

main().then((code) => {
  process.exitCode = code;
});
