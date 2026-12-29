import { isValidOid, readBlobBuffer, runGitBuffer, type GitTreeEntry } from "@seg/infra";

export interface CitationBlob {
  status: "blob";
  entry: Pick<GitTreeEntry, "oid" | "type">;
  source: string;
}

export type CitationReadResult =
  | CitationBlob
  | { status: "missing" | "non_blob" | "unavailable" };

export interface CitationGitReader {
  read(revision: string, path: string): Promise<CitationReadResult>;
}

export function createGitCitationReader(cwd: string): CitationGitReader {
  return {
    async read(revision, path) {
      if (!isValidOid(revision)) return { status: "unavailable" };
      try {
        const output = runGitBuffer(cwd, ["ls-tree", "-z", revision, "--", `:(literal)${path}`]).toString("utf8");
        const record = output.split("\0").find(Boolean);
        if (!record) return { status: "missing" };
        const match = /^\d{6} (blob|tree|commit) ([0-9a-f]{40,64})\t([\s\S]+)$/.exec(record);
        if (!match || match[3] !== path) return { status: "unavailable" };
        const type = match[1] as GitTreeEntry["type"];
        if (type !== "blob") return { status: "non_blob" };
        const oid = match[2]!;
        const source = new TextDecoder("utf-8", { fatal: true }).decode(readBlobBuffer(cwd, oid));
        return { status: "blob", entry: { oid, type }, source };
      } catch {
        return { status: "unavailable" };
      }
    },
  };
}
