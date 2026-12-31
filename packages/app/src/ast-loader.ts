import type { AstOraclePort } from "@seg/core";
import { readBlobBuffer, type GitTreeEntry } from "@seg/infra";
import type { AstSourceFile } from "./ast-types.js";

export interface AstLoadResult {
  file?: AstSourceFile;
  errorCode?: string;
  errorMessage?: string;
}

export function astErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "parse_failed";
}

const MAX_AST_BLOB_BYTES = 512 * 1024;

export async function loadAstGitFile(input: {
  cwd: string;
  revision: string;
  path: string;
  entry: GitTreeEntry;
  blobBuffer?: Buffer;
  oracle: AstOraclePort;
  notMeasured: string[];
  base?: boolean;
  onParseError: (code: string, error: unknown, path: string, base: boolean) => void;
}): Promise<AstLoadResult> {
  const prefix = input.base ? "ast_base_not_measured" : "ast_not_measured";
  let source: string;
  try {
    const raw = input.blobBuffer ?? readBlobBuffer(input.cwd, input.entry.oid);
    if (raw.byteLength > MAX_AST_BLOB_BYTES) {
      input.notMeasured.push(`${prefix}:${input.path}:file_too_large`);
      return { errorCode: "file_too_large" };
    }
    source = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch (error) {
    const code = "decode_error";
    const errorMessage = error instanceof Error ? error.message : String(error);
    input.notMeasured.push(`${prefix}:${input.path}:${code}`);
    input.onParseError(code, error, input.path, input.base === true);
    return { errorCode: code, errorMessage };
  }

  try {
    const parsed = await input.oracle.parse({ path: input.path, source });
    return {
      file: { path: input.path, source, entry: input.entry, parsed },
    };
  } catch (error) {
    const code = astErrorCode(error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    input.notMeasured.push(`${prefix}:${input.path}:${code}`);
    input.onParseError(code, error, input.path, input.base === true);
    return { errorCode: code, errorMessage };
  }
}
