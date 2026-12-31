import type { EvaluationReport, EvidenceAnchor, Finding } from "@seg/core";

export function extractPathFromAnchor(anchor: EvidenceAnchor): string | null {
  const fromLocator = anchor.locator.replace(/:\d+(?:-\d+)?$/, "").trim();
  if (fromLocator && fromLocator.includes("/")) return fromLocator;
  const fromUri = anchor.uri.replace(/^git:(?:[0-9a-f]{40,64}:)?/i, "").trim();
  if (fromUri) return fromUri;
  return fromLocator || null;
}

export function moduleOfPath(filePath: string): string {
  const normalized = filePath.replace(/^\/+/, "");
  const slash = normalized.lastIndexOf("/");
  return slash > 0 ? normalized.slice(0, slash) : normalized;
}

export function collectModules(anchors: readonly EvidenceAnchor[]): string[] {
  const modules = new Set<string>();
  for (const anchor of anchors) {
    const filePath = extractPathFromAnchor(anchor);
    if (filePath) modules.add(moduleOfPath(filePath));
  }
  return [...modules].sort();
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

function formatRole(anchor: EvidenceAnchor, isPrimary: boolean): string {
  if (isPrimary) return "原始位置";
  if (anchor.role === "counter") return "对照位置";
  if (anchor.role === "missing") return "缺失证据";
  return "关联文件";
}

function formatAuditAnchor(anchor: EvidenceAnchor): string {
  const blob = anchor.blob_oid ? `, blob=\`${anchor.blob_oid}\`` : "";
  return `\`${anchor.evidence_id}\` (\`${anchor.uri}\`, rev=\`${anchor.revision}\`${blob})`;
}

export function renderVerdictHeader(input: {
  report: EvaluationReport;
  selectedCount: number;
  allTrial: boolean;
  modules: readonly string[];
  gapsCount: number;
}): string[] {
  const { report, selectedCount, allTrial, modules, gapsCount } = input;
  const anchor = report.snapshot.pr_goal_anchor?.trim();
  const targetDesc = anchor
    ? (/^\d+$/.test(anchor) ? `PR #${anchor}` : `${report.snapshot.target_kind} · 目标：${anchor}`)
    : report.snapshot.target_kind;
  const shortRev = report.snapshot.target_content_oid
    ? report.snapshot.target_content_oid.slice(0, 10)
    : "unknown";

  let verdict: string;
  if (selectedCount > 0 && !allTrial) {
    verdict = `🔴 **存在明确熵增/架构问题**（展开 ${selectedCount} 项重点根因，共 ${report.findings.length} 条检测证据）`;
  } else if (selectedCount > 0 && allTrial) {
    verdict = `🟡 **发现疑似熵增信号（试用预览）**（展开 ${selectedCount} 项候选根因，共 ${report.findings.length} 条证据；规则处于试用阶段，请结合业务语义确认）`;
  } else if (report.findings.length > 0) {
    verdict = `🟡 **发现 ${report.findings.length} 条候选熵增信号，但未展开为阻塞根因（\`no blocking findings\`）** — 规则当前处于观察阶段或受展开上限限制，但这**不等于 clean**。`;
  } else if (gapsCount > 0) {
    verdict = `⚪ **当前检测范围未发现明确熵增问题（\`no blocking findings\`），但存在 ${gapsCount} 项未测量/数据缺口** — 因此**不等于 clean**。`;
  } else {
    verdict = "🟢 **未发现明确熵增问题（`no blocking findings`）** — 当前检测范围内未触发根因；静态检测存在语义边界，仍**不等于 clean**。";
  }

  const lines = [
    "## 反熵增检测报告",
    "",
    "> **旁路架构演进建议，不阻塞合入**。以下按“结论 → 涉及模块 → 原始与关联代码证据 → 整改建议”组织。",
    "",
    "### 一、总结论",
    "",
    `- **是否存在熵增问题**：${verdict}`,
    `- **分析对象**：\`${report.snapshot.repository}\`（${targetDesc} · 版本 \`${shortRev}\`）`,
    `- **涉及代码模块**：${modules.length > 0 ? modules.map((item) => `\`${item}\``).join("、") : "未定位到具体代码模块"}`,
    "",
  ];
  return lines;
}

export function renderEvidenceTable(lines: string[], findings: readonly Finding[]): void {
  const rows: Array<{ anchor: EvidenceAnchor; isPrimary: boolean }> = [];
  for (const finding of findings) {
    for (const [index, anchor] of finding.evidence.entries()) {
      rows.push({ anchor, isPrimary: index === 0 });
    }
  }
  if (rows.length === 0) {
    lines.push("- 证据：无已解析锚点（不得视为已证实）");
    return;
  }
  lines.push("- **证据定位（原始文件 → 关联文件）**：");
  lines.push("");
  lines.push("| 角色 | 文件与行号 | 所属模块 | 相似度 | 审计锚点 |");
  lines.push("| --- | --- | --- | ---: | --- |");
  for (const { anchor, isPrimary } of rows) {
    const filePath = extractPathFromAnchor(anchor);
    const mod = filePath ? `\`${escapeCell(moduleOfPath(filePath))}\`` : "—";
    const sim = typeof anchor.ast_jaccard === "number"
      ? `${(anchor.ast_jaccard * 100).toFixed(1)}%`
      : "—";
    lines.push(
      `| ${formatRole(anchor, isPrimary)} | \`${escapeCell(anchor.locator)}\` | ${mod} | ${sim} | ${escapeCell(formatAuditAnchor(anchor))} |`,
    );
  }
  lines.push("");
}

export function renderUnexpandedCandidatePreview(lines: string[], report: EvaluationReport, maxRows = 5): void {
  if (report.findings.length === 0) return;
  const allShadow = report.findings.every((finding) => finding.rule_lifecycle === "shadow");
  lines.push("### 二、未展开的候选信号速览");
  lines.push("");
  lines.push(
    allShadow
      ? "以下为当前观察期（`shadow`）命中的代码位置，默认不展开为阻塞根因；如需完整蓝图请启用 `--trial` 或查看 JSON 报告："
      : "以下为未在顶层根因展开的候选代码位置（可能受观察期规则或展开上限限制），完整明细见 JSON 报告：",
  );
  lines.push("");
  lines.push("| 原始文件与行号 | 所属模块 | 规则 | 相似度 | 说明 |");
  lines.push("| --- | --- | --- | ---: | --- |");
  for (const finding of report.findings.slice(0, maxRows)) {
    const primary = finding.evidence[0];
    const locator = primary ? primary.locator : "—";
    const filePath = primary ? extractPathFromAnchor(primary) : null;
    const mod = filePath ? `\`${escapeCell(moduleOfPath(filePath))}\`` : "—";
    const sim = typeof primary?.ast_jaccard === "number"
      ? `${(primary.ast_jaccard * 100).toFixed(1)}%`
      : "—";
    lines.push(`| \`${escapeCell(locator)}\` | ${mod} | \`${escapeCell(finding.rule_id)}\` | ${sim} | ${escapeCell(finding.title)} |`);
  }
  if (report.findings.length > maxRows) {
    lines.push("", `> 其余 ${report.findings.length - maxRows} 条候选信号已省略，完整明细见 JSON 报告。`);
  }
  lines.push("");
}
