import type { EvaluationReport, EvidenceAnchor, RootCause } from "@seg/core";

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

function evidenceFor(cause: RootCause, report: EvaluationReport): EvidenceAnchor[] {
  const findingIds = new Set(cause.symptom_finding_ids);
  return report.findings
    .filter((finding) => findingIds.has(finding.finding_id))
    .flatMap((finding) => finding.evidence);
}

function grayQuestionsFor(cause: RootCause, evidence: EvidenceAnchor[], report: EvaluationReport) {
  const locators = evidence.flatMap((item) => [item.locator, item.uri]);
  return report.ambiguous_obligations.filter((obligation) =>
    obligation.candidate_locators.some((candidate) =>
      locators.some((locator) => candidate === locator
        || candidate.includes(locator)
        || locator.includes(candidate))));
}

function renderEvidence(lines: string[], evidence: EvidenceAnchor[]): void {
  if (evidence.length === 0) {
    lines.push("   - 证据：无已解析锚点（不得视为已证实）");
    return;
  }
  lines.push("   - 证据锚点：");
  for (const item of evidence) {
    const blob = item.blob_oid ? `; blob=\`${item.blob_oid}\`` : "";
    lines.push(`     - \`${item.evidence_id}\` ${item.role}; \`${item.uri}\`; revision=\`${item.revision}\`; locator=\`${item.locator}\`${blob}`);
  }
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
  const lines = [
    "## 反熵增根因收敛建议",
    "",
    "**旁路架构演进建议，不阻塞合入**。以下为只读蓝图与灰区核查建议。",
    "",
  ];
  const associatedGrayIds = new Set<string>();
  for (const [index, item] of selected.entries()) {
    const cause = item.cause;
    const blueprint = cause.remediation_blueprint;
    const evidence = evidenceFor(cause, report);
    const grayQuestions = grayQuestionsFor(cause, evidence, report);
    lines.push(`${index + 1}. **${cause.severity} · ${cause.title}** (\`${cause.root_cause_id}\`)${item.trial ? " **[试用预览/未正式晋升]**" : ""}`);
    lines.push(`   - 收敛目标：\`${blueprint.canonical_target}\``);
    lines.push(`   - 策略：${blueprint.strategy_summary}`);
    lines.push("   - 蓝图步骤：");
    for (const [stepIndex, step] of blueprint.ordered_steps.entries()) {
      lines.push(`     ${stepIndex + 1}. ${step}`);
    }
    if (blueprint.preserve.length > 0) {
      lines.push(`   - 必须保留：${blueprint.preserve.map((item) => `\`${item}\``).join("；")}`);
    }
    lines.push(`   - 正式退出断言：${blueprint.formal_exit_assertion}`);
    renderEvidence(lines, evidence);
    lines.push(grayQuestions.length > 0 ? "   - 待确认灰区：" : "   - 待确认灰区：无已自动关联项（完整列表见 JSON）");
    for (const question of grayQuestions) {
      associatedGrayIds.add(question.obligation_id);
      lines.push(`     - \`${question.obligation_id}\` ${question.question_for_host_llm}（${question.goal_alignment_check}）`);
    }
  }
  const otherGray = report.ambiguous_obligations.filter((item) => !associatedGrayIds.has(item.obligation_id));
  if (otherGray.length > 0) {
    lines.push("", "### 其他待确认灰区（未能自动关联到已展开根因）");
    for (const question of otherGray) {
      lines.push(`- \`${question.obligation_id}\` ${question.question_for_host_llm}（${question.goal_alignment_check}）`);
    }
  }
  if (selected.length === 0) {
    lines.push("**no blocking findings**：当前投影未选择顶层根因，但这**不等于 clean**。");
  }
  const gaps = [...report.missing, ...report.data_completeness.not_measured];
  lines.push("");
  lines.push(`开放 PR 队列完整性：\`${report.data_completeness.open_pr_queue}\``);
  lines.push(`数据缺口：${gaps.length > 0 ? gaps.map((item) => `\`${item}\``).join("；") : "未登记显式缺口，仍需结合完整 JSON 判断"}`);
  if (selected.length === 0) {
    lines.push("完整 findings 与 evidence 仍保留在 JSON 报告中。");
  }
  if (omitted.length > 0) {
    const summaries = omittedDetails.map((item) => `\`${item.root_cause_id}\`(${item.reason})`);
    lines.push("", `其余 ${omitted.length} 条根因未在评论展开：${summaries.join(", ")}`);
    lines.push("完整 findings、evidence 与根因仍保留在 JSON 报告中。");
  }
  return {
    root_causes: structuredClone(selected.map((item) => item.cause)),
    omitted_root_cause_ids: omitted,
    omitted_root_causes: omittedDetails,
    presentation_mode: includeShadowPreview ? "trial" : "advisory_only",
    trial_root_cause_ids: selected.filter((item) => item.trial).map((item) => item.cause.root_cause_id),
    markdown: lines.join("\n"),
  };
}
