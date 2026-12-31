import type { EvaluationReport, EvidenceAnchor, Finding, RootCause } from "@seg/core";
import {
  collectModules,
  renderEvidenceTable,
  renderUnexpandedCandidatePreview,
  renderVerdictHeader,
} from "./review-comment-format.js";

export interface ReviewCommentOptions {
  includeShadowPreview?: boolean;
  previewRuleIds?: readonly string[];
}

export interface ReviewCommentProjection {
  root_causes: RootCause[];
  omitted_root_cause_ids: string[];
  omitted_root_causes: Array<{
    root_cause_id: string;
    reason: "rule_not_advisory" | "rule_not_in_preview" | "comment_limit";
  }>;
  presentation_mode: "advisory_only" | "trial";
  trial_root_cause_ids: string[];
  markdown: string;
}

const SEVERITY_ORDER: Record<RootCause["severity"], number> = { S0: 0, S1: 1, S2: 2, S3: 3 };

function findingsFor(cause: RootCause, report: EvaluationReport): Finding[] {
  const findingIds = new Set(cause.symptom_finding_ids);
  return report.findings.filter((finding) => findingIds.has(finding.finding_id));
}

function grayQuestionsFor(evidence: EvidenceAnchor[], report: EvaluationReport) {
  const locators = evidence.flatMap((item) => [item.locator, item.uri]);
  return report.ambiguous_obligations.filter((obligation) =>
    obligation.candidate_locators.some((candidate) =>
      locators.some((locator) => candidate === locator
        || candidate.includes(locator)
        || locator.includes(candidate))));
}

