import {
  extractSourceFacts,
  findEntrypointCoverageGaps,
  findGatewayBypass,
  findLayerViolation,
  matchArchitectureGlob,
  normalizeTreePath,
  type DirectedGraph,
  type Finding,
  type GraphEdge,
} from "@seg/core";
import { listTreeEntries, readBlobBuffer, type GitTreeEntry } from "@seg/infra";
import { evaluateContractSymmetries } from "./architecture-contracts.js";
import { discoverEntrypoints, isArchitectureSourcePath } from "./architecture-entrypoints.js";
import {
  asList,
  asRecord,
  ioNode,
  isInfrastructure,
  isSurface,
  stringList,
  type Layer,
} from "./architecture-layers.js";
import type { AnalyzeArchitectureRequest, ArchitectureAnalysis, ArchitectureViolation } from "./architecture-types.js";
import { createDeterministicFinding } from "./diff-findings.js";

function readOptionalJson(
  cwd: string,
  entry: GitTreeEntry | undefined,
  issues: Set<string>,
): unknown {
  if (!entry || entry.type !== "blob" || entry.mode === "120000") return undefined;
  try {
    return JSON.parse(readBlobBuffer(cwd, entry.oid).toString("utf8")) as unknown;
  } catch {
    issues.add(`invalid_package_json:${entry.path}`);
    return undefined;
  }
}

