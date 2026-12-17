import path from "node:path";
import { isNodeEntry } from "../dependency-description.js";
export { MAX_TOTAL_ANALYZED_BYTES, workingTreeRevision } from "../scanner.js";
import {
  isReadableSourcePath,
  parseFactsFingerprint,
  MAX_SOURCE_BYTES,
  readSource as readSnapshotSource,
  scan,
} from "../scanner.js";
import { splitSourceLines } from "../source-lines.js";
import { sourcePurpose } from "../source-purpose.js";

const COMPONENT_ROOTS = new Set([
  "src",
  "app",
  "lib",
  "server",
  "client",
  "test",
  "tests",
]);

function stableId(kind, value) {
  return `${kind}:${encodeURIComponent(value)}`;
}

function sourceMayBeRead(file, root) {
  return file.size <= MAX_SOURCE_BYTES && isReadableSourcePath(file.path, root);
}

function componentPath(filePath) {
  const parts = filePath.split("/");
  if (parts.length === 1) return ".";
  if ((parts[0] === "packages" || parts[0] === "apps") && parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (COMPONENT_ROOTS.has(parts[0]) && parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

function componentName(component) {
  if (component === ".") return "Repository root";
  return path.posix.basename(component)
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function parameterFromSource(parameter) {
  const trimmed = parameter.trim();
  const separator = trimmed.indexOf(":");
  if (separator === -1) {
    return { name: trimmed.replace(/[?=].*$/, ""), type: null };
  }
  return {
    name: trimmed.slice(0, separator).replace(/[?=].*$/, "").trim(),
    type: trimmed.slice(separator + 1).replace(/\s*=.*$/, "").trim() || null,
  };
}

function normalizeSymbols(symbols) {
  const symbolIds = new Map(symbols.map((symbol) => [
    symbol.id,
    stableId("symbol", symbol.id),
  ]));
  const symbolsById = new Map(symbols.map((symbol) => [symbol.id, symbol]));
  const qualifiedNames = new Map();
  function qualifiedName(symbol) {
    if (qualifiedNames.has(symbol.id)) return qualifiedNames.get(symbol.id);
    const parent = symbolsById.get(symbol.parentId);
    const result = parent ? `${qualifiedName(parent)}.${symbol.name}` : symbol.name;
    qualifiedNames.set(symbol.id, result);
    return result;
  }

  return symbols.map((symbol) => ({
    ...symbol,
    id: symbolIds.get(symbol.id),
    legacyId: symbol.id,
    ...(symbol.aliases?.length ? {
      aliases: symbol.aliases.map((id) => stableId("symbol", id)),
    } : {}),
    ...(symbol.overloads?.length ? {
      overloads: symbol.overloads.map((overload) => ({
        ...overload,
        legacyId: stableId("symbol", overload.legacyId),
      })),
    } : {}),
    ...(symbol.parentId ? { parentId: symbolIds.get(symbol.parentId) ?? null } : {}),
    qualifiedName: qualifiedName(symbol),
    startLine: symbol.line,
    parameters: symbol.parameters ?? symbol.inputs.map(parameterFromSource),
    returnType: symbol.output === "inferred" ? null : symbol.output,
    documentation: symbol.doc || null,
  }));
}

function normalizedEdge(edge, id) {
  const kind = edge.kind === "reexport"
    ? "re-export"
    : edge.kind === "dynamic"
      ? "dynamic-import"
      : edge.kind;
  return {
    ...edge,
    id,
    legacyId: edge.id,
    sourceId: stableId("file", edge.from),
    targetId: edge.to ? stableId("file", edge.to) : null,
    kind,
    legacyKind: edge.kind,
    bindings: edge.bindings.map((binding) => (
      typeof binding === "string"
        ? { name: binding, typeOnly: edge.typeOnly }
        : binding
    )),
    resolution: edge.status === "resolved" ? "internal" : edge.status,
  };
}

/**
 * Produce the stable structural schema used by the server, rule engine, and
 * model provider. The underlying parser remains available through scan() in
 * src/scanner.js for compatibility with the original scanner tests.
 */
export async function scanRepository(repositoryRoot, options = {}) {
  const legacySnapshot = await scan(repositoryRoot, options);
  const edgeOccurrences = new Map();
  const edges = legacySnapshot.edges.map((edge) => {
    const identity = [edge.from, edge.kind, edge.specifier, edge.typeOnly ? "type" : "value"].join("|");
    const occurrence = edgeOccurrences.get(identity) ?? 0;
    edgeOccurrences.set(identity, occurrence + 1);
    const id = [
      "edge",
      encodeURIComponent(edge.from),
      edge.kind,
      encodeURIComponent(edge.specifier),
      edge.typeOnly ? "type" : "value",
      occurrence,
    ].join(":");
    return normalizedEdge(edge, id);
  });
  // A name like verification/privacy.mjs is ambiguous on its own. Extend the
  // driver hint by one hop only, and withdraw it for any application importer.
  const helpers = new Set(), shared = new Set();
  for (const {from,to} of edges) {
    if (!to || !/(^|\/)verification\/[^/]+$/i.test(to) || sourcePurpose(to) !== "application") continue;
    const purpose = sourcePurpose(from);
    if (purpose === "application") shared.add(to);
    if (purpose === "tests" && from.startsWith(to.slice(0,to.lastIndexOf("/") + 1))) helpers.add(to);
  }
  for (const path of shared) helpers.delete(path);
  const edgesByFile = new Map();
  let importReferenceCount = 0;
  for (const edge of edges) {
    if (helpers.has(edge.from)) edge.purpose = "tests";
    if (!isNodeEntry(edge.kind)) importReferenceCount++;
    const ids = edgesByFile.get(edge.from) ?? [];
    ids.push(edge.id);
    edgesByFile.set(edge.from, ids);
  }
  const files = legacySnapshot.files.map((file) => {
    const component = componentPath(file.path);
    return {
      ...file,
      id: stableId("file", file.path),
      legacyId: file.id,
      ...(helpers.has(file.path) && {purpose:"tests"}),
      componentId: stableId("component", component),
      packageId: stableId("package", file.package),
      readable: sourceMayBeRead(file, legacySnapshot.root),
      symbols: normalizeSymbols(file.symbols),
      legacyExports: file.exports,
      exports: file.exportRecords,
      edgeIds: edgesByFile.get(file.path) ?? [],
    };
  });

  const componentMembers = new Map();
  for (const file of files) {
    const key = componentPath(file.path);
    const members = componentMembers.get(key) ?? [];
    members.push(file.id);
    componentMembers.set(key, members);
  }
  const components = [...componentMembers]
    .map(([component, fileIds]) => ({
      id: stableId("component", component),
      name: componentName(component),
      path: component,
      fileIds: fileIds.sort(),
    }))
    .sort((left, right) => left.path.localeCompare(right.path));

  const packageMembers = new Map();
  for (const file of files) {
    const members = packageMembers.get(file.package) ?? [];
    members.push(file.id);
    packageMembers.set(file.package, members);
  }
  const legacyPackagesByPath = new Map(
    (legacySnapshot.packages ?? []).map((item) => [item.path, item]),
  );
  const packages = [...packageMembers]
    .map(([packagePath, fileIds]) => {
      const legacyPackage = legacyPackagesByPath.get(packagePath);
      return {
        id: stableId("package", packagePath),
        name: legacyPackage?.name
          ?? (packagePath === "." ? legacySnapshot.name : path.posix.basename(packagePath)),
        path: packagePath,
        ...(legacyPackage?.moduleType ? { moduleType: legacyPackage.moduleType } : {}),
        manifestPath: legacyPackage?.manifestPath ?? null,
        workspaceDeclared: legacyPackage?.workspaceDeclared !== false,
        publicExports: legacyPackage?.publicExports ?? null,
        dependencyDeclarations: legacyPackage?.dependencyDeclarations ?? [],
        fileIds: fileIds.sort(),
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));

  return {
    schemaVersion: 1,
    root: legacySnapshot.root,
    name: legacySnapshot.name,
    revision: legacySnapshot.revision,
    inventoryRevision: legacySnapshot.inventoryRevision ?? legacySnapshot.revision,
    parseFactsFingerprint: parseFactsFingerprint(files, edges),
    scannedAt: new Date().toISOString(),
    languageFamily: "JavaScript/TypeScript",
    compiler: legacySnapshot.compiler,
    files,
    components,
    packages,
    edges,
    importReferenceCount,
    unresolvedReferences: edges
      .filter((edge) => edge.resolution === "unresolved")
      .map((edge) => edge.id),
    warnings: legacySnapshot.warnings,
    coverage: legacySnapshot.coverage,
    analysisComplete: legacySnapshot.analysisComplete,
    literalResolutionComplete: legacySnapshot.literalResolutionComplete,
    dependencyResolutionComplete: legacySnapshot.dependencyResolutionComplete,
  };
}

/**
 * Read a bounded line range only if the file still matches the snapshot hash.
 * File IDs and root-relative paths are both accepted for server convenience.
 */
export async function readSource(
  snapshot,
  fileId,
  startLine = 1,
  endLine = startLine + 199,
) {
  const file = snapshot.files.find((candidate) => candidate.id === fileId || candidate.path === fileId);
  if (!file) throw new Error(`File is not present in this snapshot: ${fileId}`);
  const source = await readSnapshotSource(snapshot, file.path);
  const lines = splitSourceLines(source);
  const normalizedStart = Math.min(
    lines.length,
    Math.max(1, Number.isFinite(Number(startLine)) ? Math.trunc(Number(startLine)) : 1),
  );
  const requestedEnd = Number.isFinite(Number(endLine)) ? Math.trunc(Number(endLine)) : normalizedStart + 199;
  const normalizedEnd = Math.min(lines.length, Math.max(normalizedStart, requestedEnd), normalizedStart + 399);
  return {
    path: file.path,
    totalLines: lines.length,
    startLine: normalizedStart,
    endLine: normalizedEnd,
    text: lines.slice(normalizedStart - 1, normalizedEnd).join("\n"),
  };
}

