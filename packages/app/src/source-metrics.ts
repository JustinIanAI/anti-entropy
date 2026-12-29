export interface SourceMetrics {
  codeLines: number;
  functions: number;
  codeLineNumbers: number[];
  functionLines: number[];
}

export interface ShortcutMarker {
  line: number;
  expires?: string;
  reason?: string;
  errors: string[];
  valid: boolean;
}

export function countSourceMetrics(text: string, path: string): SourceMetrics {
  const python = path.endsWith(".py");
  const codeLineNumbers: number[] = [];
  const functionLines: number[] = [];
  let blockComment: string | undefined;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const value = raw.trim();
    if (blockComment) {
      if (value.includes(blockComment)) blockComment = undefined;
      return;
    }
    if (!value || value.startsWith("//") || value.startsWith("#") || value.startsWith("/*") || value.startsWith("*")) {
      if (value.startsWith("/*") && !value.includes("*/", 2)) blockComment = "*/";
      if (python && value.startsWith('"""') && !value.includes('"""', 3)) blockComment = '"""';
      return;
    }
    if (python && (value.startsWith('"""') || value.startsWith("'''"))) {
      const marker = value.slice(0, 3);
      if (!value.includes(marker, 3)) blockComment = marker;
      return;
    }
    codeLineNumbers.push(line);
    if (isFunctionDeclaration(value, python)) functionLines.push(line);
  });
  return {
    codeLines: codeLineNumbers.length,
    functions: functionLines.length,
    codeLineNumbers,
    functionLines,
  };
}

export function parseShortcutMarkers(text: string): ShortcutMarker[] {
  const markers: ShortcutMarker[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const markerIndex = raw.indexOf("seg-shortcut");
    if (markerIndex < 0) return;
    const rest = raw.slice(markerIndex + "seg-shortcut".length).replace(/^\s*:\s*/, "").trim();
    let expires: string | undefined;
    let reason: string | undefined;
    let malformedJson = false;
    if (rest.startsWith("{")) {
      try {
        const value = JSON.parse(rest) as Record<string, unknown>;
        if (typeof value.expires === "string") expires = value.expires;
        if (typeof value.reason === "string") reason = value.reason;
      } catch {
        malformedJson = true;
      }
    } else {
      expires = /(?:^|\s)(?:expires|expires_at)\s*[=:]\s*["']?([^\s"']+)/.exec(rest)?.[1];
      reason = /(?:^|\s)reason\s*[=:]\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/.exec(rest)?.slice(1)
        .find((value) => value !== undefined);
    }
    const errors: string[] = [];
    if (malformedJson) errors.push("malformed_json");
    if (!expires) errors.push("missing_expires");
    else if (!validCalendarDate(expires)) errors.push("invalid_expires");
    if (!reason?.trim()) errors.push("missing_reason");
    markers.push({
      line: index + 1,
      ...(expires ? { expires } : {}),
      ...(reason ? { reason } : {}),
      errors,
      valid: errors.length === 0,
    });
  });
  return markers;
}

export function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isExpiredDate(expires: string, asOf: string): boolean {
  return expires < asOf;
}

function isFunctionDeclaration(line: string, python: boolean): boolean {
  if (python) return /^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/.test(line);
  if (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(line)) return true;
  if (/^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(line)) {
    return true;
  }
  const match = /^(?:(?:public|private|protected|static|async|get|set|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?::[^{]+)?\{/.exec(line);
  return match !== null && !["if", "for", "while", "switch", "catch", "with"].includes(match[1]!);
}