export function projectReviewComment(
  report: EvaluationReport,
  max = 3,
  options: ReviewCommentOptions = {},
): ReviewCommentProjection {
  const limit = Math.max(0, Math.floor(max));
  const includeShadowPreview = options.includeShadowPreview === true;
  const previewRuleIds = options.previewRuleIds ? new Set(options.previewRuleIds) : null;
  const findingById = new Map(report.findings.map((finding) => [finding.finding_id, finding]));
  const ordered = report.root_causes
    .map((cause, index) => ({ cause, index }))
    .sort((left, right) =>
      SEVERITY_ORDER[left.cause.severity] - SEVERITY_ORDER[right.cause.severity]
      || left.index - right.index)
    .map(({ cause }) => {
      const findings = cause.symptom_finding_ids.flatMap((id) => {
        const finding = findingById.get(id);
        return finding ? [finding] : [];
      });
      const advisory = findings.some((finding) => finding.rule_lifecycle === "advisory_review");
      const shadow = findings.filter((finding) => finding.rule_lifecycle === "shadow");
      const trial = includeShadowPreview && shadow.some((finding) =>
        !previewRuleIds || previewRuleIds.has(finding.rule_id));
      return {
        cause,
        advisory,
        trial,
        hasFilteredShadow: includeShadowPreview && previewRuleIds !== null && shadow.length > 0,
        eligible: advisory || trial,
      };
    });
  const selected = ordered.filter((item) => item.eligible).slice(0, limit);
  const selectedIds = new Set(selected.map((item) => item.cause.root_cause_id));
  const omittedDetails = ordered
    .filter((item) => !selectedIds.has(item.cause.root_cause_id))
    .map((item) => ({
      root_cause_id: item.cause.root_cause_id,
      reason: (item.eligible
        ? "comment_limit"
        : item.hasFilteredShadow ? "rule_not_in_preview" : "rule_not_advisory") as
        "comment_limit" | "rule_not_in_preview" | "rule_not_advisory",
    }));
  const omitted = omittedDetails.map((item) => item.root_cause_id);

  const gaps = [...report.missing, ...report.data_completeness.not_measured];
  const scopeAnchors = selected.length > 0
    ? selected.flatMap((item) => findingsFor(item.cause, report).flatMap((finding) => finding.evidence))
    : report.findings.flatMap((finding) => finding.evidence);
  const modules = collectModules(scopeAnchors);

  const lines = renderVerdictHeader({
    report,
    selectedCount: selected.length,
    allTrial: selected.length > 0 && selected.every((item) => item.trial),
    modules,
    gapsCount: gaps.length,
  });

  const associatedGrayIds = new Set<string>();
  if (selected.length > 0) {
    lines.push("### 二、重点问题与代码证据", "");
    for (const [index, item] of selected.entries()) {
      const cause = item.cause;
      const blueprint = cause.remediation_blueprint;
      const causeFindings = findingsFor(cause, report);
      const evidence = causeFindings.flatMap((finding) => finding.evidence);
      const causeModules = collectModules(evidence);
      const grayQuestions = grayQuestionsFor(evidence, report);

      lines.push(`#### ${index + 1}. [${cause.severity}] ${cause.title} (\`${cause.root_cause_id}\`)${item.trial ? " **[试用预览/未正式晋升]**" : ""}`);
      lines.push(`   - **问题说明**：${cause.causal_explanation}`);
      lines.push(`   - **涉及模块**：${causeModules.length > 0 ? causeModules.map((m) => `\`${m}\``).join("、") : "未定位到具体代码模块"}`);
      lines.push(`   - **收敛目标**：\`${blueprint.canonical_target}\` — ${blueprint.strategy_summary}`);
      renderEvidenceTable(lines, causeFindings);
      lines.push("   - **整改步骤**：");
      for (const [stepIndex, step] of blueprint.ordered_steps.entries()) {
        lines.push(`     ${stepIndex + 1}. ${step}`);
      }
      if (blueprint.preserve.length > 0) {
        lines.push(`   - **必须保留**：${blueprint.preserve.map((p) => `\`${p}\``).join("；")}`);
      }
      lines.push(`   - **退出标准**：${blueprint.formal_exit_assertion}`);
      lines.push(grayQuestions.length > 0 ? "   - **待确认灰区**：" : "   - **待确认灰区**：无已自动关联项（完整列表见 JSON）");
      for (const question of grayQuestions) {
        associatedGrayIds.add(question.obligation_id);
        lines.push(`     - \`${question.obligation_id}\` ${question.question_for_host_llm}（${question.goal_alignment_check}）`);
      }
      lines.push("");
    }
  } else {
    renderUnexpandedCandidatePreview(lines, report);
  }

  const otherGray = report.ambiguous_obligations.filter((item) => !associatedGrayIds.has(item.obligation_id));
  if (otherGray.length > 0) {
    lines.push("### 待确认灰区（需结合 PR 目标人工复核）", "");
    for (const question of otherGray) {
      lines.push(`- \`${question.obligation_id}\` ${question.question_for_host_llm}（${question.goal_alignment_check}）`);
    }
    lines.push("");
  }

  lines.push("### 检测边界与数据完整性", "");
  lines.push(`- 开放 PR 队列完整性：\`${report.data_completeness.open_pr_queue}\``);
  lines.push(`- 数据缺口：${gaps.length > 0 ? gaps.map((item) => `\`${item}\``).join("；") : "未登记显式缺口，仍需结合完整 JSON 判断"}`);
  if (omitted.length > 0) {
    const summaries = omittedDetails.map((item) => `\`${item.root_cause_id}\`(${item.reason})`);
    lines.push(`- 其余 ${omitted.length} 条根因未在评论展开：${summaries.join(", ")}`);
  }
  lines.push("- 完整 findings、evidence 与根因仍保留在 JSON 报告中。");

  return {
    root_causes: structuredClone(selected.map((item) => item.cause)),
    omitted_root_cause_ids: omitted,
    omitted_root_causes: omittedDetails,
    presentation_mode: includeShadowPreview ? "trial" : "advisory_only",
    trial_root_cause_ids: selected.filter((item) => item.trial).map((item) => item.cause.root_cause_id),
    markdown: lines.join("\n"),
  };
}
