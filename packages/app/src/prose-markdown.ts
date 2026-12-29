export interface ProseReference {
  raw: string;
  target: string;
  fragment?: string;
  codeLine?: number;
  line: number;
}

export interface ExtractedProse {
  references: ProseReference[];
  issues: string[];
}

const CODE_EXTENSION = "(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|cpp|c|h|md|json|yaml|yml)";
const PATH_REFERENCE = new RegExp(
  `((?:\\.\\.?\\/|\\/)?(?:[\\w@.-]+\\/)*[\\w@.-]+\\.${CODE_EXTENSION})(?:#([A-Za-z_$][\\w$.-]*)|:(\\d+))?`,
  "g",
);

export function activeMarkdownLines(text: string): Array<{ line: number; text: string }> {
  const result: Array<{ line: number; text: string }> = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((value, index) => {
    if (/^\s*(```|~~~)/.test(value)) {
      fenced = !fenced;
      return;
    }
    if (!fenced) result.push({ line: index + 1, text: value });
  });
  return result;
}

export function extractProseReferences(text: string, path: string): ExtractedProse {
  const references: ProseReference[] = [];
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const { line, text: value } of activeMarkdownLines(text)) {
    const destinations = [...value.matchAll(/\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)/g)];
    const definitions = [...value.matchAll(/^\s*\[[^\]\n]+\]:\s*(\S+)/g)];
    for (const match of [...destinations, ...definitions]) {
      let raw = match[1]!.replace(/^<|>$/g, "");
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue;
      if (raw.includes("{{") || raw.includes("${") || /^(?:www\.|example\.)/i.test(raw)) continue;
      raw = raw.split(/[?#]/, 1)[0] + (raw.includes("#") ? `#${raw.split("#").slice(1).join("#")}` : "");
      try {
        raw = decodeURIComponent(raw);
      } catch {
        issues.push(`prose_reference_not_measured:${path}:${line}`);
        continue;
      }
      if (new RegExp(`\\.${CODE_EXTENSION}(?:#[A-Za-z_$][\\w$.-]*|:\\d+)$`).test(raw)) continue;
      const [target, fragment] = raw.split("#", 2);
      const key = `${line}:${raw}`;
      if (target && !seen.has(key)) {
        seen.add(key);
        references.push({ raw, target, ...(fragment ? { fragment } : {}), line });
      }
    }

    for (const match of value.matchAll(PATH_REFERENCE)) {
      const raw = match[0];
      const index = match.index ?? 0;
      const prefix = value.slice(0, index);
      if (/(?:https?|ftp):\/\/[^\s`]*$/.test(prefix)) continue;
      if (raw.includes("{{") || raw.includes("}}") || /(?:\{\{|\$\{)$/.test(prefix)) continue;
      if (!match[2] && !match[3] && !/`[^`]*$/.test(prefix)) continue;
      const key = `${line}:${match[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      references.push({
        raw,
        target: match[1]!,
        ...(match[2] ? { fragment: match[2] } : {}),
        ...(match[3] ? { codeLine: Number(match[3]) } : {}),
        line,
      });
    }
  }
  return { references, issues };
}

export function markdownAnchors(text: string): Set<string> {
  const counts = new Map<string, number>();
  const anchors = new Set<string>();
  for (const match of text.matchAll(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const explicit = /\{#([\w-]+)\}\s*$/.exec(match[1]!);
    const base = explicit?.[1] ?? match[1]!
      .replace(/<[^>]+>/g, "")
      .replace(/[`*_~]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .trim()
      .replace(/\s+/g, "-");
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

export type AdrStatus = "active" | "historical" | "unknown";

export function adrStatus(path: string, text: string): AdrStatus {
  if (/(?:^|\/)(?:archive|archived|history)\//.test(path)) return "historical";
  const match = /^(?:status|状态)\s*:\s*["']?([A-Za-z_-]+)/im.exec(text);
  if (!match) return "unknown";
  const status = match[1]!.toLowerCase();
  if (["superseded", "deprecated", "archived", "rejected", "historical"].includes(status)) {
    return "historical";
  }
  if (["accepted", "active", "approved", "proposed", "draft"].includes(status)) return "active";
  return "unknown";
}
