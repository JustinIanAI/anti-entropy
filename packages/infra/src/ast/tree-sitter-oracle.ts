import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import Parser from "web-tree-sitter";
import type {
  AstFunction,
  AstLanguage,
  AstNode,
  AstOraclePort,
  AstParsedFile,
} from "@seg/core";

const require = createRequire(import.meta.url);
const grammarFiles: Record<AstLanguage, string> = {
  typescript: "tree-sitter-typescript.wasm",
  javascript: "tree-sitter-javascript.wasm",
  python: "tree-sitter-python.wasm",
};
const functionTypes = new Set([
  "function_declaration",
  "generator_function_declaration",
  "function_expression",
  "arrow_function",
  "method_definition",
  "function_definition",
]);

let initialization: Promise<void> | undefined;

export class AstOracleError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AstOracleError";
  }
}

function languageForPath(path: string): AstLanguage {
  if (/\.tsx$/i.test(path)) throw new AstOracleError("unsupported_language", "TSX is conservatively unsupported");
  if (/\.py$/i.test(path)) return "python";
  if (/\.[cm]?jsx?$/i.test(path)) return "javascript";
  if (/\.[cm]?ts$/i.test(path)) return "typescript";
  throw new AstOracleError("unsupported_language", `unsupported AST language: ${path}`);
}

async function initializeParser(): Promise<void> {
  initialization ??= Parser.init({
    locateFile: () => require.resolve("web-tree-sitter/tree-sitter.wasm"),
  }).catch((error: unknown) => {
    initialization = undefined;
    throw new AstOracleError("wasm_init", error instanceof Error ? error.message : String(error));
  });
  await initialization;
}

function convert(node: Parser.SyntaxNode): AstNode {
  const result: AstNode = {
    type: node.type,
    startIndex: node.startIndex,
    endIndex: node.endIndex,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    children: [],
  };
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index);
    if (!child || child.isExtra) continue;
    const field = node.fieldNameForChild(index);
    result.children.push({ ...convert(child), ...(field ? { field } : {}) });
  }
  return result;
}

function childField(node: AstNode, field: string): AstNode | undefined {
  return node.children.find((child) => child.field === field);
}

function nodeText(source: string, node: AstNode): string {
  return source.slice(node.startIndex, node.endIndex);
}

function functionName(node: AstNode, parent: AstNode | undefined, source: string): string | undefined {
  const named = childField(node, "name") ?? (parent?.type === "variable_declarator"
    ? childField(parent, "name")
    : undefined);
  if (named) return nodeText(source, named);
  if (node.type === "arrow_function" && parent?.type === "assignment_expression") {
    const left = childField(parent, "left");
    if (left) return nodeText(source, left);
  }
  return undefined;
}

function collectFunctions(root: AstNode, source: string): AstFunction[] {
  const functions: AstFunction[] = [];
  const visit = (node: AstNode, parent?: AstNode, insideFunction = false) => {
    const isFunction = functionTypes.has(node.type);
    if (isFunction && !insideFunction) {
      const decorators = parent?.type === "decorated_definition"
        ? parent.children.filter((child) => child.type === "decorator")
        : [];
      functions.push({
        node,
        decorators,
        ...(functionName(node, parent, source) ? { name: functionName(node, parent, source) } : {}),
      });
    }
    for (const child of node.children) visit(child, node, insideFunction || isFunction);
  };
  visit(root);
  return functions;
}

export function createTreeSitterAstOracle(): AstOraclePort {
  const languages = new Map<AstLanguage, Promise<Parser.Language>>();
  const parsers = new Map<AstLanguage, Parser>();
  const queues = new Map<AstLanguage, Promise<void>>();
  const parsedByOid = new Map<string, Promise<AstParsedFile>>();

  return {
    async parse(request): Promise<AstParsedFile> {
      const { path, source, oid } = request;
      const language = languageForPath(path);
      const cacheKey = oid ? `${language}:${oid}` : undefined;
      if (cacheKey) {
        const cached = parsedByOid.get(cacheKey);
        if (cached) return withPath(await cached, path);
      }
      const pending = parseWithReusedParser(path, source, language);
      if (cacheKey) {
        parsedByOid.set(cacheKey, pending);
        if (parsedByOid.size > 256) {
          const oldest = parsedByOid.keys().next().value;
          if (oldest && oldest !== cacheKey) parsedByOid.delete(oldest);
        }
        pending.catch(() => {
          if (parsedByOid.get(cacheKey) === pending) parsedByOid.delete(cacheKey);
        });
      }
      return withPath(await pending, path);
    },
  };

  async function parseWithReusedParser(path: string, source: string, language: AstLanguage): Promise<AstParsedFile> {
    await initializeParser();
    let loaded = languages.get(language);
    if (!loaded) {
      const grammarPath = require.resolve(`tree-sitter-wasms/out/${grammarFiles[language]}`);
      loaded = readFile(grammarPath)
        .then((bytes) => Parser.Language.load(bytes))
        .catch((error: unknown) => {
          languages.delete(language);
          throw new AstOracleError("wasm_init", error instanceof Error ? error.message : String(error));
        });
      languages.set(language, loaded);
    }
    await loaded;
    const previous = queues.get(language) ?? Promise.resolve();
    let release: () => void = () => {};
    const current = new Promise<void>((resolve) => { release = resolve; });
    queues.set(language, previous.then(() => current));
    await previous.catch(() => {});
    let parser = parsers.get(language);
    if (!parser) {
      parser = new Parser();
      parser.setLanguage(await loaded);
      parsers.set(language, parser);
    }
    let tree: Parser.Tree | undefined;
    try {
      try {
        tree = parser.parse(source);
      } catch (error) {
        throw new AstOracleError("parse_failed", error instanceof Error ? error.message : String(error));
      }
      if (tree.rootNode.hasError) {
        throw new AstOracleError("syntax_error", `tree-sitter reported a syntax error in ${path}`);
      }
      const root = convert(tree.rootNode);
      return { path, language, root, functions: collectFunctions(root, source) };
    } finally {
      tree?.delete();
      release();
    }
  }
}

function withPath(parsed: AstParsedFile, path: string): AstParsedFile {
  return parsed.path === path ? parsed : { ...parsed, path };
}
