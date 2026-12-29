import type { EvaluationReport, RootCause } from "@seg/core";

export interface ReviewCommentProjection {
  root_causes: RootCause[];
  omitted_root_cause_ids: string[];
  markdown: string;
}

const SEVERITY_ORDER: Record<RootCause["severity"], number> = { S0: 0, S1: 1, S2: 2, S3: 3 };

export function projectReviewComment(
  report: EvaluationReport,
  max = 3,
): ReviewCommentProjection {
  const limit = Math.max(0, Math.floor(max));
  const ordered = report.root_causes
    .map((cause, index) => ({ cause, index }))
    .sort((left, right) =>
      SEVERITY_ORDER[left.cause.severity] - SEVERITY_ORDER[right.cause.severity]
      || left.index - right.index)
    .map(({ cause }) => cause);
  const selected = ordered.slice(0, limit);
  const omitted = ordered.slice(limit).map((cause) => cause.root_cause_id);
  const lines = [
    "## 反熵增根因收敛建议",
    "",
    "以下内容为只读蓝图与灰区核查建议，旁路输出，不阻塞合入。",
    "",
  ];
  for (const [index, cause] of selected.entries()) {
    lines.push(`${index + 1}. **${cause.severity} · ${cause.title}** (\`${cause.root_cause_id}\`)`);
    lines.push(`   - 收敛目标：\`${cause.remediation_blueprint.canonical_target}\``);
    lines.push(`   - 退出断言：${cause.remediation_blueprint.formal_exit_assertion}`);
  }
  if (selected.length === 0) lines.push("未生成顶层根因；完整 findings 仍保留在 JSON 报告中。");
  if (omitted.length > 0) {
    lines.push("", `其余 ${omitted.length} 条根因未在评论展开：${omitted.map((id) => `\`${id}\``).join(", ")}`);
  }
  return {
    root_causes: structuredClone(selected),
    omitted_root_cause_ids: omitted,
    markdown: lines.join("\n"),
  };
}
