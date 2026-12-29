import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const fixtureDirectory = resolve(import.meta.dirname, "../fixtures");
const evidence = JSON.parse(readFileSync(resolve(fixtureDirectory, "pr-evidence.json"), "utf8"));
const schema = JSON.parse(readFileSync(resolve(fixtureDirectory, "pr-evidence.schema.json"), "utf8"));
const manifest = JSON.parse(readFileSync(resolve(fixtureDirectory, "reference-manifest.json"), "utf8"));

describe("minimal real PR evidence", () => {
  it("validates only complete OIDs, counts and timestamps against the strict schema", () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    const validate = ajv.compile(schema);
    expect(validate(evidence), JSON.stringify(validate.errors)).toBe(true);

    const forbidden = new Set(["title", "body", "comment", "comments", "review_body", "patch", "diff", "source", "source_code"]);
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        expect(forbidden.has(key), `unexpected raw-text field ${key}`).toBe(false);
        if (key.endsWith("_oid") && child !== null) expect(child).toMatch(/^[0-9a-f]{40}$/);
        visit(child);
      }
    };
    visit(evidence);
    expect(JSON.stringify(evidence)).not.toContain("/Users/");
  });

  it("rejects raw PR text fields and truncated OIDs", () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    const validate = ajv.compile(schema);
    const pull = evidence.repositories[0].pull_requests[0];
    const withTitle = structuredClone(evidence);
    withTitle.repositories[0].pull_requests[0].title = "must not be stored";
    const shortOid = structuredClone(evidence);
    shortOid.repositories[0].pull_requests[0].head_oid = pull.head_oid.slice(0, 12);
    expect(validate(withTitle)).toBe(false);
    expect(validate(shortOid)).toBe(false);
  });

  it("keeps repository mappings and explicit unavailable evidence without pretending review state", () => {
    const repositories = new Map(manifest.repositories.map((repository: any) => [repository.id, repository]));
    const pullRequests = evidence.repositories.flatMap((repository: any) =>
      repository.pull_requests.map((pull: any) => ({ ...pull, id: repository.id })));
    const keys = pullRequests.map((pull: any) => `${pull.id}#${pull.number}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const repository of evidence.repositories) {
      expect(repositories.has(repository.id)).toBe(true);
    }
    expect(pullRequests.find((pull: any) => pull.id === "loopx" && pull.number === 12359)).toMatchObject({
      review_count: 1,
      review_last_state: "COMMENTED",
      review_last_at: "2026-12-26T05:43:30Z",
    });
    for (const number of [124, 136]) {
      expect(pullRequests.find((pull: any) => pull.number === number)).toMatchObject({
        head_oid: expect.stringMatching(/^[0-9a-f]{40}$/),
        base_oid: expect.stringMatching(/^[0-9a-f]{40}$/),
        local_availability: "missing",
      });
    }
  });

  it("keeps the real 50-PR queue evidence aggregate-only and bound to its exact input", () => {
    const queue = JSON.parse(readFileSync(resolve(fixtureDirectory, "real-queue-evidence.json"), "utf8"));
    expect(queue).toMatchObject({
      schema_version: "seg_real_queue_evidence_v1",
      repository: "loopx-project/loopx",
      pull_requests: 50,
      graph: { readiness: 50, edges: 31, relationships: 30 },
      benchmark: { within_3s: true, order_independent: true },
      full_open_pagination: { pull_requests: 336, pages: 4, errors: 0, missing: [] },
      etag: { conditional_304_observed: true },
    });
    expect(queue.input_sha256).toMatch(/^[0-9a-f]{64}$/);
    const forbidden = new Set(["title", "body", "comment", "patch", "source", "files", "file_paths", "raw_response"]);
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(visit);
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        expect(forbidden.has(key), `unexpected raw queue field ${key}`).toBe(false);
        visit(child);
      }
    };
    visit(queue);
    expect(JSON.stringify(queue)).not.toContain("/Users/");
  });
});
