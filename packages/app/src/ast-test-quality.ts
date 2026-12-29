import type { AstNode, AstParsedFile } from "@seg/core";

export interface TestQualityIssue {
  kind: "empty_test" | "all_skipped" | "stateless_mock";
  line: number;
  title: string;
}

export interface AssertionFact {
  line: number;
  text: string;
}

function textOf(source: string, node: AstNode): string {
  return source.slice(node.startIndex, node.endIndex);
}

export function walkAst(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  for (const child of node.children) walkAst(child, visit);
}

function callCallee(node: AstNode, source: string): string {
  const fn = node.children.find((child) => child.field === "function");
  return textOf(source, fn ?? node).replace(/\s+/g, "");
}

function isAssertion(node: AstNode, source: string): boolean {
  if (node.type === "assert_statement") return true;
  if (node.type !== "call_expression" && node.type !== "call") return false;
  const callee = callCallee(node, source);
  if (/^assert(?:\.|$)/.test(callee)) return true;
  if (/(?:^|\.)assert[A-Z]\w*$/.test(callee)) return true;
  if (/\bexpect\(/.test(callee) && /\.(?:to[A-Z]\w*|rejects|resolves)$/.test(callee)) return true;
  return /^pytest\.(?:raises|warns|fail)$/.test(callee);
}

function isTrivialAssertion(text: string): boolean {
  const compact = text.replace(/\s+/g, "");
  if (compact === "assertTrue" || compact === "assert(true)" || compact === "assert.ok(true)"
    || compact === "self.assertTrue(True)") return true;
  const expectation = /^expect\((true|false)\)\.toBe\((true|false)\)$/.exec(compact);
  if (expectation && expectation[1] === expectation[2]) return true;
  return /^expect\(null\)\.toBeNull\(\)$/.test(compact)
    || /^expect\(undefined\)\.toBeUndefined\(\)$/.test(compact);
}

function meaningfulAssertions(node: AstNode, source: string): AssertionFact[] {
  return assertions(node, source).filter((assertion) => !isTrivialAssertion(assertion.text));
}

function assertions(node: AstNode, source: string): AssertionFact[] {
  const result: AssertionFact[] = [];
  walkAst(node, (child) => {
    if (isAssertion(child, source)) {
      result.push({ line: child.startLine, text: textOf(source, child) });
    }
  });
  return result;
}

export function securityAssertions(file: AstParsedFile, source: string): AssertionFact[] {
  const pattern = /(?:permission|authoriz|authoris|access|denied|forbid|cannot|allowed|security|sanitiz|escape|credential|secret|role|scope|can[A-Z_]|can_[a-z]|\bcan\b)/i;
  return assertions(file.root, source).filter((assertion) => pattern.test(assertion.text));
}

function precedingSkipReason(source: string, startIndex: number): boolean {
  const before = source.slice(Math.max(0, startIndex - 500), startIndex);
  return /(?:\/\/|#)\s*(?:reason\s*:|because\b|tracked\b|until\b|https?:\/\/|issue[-\s#]*\d+)/i.test(before);
}

function tsSkipReason(node: AstNode, source: string): boolean {
  const text = textOf(source, node);
  return /reason\s*:\s*["'`][^"'`]+/.test(text) || precedingSkipReason(source, node.startIndex);
}

function pythonSkipReason(decorators: readonly AstNode[], source: string, node: AstNode): boolean {
  const text = decorators.map((decorator) => textOf(source, decorator)).join("\n");
  return /reason\s*=\s*["'][^"']+/.test(text)
    || /\.skip\(\s*["'][^"']{4,}["']/.test(text)
    || /https?:\/\/|ISSUE-\d+|#\d+/i.test(text)
    || precedingSkipReason(source, node.startIndex);
}

function isInteractionOnly(assertion: AssertionFact): boolean {
  if (/\bnot\b/.test(assertion.text)) return false;
  if (/toHaveBeenCalledWith/.test(assertion.text)) return false;
  if (/toHaveBeenCalled(?:Times)?\s*\(/.test(assertion.text)) return true;
  if (/assert_called(?:_once)?_with/.test(assertion.text)) return false;
  return /\.assert_called(?:_once)?\s*\(/.test(assertion.text);
}

function inspectTs(file: AstParsedFile, source: string): TestQualityIssue[] {
  const calls: AstNode[] = [];
  walkAst(file.root, (node) => {
    if (node.type === "call_expression") calls.push(node);
  });
  const suites = calls.filter((node) => /^(?:describe|context)\.(?:skip|todo)$|^x(?:describe|context)$/
    .test(callCallee(node, source)));
  const tests = calls.filter((node) => /^(?:it|test)(?:\.(?:skip|only|todo))?$|^x(?:it|test)$/
    .test(callCallee(node, source)));
  const issues: TestQualityIssue[] = [];
  const skippedStates = tests.map((node) => {
    const callee = callCallee(node, source);
    const suite = suites.find((candidate) => candidate.startIndex < node.startIndex
      && candidate.endIndex >= node.endIndex);
    const skipped = /\.(?:skip|todo)$/.test(callee) || /^x/.test(callee) || Boolean(suite);
    const reasoned = suite ? tsSkipReason(suite, source) || tsSkipReason(node, source) : tsSkipReason(node, source);
    return { node, skipped, reasoned, suite };
  });

  if (tests.length > 0 && skippedStates.every((state) => state.skipped)) {
    const missing = skippedStates.find((state) => !state.reasoned);
    if (missing) {
      const line = missing.suite?.startLine ?? missing.node.startLine;
      issues.push({ kind: "all_skipped", line, title: "all tests are skipped without a reason" });
    }
  }

  for (const state of skippedStates) {
    if (state.skipped) continue;
    const found = meaningfulAssertions(state.node, source);
    if (found.length === 0) {
      issues.push({ kind: "empty_test", line: state.node.startLine, title: "test has no executable assertion" });
    } else if (/\b(?:vi|jest)\.fn\s*\(|\bsinon\.stub\s*\(/.test(textOf(source, state.node))
      && found.every(isInteractionOnly)) {
      issues.push({
        kind: "stateless_mock",
        line: state.node.startLine,
        title: "mock interaction is the only assertion; no behavior or state is verified",
      });
    }
  }
  return issues;
}

function inspectPython(file: AstParsedFile, source: string): TestQualityIssue[] {
  const issues: TestQualityIssue[] = [];
  const tests = file.functions.filter((fn) => /^test_/.test(fn.name ?? ""));
  const skippedStates = tests.map((fn) => {
    const decoratorText = fn.decorators.map((decorator) => textOf(source, decorator)).join("\n");
    return {
      fn,
      skipped: /\.skip(?:if)?\b/.test(decoratorText),
      reasoned: pythonSkipReason(fn.decorators, source, fn.node),
    };
  });
  const allSkipped = tests.length > 0 && skippedStates.every((state) => state.skipped);
  for (const state of skippedStates) {
    const { fn, skipped, reasoned } = state;
    const found = meaningfulAssertions(fn.node, source);
    if (skipped) {
      if (allSkipped && !reasoned) {
        issues.push({ kind: "all_skipped", line: fn.node.startLine, title: "all tests are skipped without a reason" });
      }
      continue;
    }
    if (found.length === 0) {
      issues.push({ kind: "empty_test", line: fn.node.startLine, title: "test has no executable assertion" });
    } else if (/(?:MagicMock|AsyncMock|Mock)\s*\(/.test(textOf(source, fn.node))
      && found.every(isInteractionOnly)) {
      issues.push({
        kind: "stateless_mock",
        line: fn.node.startLine,
        title: "mock interaction is the only assertion; no behavior or state is verified",
      });
    }
  }
  return issues;
}

export function inspectTestFile(file: AstParsedFile, source: string): TestQualityIssue[] {
  return file.language === "python" ? inspectPython(file, source) : inspectTs(file, source);
}

export function isTestPath(path: string): boolean {
  return /(?:^|\/)(?:__tests__|tests?|spec)\//.test(path)
    || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)
    || /(?:^|\/)test_[^/]*\.py$/.test(path)
    || /(?:^|\/)[^/]*_test\.py$/.test(path);
}
