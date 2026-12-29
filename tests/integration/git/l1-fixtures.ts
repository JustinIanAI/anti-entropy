import { stringify } from "yaml";
import { readTrustedConfig, type TrustedConfig } from "@seg/app";
import { GitSandbox } from "./helpers.js";

export interface SegConfigFixture {
  budgets?: Record<string, unknown>;
  capabilities?: unknown[];
  layers?: Array<Record<string, unknown>>;
}

export function writeSegConfig(sandbox: GitSandbox, fixture: SegConfigFixture = {}): void {
  sandbox.write(".seg/architecture.yaml", stringify({
    schema_version: "seg_architecture_v1",
    project: { id: "acme/widgets" },
    layers: fixture.layers ?? [{ id: "domain", paths: ["src/domain/**"] }],
  }));
  sandbox.write(".seg/capabilities.yaml", stringify({
    schema_version: "seg_capabilities_v1",
    capabilities: fixture.capabilities ?? [],
  }));
  sandbox.write(".seg/budgets.yaml", stringify({
    schema_version: "seg_budgets_v1",
    ...(fixture.budgets ?? {}),
  }));
}

export function configAt(sandbox: GitSandbox, oid: string): TrustedConfig {
  return readTrustedConfig(sandbox.cwd, oid);
}
