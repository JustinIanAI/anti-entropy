import type { AstParseRequest, AstParsedFile } from "./oracle.js";

/** Optional, snapshot-scoped precise symbol analysis. No workspace or LSP process is implied. */
export interface LevelBOraclePort {
  parse(request: AstParseRequest): Promise<AstParsedFile>;
}

export interface LevelBTarget {
  symbol: string;
  path?: string;
  canonical_paths?: readonly string[];
}
