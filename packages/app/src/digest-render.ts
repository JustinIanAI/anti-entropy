import type { ConvergenceDigest, DigestEvidence, DigestGroup } from "./digest-types.js";

export function renderDigestMarkdown(digest: Omit<ConvergenceDigest, "markdown">): string {
  const lines = ["# Cross-PR convergence digest", ""];
  if (digest.status === "unavailable") {
    lines.push(`Status: unavailable`, `Reason: ${digest.reason ?? "no_data"}`, "", "No convergence blueprint was generated.");
    return lines.join("\n");
  }
  lines.push(
    `Digest: \`${digest.digest_id ?? ""}\``,
    `Threshold: ${digest.min_occurrences_across_prs} distinct PRs`,
    `Candidates: ${digest.groups.filter((group) => group.status === "convergence_candidate").length}`,
    "",
  );
  for (const group of digest.groups) {
    lines.push(`## ${group.status === "convergence_candidate" ? "Convergence candidate" : "Below threshold"}: ${group.digest_id}`, "");
    lines.push(`Phenomenon: \`${group.phenomenon_signature}\``, `Category: ${group.category}`, `Distinct PRs: ${group.distinct_pr_count}`, "");
    if (!group.blueprint) {
      lines.push("No recommendation is generated until the distinct-PR threshold is met.", "");
      continue;
    }
    lines.push(...renderImpact(group), ...renderEvidence(group, digest.evidence));
    lines.push("## Canonical target", "", `\`${group.blueprint.canonical_target}\``, "", group.blueprint.strategy_summary, "");
    lines.push("## Ordered steps", "");
    group.blueprint.ordered_steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    lines.push("", "## Preserve", "");
    if (group.blueprint.preserve.length === 0) lines.push("- None declared");
    else for (const item of group.blueprint.preserve) lines.push(`- ${item}`);
    lines.push("", "## Formal exit assertions", "");
    for (const assertion of group.blueprint.formal_exit_assertions) lines.push(`- \`${assertion}\``);
    lines.push(
      "",
      "## Playbook",
      "",
      `Slot: \`${group.blueprint.playbook_id}\``,
      `Mode: \`${group.blueprint.execution_mode}\``,
      "",
      "This is a blueprint_only/no code mutation/no ticket created. No Git push, PR/comment write, or ticket creation is performed.",
      "",
    );
  }
  return lines.join("\n");
}

function renderImpact(group: DigestGroup): string[] {
  const impact = group.impact;
  return [
    "## Impact",
    "",
    `- Findings: ${impact.finding_count}`,
    `- Rules: ${inlineList(impact.rules)}`,
    `- Paths: ${inlineList(impact.paths)}`,
    `- Buckets: ${inlineList(impact.buckets)}`,
    `- Severities: ${inlineList(Object.entries(impact.severities).sort(([left], [right]) => left.localeCompare(right)).map(([key, count]) => `${key}=${count}`))}`,
    "",
  ];
}

function renderEvidence(group: DigestGroup, allEvidence: DigestEvidence[]): string[] {
  const ids = new Set(group.evidence_ids);
  const evidence = allEvidence.filter((item) => ids.has(item.evidence_id));
  const lines = [
    "## Cross-PR evidence",
    "",
    "| PR | Head OID | Target content OID | Root cause | Findings |",
    "| --- | --- | --- | --- | ---: |",
  ];
  for (const item of evidence) {
    lines.push(`| ${cell(`${item.repository}#${item.pr_number}`)} | ${oid(item.head_oid)} | ${oid(item.target_content_oid)} | ${cell(item.root_cause_id)} | ${item.finding_count} |`);
  }
  lines.push("");
  return lines;
}

function inlineList(values: string[]): string {
  return values.length === 0 ? "none" : values.map((value) => `\`${value}\``).join(", ");
}

function oid(value: string | undefined): string {
  return value ? `\`${value}\`` : "not supplied";
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\s+/g, " ");
}
