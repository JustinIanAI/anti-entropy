#!/usr/bin/env node
import { InputError } from "@seg/app/errors";
import { stableStringify } from "@seg/core/serialization";
import { parseCliOptions, USAGE, UsageError } from "./cli-options.js";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    const { SEG_VERSION } = await import("@seg/core");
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
  const strict = parsed.values["strict-self-check"] || parsed.values.strict;
  try {
    if (command === "init") {
      const { runInitCommand } = await import("./init-command.js");
      return runInitCommand(parsed);
    }

    if (command === "rule" && subcommand === "feedback") {
      const { runRuleFeedback } = await import("./rule-command.js");
      return runRuleFeedback(parsed.values);
    }

    if (command === "rule" && subcommand === "promote") {
      const { runRulePromotion } = await import("./rule-command.js");
      return runRulePromotion(parsed.values);
    }

    if (command === "rule" && subcommand === "demote") {
      if (!parsed.values.rule || parsed.values.reason === undefined) {
        throw new UsageError("rule demote requires --rule and --reason");
      }
      if (parsed.values.format !== "json") {
        throw new InputError("unsupported_format", "rule demote supports --format json");
      }
      const { demoteRule } = await import("@seg/app");
      const result = demoteRule({
        cwd: parsed.values.cwd ?? process.cwd(),
        ruleId: parsed.values.rule,
        reason: parsed.values.reason,
      });
      process.stdout.write(`${stableStringify(result)}\n`);
      return 0;
    }

    if (command === "playbook") {
      const { PLAYBOOK_CATALOG, RULES } = await import("@seg/core");
      if (subcommand !== "list" && subcommand !== "show") {
        throw new UsageError(`unknown subcommand: playbook ${subcommand ?? ""}`.trim());
      }
      if (subcommand === "show" && !parsed.values.playbook) {
        throw new UsageError("playbook show requires --playbook");
      }
      if (parsed.values.format !== "json") {
        throw new InputError("unsupported_format", `playbook ${subcommand} supports --format json`);
      }
      if (subcommand === "show") {
        const playbookId = parsed.values.playbook!;
        const entry = PLAYBOOK_CATALOG.find((item) => item.playbook_id === playbookId);
        if (!entry) throw new InputError("unknown_playbook", `unknown playbook: ${playbookId}`);
        process.stdout.write(`${stableStringify(entry)}\n`);
        return 0;
      }
      const ruleId = parsed.values.rule;
      if (ruleId && !RULES.some((rule) => rule.id === ruleId)) {
        throw new InputError("unknown_rule", `unknown rule: ${ruleId}`);
      }
      const entries = PLAYBOOK_CATALOG
        .filter((entry) => !ruleId || entry.applicable_rule_ids.includes(ruleId))
        .sort((left, right) => left.playbook_id.localeCompare(right.playbook_id));
      process.stdout.write(`${stableStringify(entries)}\n`);
      return 0;
    }

    if (command === "self-test") {
      const { runSelfTest, selfTestExitCode } = await import("@seg/app");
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
    if (command === "preflight") {
      const checkOnly = [
        "config-base", "base-oid", "base", "target-oid", "target", "pr",
        "remote-pr-head", "remote-head", "expected-head", "native-receipt",
        "receipt-diff-hash", "level-b", "lang-level-b",
      ] as const;
      const unsupported = checkOnly.find((flag) => {
        const value = parsed.values[flag];
        return value !== undefined && value !== false;
      });
      if (unsupported) {
        throw new UsageError(`preflight does not support --${unsupported}; use check for immutable snapshots`);
      }
      const { runPreflightCommand } = await import("./preflight-command.js");
      return await runPreflightCommand(parsed);
    }
    if (command === "check") {
      const { runCheckCommand } = await import("./check-command.js");
      return await runCheckCommand(parsed);
    }
    if (command === "review-lens" || command === "review") {
      const { runReviewLens } = await import("./local-commands.js");
      return await runReviewLens(parsed);
    }
    if (command === "verify-citations") {
      const { runVerifyCitations } = await import("./citation-command.js");
      return await runVerifyCitations(parsed);
    }
    if (command === "queue" && subcommand === "inspect") {
      const { runQueueInspect } = await import("./local-commands.js");
      return await runQueueInspect(parsed);
    }
    if (command === "digest" && subcommand === "build") {
      const { runDigestBuild } = await import("./local-commands.js");
      return await runDigestBuild(parsed);
    }
    if (command === "plugin" && subcommand === "install") {
      const { runPluginInstall } = await import("./plugin-command.js");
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
