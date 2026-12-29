export type AstLanguage = "typescript" | "javascript" | "python";

export interface AstNode {
  type: string;
  startIndex: number;
  endIndex: number;
  startLine: number;
  endLine: number;
  field?: string;
  children: AstNode[];
}

export interface AstFunction {
  name?: string;
  node: AstNode;
  decorators: AstNode[];
}

export interface AstParsedFile {
  path: string;
  language: AstLanguage;
  root: AstNode;
  functions: AstFunction[];
}

export interface AstParseRequest {
  path: string;
  source: string;
  oid?: string;
}

export interface AstOraclePort {
  parse(request: AstParseRequest): Promise<AstParsedFile>;
}
