import { describe, expect, it } from "vitest";
import { countSourceMetrics, parseShortcutMarkers } from "@seg/app";

describe("source metrics", () => {
  it("counts effective code lines and functions while excluding comments and blanks", () => {
    const source = `// comment

/* block comment
   continued */
export function one() {
  const value = 1;
  if (value) {
    return value;
  }
  return 0;
}
export const two = () => 2;
`;

    expect(countSourceMetrics(source, "src/sample.ts")).toMatchObject({
      codeLines: 8,
      functions: 2,
      functionLines: [5, 12],
    });
  });

  it("supports Python comments and function definitions", () => {
    const source = `# comment

def one():
    return 1

def two():
    return 2
`;
    expect(countSourceMetrics(source, "src/sample.py")).toMatchObject({ codeLines: 4, functions: 2 });
  });
});

describe("seg-shortcut metadata", () => {
  it("parses a valid temporary reason and reports expired-date and missing-reason errors", () => {
    const source = [
      "// seg-shortcut: expires=2099-01-01 reason=\"temporary split\"",
      "// seg-shortcut: expires=not-a-date",
      "const value = 1;",
    ].join("\n");

    const markers = parseShortcutMarkers(source);
    expect(markers).toHaveLength(2);
    expect(markers[0]).toMatchObject({
      line: 1,
      expires: "2099-01-01",
      reason: "temporary split",
      valid: true,
    });
    expect(markers[1]?.valid).toBe(false);
    expect(markers[1]?.errors).toEqual(expect.arrayContaining(["invalid_expires", "missing_reason"]));
    expect(parseShortcutMarkers("const value = 1;\n")).toEqual([]);
  });
});