export function analyzeArchitecture(request: AnalyzeArchitectureRequest): ArchitectureAnalysis {
  const { cwd, targetOid, config } = request;
  const entries = listTreeEntries(cwd, targetOid);
  const issues = new Set<string>();
  const sources = new Map<string, string>();

  for (const [path, entry] of [...entries].sort(([left], [right]) => left.localeCompare(right))) {
    if (!isArchitectureSourcePath(path) || entry.type !== "blob" || entry.mode === "120000") continue;
    const buffer = readBlobBuffer(cwd, entry.oid);
    if (buffer.includes(0)) {
      issues.add(`source_binary_not_measured:${path}`);
      continue;
    }
    sources.set(path, buffer.toString("utf8"));
  }

  const treePaths = [...entries.keys()];
  const facts = new Map([...sources].map(([path, source]) => [
    path,
    extractSourceFacts(path, source, { treePaths, pathAliases: request.pathAliases }),
  ]));

  let scanned = [...sources.keys()].sort();
  if (request.scannedPaths) {
    const selected = new Set<string>();
    for (const raw of request.scannedPaths) {
      const path = normalizeTreePath(raw);
      if (sources.has(path)) {
        selected.add(path);
        continue;
      }
      const glob = /[*{}?]/.test(path);
      const matches = glob
        ? [...sources.keys()].filter((candidate) => matchArchitectureGlob(candidate, path))
        : [];
      if (matches.length > 0) matches.forEach((candidate) => selected.add(candidate));
      else issues.add(`scanned_path_not_measured:${path}`);
    }
    scanned = [...selected].sort();
  }
  const scannedSet = new Set(scanned);

  if (config.architecture.layers.length === 0) issues.add("architecture_layers_not_declared");

  const layers: Layer[] = config.architecture.layers.map((layer) => ({
    id: layer.id,
    paths: layer.paths,
    mayDependOn: stringList(layer.may_depend_on),
    forbidIo: layer.forbid_io_imports === true,
  }));
  const layerFor = (path: string) => layers.find((layer) =>
    layer.paths.some((glob) => matchArchitectureGlob(path, glob)));
  const nodeLayers: Record<string, string> = {};
  const allowedDependencies: Record<string, string[]> = {};
  for (const layer of layers) allowedDependencies[layer.id] = layer.mayDependOn;
  for (const path of sources.keys()) {
    const layer = layerFor(path);
    if (layer) nodeLayers[path] = layer.id;
  }

  const violations: ArchitectureViolation[] = [];
  const findings: Finding[] = [];
  const record = (
    violation: ArchitectureViolation,
    ruleId: string,
    title: string,
    evidencePath: string,
    role: "counter" | "missing" = "counter",
  ) => {
    violations.push(violation);
    findings.push(createDeterministicFinding(ruleId, title, {
      path: evidencePath,
      revision: targetOid,
      entry: entries.get(evidencePath),
      role,
      ...(violation.line ? { line: violation.line } : {}),
    }));
  };

  const edgeMap = new Map<string, GraphEdge>();
  const addEdge = (from: string, to: string) => {
    const key = `${from}\0${to}`;
    if (!edgeMap.has(key)) edgeMap.set(key, { from, to, id: `${from}->${to}` });
  };
  const seenIo = new Set<string>();

  for (const path of scanned) {
    const sourceFacts = facts.get(path)!;
    const layer = layerFor(path);
    for (const dependency of sourceFacts.dependencies) {
      if (dependency.resolvedPath && sources.has(dependency.resolvedPath)) {
        addEdge(path, dependency.resolvedPath);
        if (!scannedSet.has(dependency.resolvedPath)) {
          issues.add(`dependency_not_scanned:${dependency.resolvedPath}`);
        }
        continue;
      }
      const io = ioNode(dependency);
      if (!io) continue;
      addEdge(path, io);
      const key = `${path}\0${io}`;
      if (layer?.forbidIo && !seenIo.has(key)) {
        seenIo.add(key);
        const violation: ArchitectureViolation = {
          code: "io_import",
          path: [path, io],
          edges: [`${path}->${io}`],
          fromLayer: layer.id,
          toLayer: "io",
          line: dependency.line,
        };
        record(violation, "arch.pure-layer-io-import", `forbidden I/O import in pure layer ${layer.id}: ${path}`, path);
      }
    }
  }

  const graph: DirectedGraph = { nodes: scanned, edges: [...edgeMap.values()] };
  const layerViolation = findLayerViolation(graph, { nodeLayers, allowedDependencies });
  if (layerViolation) {
    record(layerViolation, "arch.forbidden-layer-import",
      `forbidden layer dependency: ${layerViolation.fromLayer} -> ${layerViolation.toLayer}`,
      layerViolation.path[0]!);
  }

  const adapterKeys = new Set<string>();
  const allowedAdapterImports = request.allowedAdapterImports ?? [];
  for (const path of scanned) {
    const fromLayer = layerFor(path);
    if (!fromLayer || !isSurface(fromLayer)) continue;
    for (const dependency of facts.get(path)!.dependencies) {
      const target = dependency.resolvedPath;
      if (!target || dependency.kind === "type" || !isInfrastructure(layerFor(target))) continue;
      const allowed = allowedAdapterImports.some((pattern) =>
        [dependency.specifier, path, target].some((value) => matchArchitectureGlob(value, pattern)));
      const key = `${path}\0${target}`;
      if (allowed || adapterKeys.has(key)) continue;
      adapterKeys.add(key);
      record({
        code: "adapter_bypass",
        path: [path, target],
        edges: [`${path}->${target}`],
        fromLayer: fromLayer.id,
        toLayer: layerFor(target)?.id,
      }, "arch.adapter-bypass-surface", `surface directly imports infrastructure: ${path} -> ${target}`, path);
    }
  }

  const formal = asRecord(config.architecture.formal_invariants);
  const allowedVariants: string[] = [];
  for (const capability of config.capabilities.capabilities) {
    const recordCapability = asRecord(capability);
    if (recordCapability.status !== "active") continue;
    for (const variant of asList(recordCapability.allowed_variants)) {
      const path = asRecord(variant).path;
      if (typeof path === "string") allowedVariants.push(normalizeTreePath(path));
    }
  }

  for (const value of asList(formal.non_bypass_gateways)) {
    const gateway = asRecord(value);
    if (typeof gateway.id !== "string" || typeof gateway.protected_sink_pattern !== "string") continue;
    const fromLayers = new Set(stringList(gateway.from_layers));
    const entriesForGateway = scanned.filter((path) => {
      const layer = layerFor(path);
      return layer && fromLayers.has(layer.id);
    });
    let pattern: RegExp;
    try {
      pattern = new RegExp(gateway.protected_sink_pattern);
    } catch {
      issues.add(`invalid_gateway_pattern:${gateway.id}`);
      continue;
    }

    for (const [path, sourceFacts] of facts) {
      const sink = sourceFacts.sinks.find((call) => pattern.test(call.text));
      if (!sink) continue;
      if (allowedVariants.some((variant) => matchArchitectureGlob(path, variant))) continue;
      const bypass = findGatewayBypass(graph, {
        entries: entriesForGateway,
        sinks: [path],
        authorizedNodes: stringList(gateway.must_pass_through).map(normalizeTreePath),
      });
      if (!bypass) continue;
      record({
        ...bypass,
        code: "gateway_bypass",
        invariant_id: gateway.id,
        line: sink.line,
      }, "arch.adapter-bypass-surface", `gateway bypass ${gateway.id}: ${path}`, path);
    }
  }

  const contracts = evaluateContractSymmetries(asList(formal.contract_symmetries), sources);
  for (const issue of contracts.notMeasured) issues.add(issue);
  for (const violation of contracts.violations) {
    const ruleId = "vocab.contract-symmetry-broken";
    const title = `${violation.invariant_id}: ${violation.code}`;
    record(violation, ruleId, title, violation.evidence_path ?? violation.path?.[0] ?? "");
  }

  const packageEntry = entries.get("package.json");
  const packageJson = readOptionalJson(cwd, packageEntry, issues);
  const pyprojectEntry = entries.get("pyproject.toml");
  const pyproject = pyprojectEntry && pyprojectEntry.type === "blob" && pyprojectEntry.mode !== "120000"
    ? readBlobBuffer(cwd, pyprojectEntry.oid).toString("utf8")
    : undefined;
  const discovery = discoverEntrypoints(
    entries,
    sources,
    stringList(config.architecture.project.coverage_entrypoints),
    packageJson,
    pyproject,
  );
  for (const glob of discovery.emptyGlobs) issues.add(`coverage_glob_no_matches:${glob}`);
  if (discovery.entrypoints.length === 0) issues.add("entrypoint_denominator_empty");

  const coverageGap = findEntrypointCoverageGaps(discovery.entrypoints, scanned);
  if (coverageGap) {
    violations.push(coverageGap);
    for (const path of coverageGap.missing) {
      issues.add(`entrypoint_not_scanned:${path}`);
      record({ code: "entrypoint_coverage", missing: [path] },
        "gov.coverage-denominator-gap", `entrypoint not scanned: ${path}`, path, "missing");
    }
  }

  for (const path of scanned) {
    for (const issue of facts.get(path)!.issues) issues.add(issue);
  }
  const notMeasured = [...issues].sort();
  const graphNodes = [...new Set([
    ...scanned,
    ...[...edgeMap.values()].flatMap((edge) => [edge.from, edge.to]),
  ])].sort();
  const covered = discovery.entrypoints.length - (coverageGap?.missing.length ?? 0);

  return {
    files: [...sources.keys()].sort(),
    scanned_files: scanned,
    graph: { nodes: graphNodes, edges: [...edgeMap.values()] },
    violations,
    findings,
    not_measured: notMeasured,
    entrypoint_coverage: {
      entrypoints: discovery.entrypoints,
      scanned,
      missing: coverageGap?.missing ?? [],
      ratio: discovery.entrypoints.length === 0 ? 0 : covered / discovery.entrypoints.length,
    },
  };
}
