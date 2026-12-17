import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  opendir,
  readFile,
  realpath,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { builtinModules } from "node:module";
import picomatch from "picomatch";
import ts from "typescript";
import YAML from "yaml";
import { SCANNER_VERSION } from "./scanner-version.js";
import { MAX_FILES } from "./scan-options.js";
import { matchPackageKey } from "./analysis/package-pattern.js";
import { extensionCandidates, stylesheetAssociation } from "./analysis/resolution-evidence.js";
import { stylesheetImports } from "./analysis/stylesheet-imports.js";
import { handlerName, stateSourceFilter } from "./analysis/diagram-facts.js";
import { needsDependencyReview, unresolvedLiteral } from "./resolution-status.js";

export const MAX_ANALYZED_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SOURCE_BYTES = MAX_ANALYZED_FILE_BYTES;
export { MAX_FILES };
export const MAX_TOTAL_ANALYZED_BYTES = 30 * 1024 * 1024;

const INVENTORY_PRIORITY = Object.freeze({
  OTHER: 0,
  SOURCE: 1,
  CONFIGURATION: 2,
});

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".cthru-analysis",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".yarn",
  "coverage",
  "dist",
  "node_modules",
  "out",
]);

const SUPPORTED_EXTENSIONS = new Map([
  [".js", ["javascript", ts.ScriptKind.JS]],
  [".jsx", ["javascript", ts.ScriptKind.JSX]],
  [".mjs", ["javascript", ts.ScriptKind.JS]],
  [".cjs", ["javascript", ts.ScriptKind.JS]],
  [".ts", ["typescript", ts.ScriptKind.TS]],
  [".tsx", ["typescript", ts.ScriptKind.TSX]],
  [".mts", ["typescript", ts.ScriptKind.TS]],
  [".cts", ["typescript", ts.ScriptKind.TS]],
]);

// TypeScript substitutes source extensions before JavaScript when resolving an
// extensionless reference. Keep the extra executable extensions that Cthru has
// historically inventoried after the TypeScript/JavaScript resolution order.
const EXTENSIONLESS_RESOLUTION_EXTENSIONS = [
  ".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs",
];

const READABLE_TEXT_EXTENSIONS = new Set([
  ...SUPPORTED_EXTENSIONS.keys(),
  ".c", ".conf", ".cpp", ".cs", ".css", ".csv", ".go", ".graphql", ".gql",
  ".h", ".hpp", ".htm", ".html", ".ini", ".java", ".json", ".jsonc", ".kt",
  ".kts", ".less", ".md", ".mdx", ".php", ".properties", ".ps1", ".py", ".rb",
  ".prisma", ".rs", ".sass", ".scala", ".scss", ".sh", ".sql", ".svelte", ".svg", ".swift",
  ".toml", ".tsv", ".txt", ".vue", ".xml", ".yaml", ".yml", ".zsh",
]);

const READABLE_TEXT_NAMES = new Set([
  ".editorconfig",
  ".gitattributes",
  ".gitignore",
  "dockerfile",
  "license",
  "makefile",
  "readme",
]);

const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_CONFIG_DEPTH = 5;
const boundedResolutionHosts = new WeakMap();
const configPatternMatcherCache = new WeakMap();

const BUILT_INS = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

/**
 * Build a read-only structural snapshot. Package identity is the root-relative
 * directory of the nearest package.json ("." for the repository root), which
 * stays stable even when a package is renamed.
 */
export async function scan(requestedRoot, options = {}) {
  const progress = options.onProgress;
  progress?.({ phase: 'inventory' });
  const maxAnalyzedFileBytes = positiveLimit(options.maxAnalyzedFileBytes, MAX_ANALYZED_FILE_BYTES);
  const maxTotalAnalyzedBytes = positiveLimit(options.maxTotalAnalyzedBytes, MAX_TOTAL_ANALYZED_BYTES);
  const configuredConditions = normalizeCustomConditions(options.conditions);
  const parseCache = options.parseCache instanceof Map ? options.parseCache : null;
  const parseCacheLimit = positiveLimit(options.parseCacheLimit, 20_000);
  const previousFacts = parseCache?.size ? null : previousParsedFacts(options.previousSnapshot);
  const inScope = picomatch(options.scope ?? ["**"], { dot: true });
  const { root, warnings, discovered, collection, inventoryState } = await inventory(requestedRoot, options);
  if (options.reviewBudget && inventoryState.eligibleAnalyzedBytes > maxTotalAnalyzedBytes) {
    const suggested = Math.ceil(inventoryState.eligibleAnalyzedBytes / 1048576);
    throw Object.assign(new Error(`Eligible source needs ${suggested} MiB. This budget would skip files.`),
      {code:'SCAN_BUDGET_REVIEW', status:409, details:[suggested]});
  }

  const packageDirectories = await findPackageDirectories(discovered, warnings);
  const inventoryPaths = new Set(discovered.map((entry) => entry.absolute));
  const config = await readCompilerOptions(root, warnings, inventoryPaths);
  const files = [];
  const referencesByFile = new Map();
  let analyzedBytes = 0;
  let eligibleAnalyzedBytes = inventoryState.eligibleAnalyzedBytes ?? 0;
  let reusedParsedFiles = 0;
  const budgetSkippedPaths = [];

  for (const entry of discovered) {
    if (files.length % 32 === 0) progress?.({ phase: 'reading', completed: files.length, total: discovered.length });
    const extension = path.extname(entry.relative).toLowerCase();
    const supportedType = SUPPORTED_EXTENSIONS.get(extension);
    const withinBudget = entry.size <= maxAnalyzedFileBytes
      && analyzedBytes + entry.size <= maxTotalAnalyzedBytes;
    const selected = inScope(entry.relative);
    if (supportedType && selected && !withinBudget) budgetSkippedPaths.push(entry.relative);
    const compilerContext = compilerContextForFile(entry.relative, config);
    const parseContextFingerprint = parseContextIdentity(compilerContext);
    const bytes = supportedType && selected && withinBudget ? await readFile(entry.absolute) : null;
    const hash = bytes ? "sha256:" + createHash("sha256").update(bytes).digest("hex") : await hashFile(entry.absolute);
    const file = {
      id: entry.relative,
      path: entry.relative,
      component: componentId(entry.relative),
      package: nearestPackage(entry.relative, packageDirectories),
      language: supportedType?.[0] ?? languageForExtension(extension),
      supported: Boolean(supportedType),
      analysisStatus: !supportedType ? "unsupported" : !selected ? "excluded" : "skipped-limit",
      hash,
      size: entry.size,
      symbols: [],
      exports: [],
      exportRecords: [],
      analysisComplete: false,
      parseDiagnostics: [],
      dependenciesConfigComplete: true,
      configContext: serializableConfigContext(compilerContext),
      parseContextFingerprint,
    };

    if (bytes) {
      try {
        const source = decodeUtf8(bytes);
        if (source === null || hasDenseNul(source)) {
          file.supported = false;
          file.analysisStatus = "skipped-error";
          warnings.push({
            code: "binary-source",
            path: entry.relative,
            message: source === null
              ? "Skipped structural analysis because the file is not valid UTF-8 text"
              : "Skipped structural analysis because the file contains dense NUL bytes",
          });
        } else {
          const cacheKey = JSON.stringify([entry.relative, hash, supportedType[1], parseContextFingerprint]);
          const prior = previousFacts?.get(entry.relative);
          const cached = parseCache?.get(cacheKey) ?? (
            prior?.hash === hash && prior.parseContextFingerprint === parseContextFingerprint
              ? prior.facts
              : null
          );
          if (cached) reusedParsedFiles++;
          const sourceFile = cached ? null : ts.createSourceFile(
            entry.relative, source, ts.ScriptTarget.Latest, true, supportedType[1],
          );
          if (!cached && hasInvalidNul(source, sourceFile)) {
            file.supported = false;
            file.analysisStatus = "skipped-error";
            warnings.push({
              code: "binary-source",
              path: entry.relative,
              message: "Skipped structural analysis because NUL bytes occur outside valid source text",
            });
          } else {
            analyzedBytes += bytes.length;
            const facts = cached ?? extractedFileFacts(sourceFile, entry.relative, compilerContext);
            file.lineCount = facts.lineCount;
            if (facts.diagramKinds?.length) file.diagramKinds = facts.diagramKinds;
            file.symbols = facts.symbols;
            file.exports = facts.exports;
            file.exportRecords = facts.exportRecords;
            file.parseDiagnostics = facts.parseDiagnostics;
            file.analysisComplete = file.parseDiagnostics.length === 0;
            file.analysisStatus = file.analysisComplete ? "parsed" : "partial";
            referencesByFile.set(entry.relative, facts.references);
            if (parseCache && !parseCache.has(cacheKey)) rememberParsedFacts(parseCache, cacheKey, facts, parseCacheLimit);
            for (const diagnostic of file.parseDiagnostics) {
              warnings.push({
                code: "parse-diagnostic",
                path: entry.relative,
                line: diagnostic.line,
                message: diagnostic.message,
              });
            }
          }
        }
      } catch (error) {
        file.analysisStatus = "skipped-error";
        warnings.push({
          code: "read-error",
          path: entry.relative,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } else if (supportedType && selected) {
      file.supported = false;
      warnings.push({
        code: "analysis-size-limit",
        path: entry.relative,
        message: "The source file exceeded an analysis size limit",
      });
    } else if (supportedType) {
      file.supported = false;
    }

    files.push(file);
  }

  const knownFiles = new Map(files.map((file) => [file.path, file]));
  const pathsByCaseFold = new Map();
  for (const file of files) {
    const key = file.path.toLowerCase();
    const matches = pathsByCaseFold.get(key) ?? [];
    matches.push(file.path);
    pathsByCaseFold.set(key, matches);
  }
  progress?.({ phase: 'resolving', completed: files.length, total: discovered.length });
  const edges = [];
  const edgeOccurrences = new Map();
  const css = {files:0, bytes:0, imports:0, skipped:0};
  const cssBudget = Math.min(4 * 1024 * 1024, maxTotalAnalyzedBytes - analyzedBytes);
  // The map also acts as a work queue. Append each reachable sheet once,
  // after JS/TS has had first use of the scan budget, even in a CSS cycle.
  for (const [filePath, references] of referencesByFile) {
    const importerConfig = compilerContextForFile(filePath, config);
    for (const reference of references) {
      const resolutionFrom = reference.resolutionFrom ?? filePath;
      const resolutionConfig = resolutionFrom === filePath
        ? importerConfig
        : compilerContextForFile(resolutionFrom, config);
      let resolution = reference.computed
        ? {
          to: null,
          status: "unresolved",
          resolutionKind: "computed",
          configContext: serializableConfigContext(importerConfig),
          reason: "computed-specifier",
        }
        : reference.resolutionUnavailableReason
          ? {
            to: null,
            status: "unresolved",
            resolutionKind: "internal-unresolved",
            configContext: serializableConfigContext(importerConfig),
            reason: reference.resolutionUnavailableReason,
          }
        : resolveReference(
          reference.specifier,
          resolutionFrom,
          root,
          config,
          knownFiles,
          packageDirectories,
          reference.typeOnly,
          reference.resolutionMode ?? reference.kind,
          configuredConditions,
          reference.moduleLoad,
          reference.moduleLoadReason,
        );
      if (knownFiles.get(resolution.to)?.language === "stylesheet" &&
          reference.moduleLoad !== "asset" && reference.moduleLoad !== "erased") {
        resolution = resolveStylesheet(filePath, reference, resolution, importerConfig, packageDirectories);
      }
      if (resolution.resolutionKind === "stylesheet" && !referencesByFile.has(resolution.to)) {
        const sheet = knownFiles.get(resolution.to);
        const imports = [];
        referencesByFile.set(sheet.path, imports);
        if (inScope(sheet.path) && sheet.size <= maxAnalyzedFileBytes && css.files < 512 &&
            css.bytes + sheet.size <= cssBudget && css.imports < 4096) {
          css.files++;
          css.bytes += sheet.size;
          const source = await readSource({root, files:[sheet]}, sheet.path).catch(() => null);
          if (source !== null) {
            sheet.analysisStatus = "css-imports-only";
            for (const entry of stylesheetImports(source)) {
              if (css.imports >= 4096) { sheet.analysisStatus = "css-imports-limited"; break; }
              imports.push(entry);
              css.imports++;
            }
          }
        }
        if (sheet.analysisStatus !== "css-imports-only") {
          sheet.analysisStatus = "css-imports-limited";
          css.skipped++;
        }
      }
      if (!["dynamic-import-url", "node-entry-url"].includes(reference.moduleLoadReason) &&
          ["node-esm-extension-required", "relative-target-missing"].includes(resolution.reason) &&
          !path.posix.extname(reference.specifier)) {
        const base = path.posix.join(path.posix.dirname(resolutionFrom), reference.specifier);
        resolution.association = extensionCandidates(base, knownFiles);
      }
      if (resolution.reason === "relative-target-missing" && reference.moduleLoad !== "asset") {
        const expectedBase = path.posix.join(path.posix.dirname(resolutionFrom), reference.specifier);
        const base = expectedBase.toLowerCase();
        const similar = resolveKnownBaseDetails(base, pathsByCaseFold,
          resolutionConfig.config.options.moduleSuffixes?.map(suffix => suffix.toLowerCase()),
          reference.moduleLoad !== "erased");
        const candidatePaths = similar ? pathsByCaseFold.get(similar.path) : null;
        if (candidatePaths?.length && !resolveKnownBaseDetails(expectedBase, knownFiles,
          resolutionConfig.config.options.moduleSuffixes, reference.moduleLoad !== "erased")) {
          resolution.reason = "relative-path-case-mismatch";
          resolution.association = { kind: "case-mismatch", candidatePaths };
        }
      }
      const edgeKey = [
        filePath,
        reference.kind,
        reference.specifier,
        reference.typeOnly,
      ].join("|");
      const occurrence = edgeOccurrences.get(edgeKey) ?? 0;
      edgeOccurrences.set(edgeKey, occurrence + 1);
      const externalKind = 'externalKind' in resolution ? resolution.externalKind : null;
      edges.push({
        id: `edge:${shortHash(`${edgeKey}|${occurrence}`)}`,
        ...(occurrence > 0 && { sourceOccurrence: occurrence }),
        from: filePath,
        to: resolution.to,
        specifier: reference.specifier,
        kind: reference.kind,
        typeOnly: reference.typeOnly,
        computed: reference.computed,
        line: reference.line,
        status: resolution.status,
        resolutionKind: resolution.resolutionKind,
        ...(externalKind ? { externalKind } : {}),
        reason: resolution.reason ?? null,
        association: resolution.association ?? null,
        ...(resolution.conditionContext ? { conditionContext: resolution.conditionContext } : {}),
        configContext: resolution.configContext,
        workspaceDeclaration: resolution.workspaceDeclaration ?? null,
        dependencyDeclaration: resolution.dependencyDeclaration ?? null,
        dependencyDeclarations: resolution.dependencyDeclarations ??
          (resolution.dependencyDeclaration ? [resolution.dependencyDeclaration] : []),
        ...(resolution.dependencyDeclarationCandidates?.length &&
          {dependencyDeclarationCandidates: resolution.dependencyDeclarationCandidates}),
        ...(resolution.configurationContextIncomplete ? { configurationContextIncomplete: true } : {}),
        bindings: reference.bindings,
        moduleLoad: resolution.resolutionKind === "stylesheet" ? "asset"
          : resolution.reason === "unsupported-asset-reference" && reference.moduleLoadReason === "side-effect-import"
            ? "uncertain" : reference.moduleLoad,
        moduleLoadReason: reference.moduleLoadReason,
        ...(reference.resolutionFrom ? { resolutionBase: reference.resolutionFrom } : {}),
        ...(reference.resolutionMode ? { resolutionMode: reference.resolutionMode } : {}),
        ...(reference.resolutionUnavailableReason
          ? { resolutionBaseReason: reference.resolutionUnavailableReason }
          : {}),
        ...(reference.synthetic ? { synthetic: true } : {}),
      });
    }
  }
  edges.sort((left, right) => left.id.localeCompare(right.id));
  addMissingConfigWarning(edges, warnings);
  const configurationIncompleteFiles = new Set(edges
    .filter((edge) => (
      ["config-incomplete", "missing-config"].includes(edge.resolutionKind)
      || edge.configurationContextIncomplete
      || edge.conditionContext?.selectionCertain === false
    ))
    .map((edge) => edge.from));
  for (const file of files) {
    file.dependenciesConfigComplete = !configurationIncompleteFiles.has(file.path);
  }

  const componentFiles = new Map();
  for (const file of files) {
    const members = componentFiles.get(file.component) ?? [];
    members.push(file.path);
    componentFiles.set(file.component, members);
  }
  const components = [...componentFiles]
    .map(([id, memberFiles]) => ({
      id,
      name: id === "root" ? "Repository root" : humanize(id),
      files: memberFiles.sort(),
    }))
    .sort((left, right) => left.id.localeCompare(right.id));

  const revision = snapshotRevision(files, options, inventoryState);
  const inventoryRevision = snapshotRevision(files, options, inventoryState, true);
  const countStatus = (status) => files.filter(file => file.analysisStatus === status).length;
  const knownInternalUnresolvedKinds = new Set([
    "internal-unresolved",
    "relative-unresolved",
    "tsconfig-path-unresolved",
    "workspace-unresolved",
    "conditional-unresolved",
    "package-import-unresolved",
  ]);
  const coverage = {
    inventoriedFiles: files.length,
    inventoryTruncated: collection.limitReached,
    inventoryCandidates: inventoryState.inventoryCandidates ?? files.length,
    omittedByInventoryLimit: Math.max(0, (inventoryState.inventoryCandidates ?? files.length) - files.length),
    parsedFiles: countStatus("parsed") + countStatus("partial"),
    partialParsedFiles: countStatus("partial"),
    excludedFiles: countStatus("excluded"),
    unsupportedFiles: countStatus("unsupported"),
    skippedByLimit: countStatus("skipped-limit"),
    skippedByError: countStatus("skipped-error"),
    analyzedBytes,
    resolvedInternal: edges.filter(edge => edge.status === "resolved").length,
    unresolvedLiterals: edges.filter(unresolvedLiteral).length,
    reviewReferences: edges.filter(needsDependencyReview).length,
    unresolvedInternal: edges.filter(edge => knownInternalUnresolvedKinds.has(edge.resolutionKind)).length,
    unresolvedConfig: edges.filter(edge => ["config-incomplete", "missing-config"].includes(edge.resolutionKind)).length,
    incompleteConfigReferences: edges.filter(edge => (
      ["config-incomplete", "missing-config"].includes(edge.resolutionKind)
      || edge.configurationContextIncomplete
    )).length,
    unresolvedConfigWithDeclarationCandidates: edges.filter(edge => (
      ["config-incomplete", "missing-config"].includes(edge.resolutionKind)
      && edge.dependencyDeclarationCandidates?.length
    )).length,
    lockedAncestorPackageReferences: edges.filter(edge => (
      edge.resolutionKind === "ancestor-package-dependency"
    )).length,
    unsupportedAssetReferences: edges.filter(edge => edge.reason === "unsupported-asset-reference").length,
    stylesheetReferences: edges.filter(edge => edge.resolutionKind === "stylesheet").length,
    stylesheetImportFiles: countStatus("css-imports-only"),
    stylesheetImportBytes: css.bytes,
    skippedStylesheets: css.skipped,
    unresolvedWorkspace: edges.filter(edge => ["workspace-unresolved", "conditional-unresolved"].includes(edge.resolutionKind)).length,
    missingWorkspaceDeclarations: edges.filter(edge => edge.reason === "workspace-declaration-target-missing").length,
    uncertainConditionalReferences: edges.filter(edge => edge.conditionContext?.selectionCertain === false).length,
    uncertainModuleLoads: edges.filter(edge => edge.moduleLoad === "uncertain").length,
    computedReferences: edges.filter(edge => edge.computed).length,
    externalReferences: edges.filter(edge => edge.status === "external").length,
    reusedParsedFiles,
    eligibleAnalyzedBytes,
    additionalBudgetBytes: Math.max(0, eligibleAnalyzedBytes - maxTotalAnalyzedBytes),
    recommendedBudgetMiB: Math.max(1, Math.ceil(eligibleAnalyzedBytes / 1048576)),
    budgetSkippedAreas: [...new Set(budgetSkippedPaths.map((item) => item.split('/').slice(0, 2).join('/')))].slice(0, 20),
  };
  const packages = [...packageDirectories]
    .map(([packagePath, details]) => ({
      path: packagePath,
      name: details.name ?? (packagePath === "." ? path.basename(root) : path.posix.basename(packagePath)),
      ...(details.moduleType ? { moduleType: details.moduleType } : {}),
      manifestPath: details.manifestPath ?? null,
      workspaceDeclared: details.workspaceDeclared !== false,
      publicExports: details.publicExports,
      dependencyDeclarations: [...(details.dependencyDeclarations ?? [])].flatMap(([name, declarations]) =>
        declarationList(declarations).map((declaration) => ({ name, ...declaration }))
      ),
    }))
    .sort((left, right) => left.path.localeCompare(right.path));

  const analysisComplete = !css.skipped && files.every((file) => !file.supported || file.analysisComplete)
    && !warnings.some((warning) => [
      "analysis-size-limit",
      "binary-source",
      "directory-read-error",
      "file-limit-reached",
      "package-json-error",
      "read-error",
      "stat-error",
      "symlink-skipped",
    ].includes(warning.code));
  const literalResolutionComplete = analysisComplete
    && coverage.unresolvedInternal === 0
    && coverage.incompleteConfigReferences === 0
    && coverage.uncertainConditionalReferences === 0
    && !warnings.some((warning) => [
      "config-error",
      "config-extends-skipped",
      "config-reference-skipped",
      "workspace-config-error",
    ].includes(warning.code));

  return {
    root,
    name: packageDirectories.get(".")?.name ?? path.basename(root),
    compiler: {
      scannerVersion: ts.version,
      subjectDeclaration: preferredDependencyDeclaration(
        packageDirectories.get(".")?.dependencyDeclarations.get("typescript")
      )?.specifier ?? null,
    },
    revision,
    inventoryRevision,
    coverage,
    files,
    components,
    packages,
    edges,
    warnings,
    analysisComplete,
    literalResolutionComplete,
    dependencyResolutionComplete: literalResolutionComplete
      && coverage.computedReferences === 0
      && coverage.uncertainModuleLoads === 0,
  };
}

function extractedFileFacts(sourceFile, filePath, compilerContext) {
  const declarations = extractDeclarations(sourceFile, filePath);
  return {
    lineCount: sourceFile.getLineStarts().length,
    diagramKinds: declarations.diagramKinds,
    symbols: declarations.symbols,
    exports: declarations.exports,
    exportRecords: declarations.exportRecords,
    parseDiagnostics: (sourceFile.parseDiagnostics ?? []).map((diagnostic) => ({
      line: sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    })),
    references: extractReferences(sourceFile, compilerContext),
  };
}

function rememberParsedFacts(cache, key, facts, limit) {
  cache.set(key, facts);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}

function parseContextIdentity(compilerContext) {
  return "sha256:" + createHash("sha256").update(JSON.stringify({
    scannerVersion: SCANNER_VERSION,
    scriptOptions: compilerContext.config.options,
    status: compilerContext.status,
    path: compilerContext.path,
    inheritedConfigPaths: compilerContext.inheritedConfigPaths,
    moduleResolutionProvenance: compilerContext.config.moduleResolutionProvenance,
  })).digest("hex");
}

// Check the persisted parse inputs before using them as a cache. Source hashes
// alone cannot detect a damaged declaration or a lost edge in the snapshot.
export function parseFactsFingerprint(files, edges) {
  const digest = createHash("sha256");
  // The large-workspace store restores the redundant exportRecords alias
  // after parsing. Keep its property order out of the cache identity.
  for (const {exportRecords, ...file} of files) digest.update(JSON.stringify(file));
  for (const edge of edges) digest.update(JSON.stringify(edge));
  return digest.digest("hex");
}

function previousParsedFacts(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.files) || !Array.isArray(snapshot.edges)) return new Map();
  if (!snapshot.parseFactsFingerprint ||
      snapshot.parseFactsFingerprint !== parseFactsFingerprint(snapshot.files, snapshot.edges)) return new Map();
  const references = new Map();
  for (const edge of snapshot.edges) {
    if (typeof edge?.from !== "string" || typeof edge.specifier !== "string") continue;
    const values = references.get(edge.from) ?? [];
    values.push({
      specifier: edge.specifier,
      kind: edge.legacyKind ?? edge.kind,
      occurrence: edge.sourceOccurrence ?? 0,
      typeOnly: Boolean(edge.typeOnly),
      computed: Boolean(edge.computed),
      line: edge.line,
      bindings: edge.bindings ?? [],
      // Reapply asset resolution from the original syntax on every refresh.
      moduleLoad: edge.moduleLoad === "asset" || edge.moduleLoadReason === "side-effect-import"
        ? "runtime" : edge.moduleLoad,
      moduleLoadReason: edge.moduleLoadReason,
      ...(edge.resolutionBase ? { resolutionFrom: edge.resolutionBase } : {}),
      ...(edge.resolutionMode ? { resolutionMode: edge.resolutionMode } : {}),
      ...(edge.resolutionBaseReason
        ? { resolutionUnavailableReason: edge.resolutionBaseReason }
        : {}),
      ...(edge.synthetic ? { synthetic: true } : {}),
    });
    references.set(edge.from, values);
  }
  for (const values of references.values()) values.sort((left, right) => (
    (left.line ?? 0) - (right.line ?? 0) || left.occurrence - right.occurrence
  ));
  const result = new Map();
  for (const file of snapshot.files) {
    if (!file?.parseContextFingerprint || !["parsed", "partial"].includes(file.analysisStatus)) continue;
    const symbolIds = new Map((file.symbols ?? []).map((symbol) => [
      symbol.id,
      symbol.legacyId ?? symbol.id,
    ]));
    // Normalized snapshots also encode aliases and overload IDs. Restore
    // parser IDs once, just as we do for the parent, before normalizing again.
    const original = id => id.startsWith('symbol:') ? decodeURIComponent(id.slice(7)) : id;
    const symbols = (file.symbols ?? []).map((symbol) => ({
      ...symbol,
      id: symbol.legacyId ?? symbol.id,
      ...(symbol.legacyId && symbol.aliases && {aliases:symbol.aliases.map(original)}),
      ...(symbol.legacyId && symbol.overloads && {overloads:symbol.overloads.map(item =>
        ({...item, legacyId:original(item.legacyId)}))}),
      ...(symbol.parentId ? { parentId: symbolIds.get(symbol.parentId) ?? symbol.parentId } : {}),
    }));
    result.set(file.path, {
      hash: file.hash,
      parseContextFingerprint: file.parseContextFingerprint,
      facts: {
        lineCount: file.lineCount,
        diagramKinds: file.diagramKinds,
        symbols,
        exports: file.legacyExports ?? file.exports ?? [],
        exportRecords: file.exports ?? [],
        parseDiagnostics: file.parseDiagnostics ?? [],
        references: references.get(file.path) ?? [],
      },
    });
  }
  return result;
}

/**
 * Read source only when it is still the exact, safe file represented by a
 * snapshot. This blocks likely credential files, binary content, symlinks,
 * path traversal, oversized files, and content changed since the scan.
 */
export async function readSource(snapshot, requestedPath) {
  if (!snapshot || !Array.isArray(snapshot.files) || typeof snapshot.root !== "string") {
    throw new Error("A valid structural snapshot is required");
  }
  if (typeof requestedPath !== "string") {
    throw new Error("Source path must be a snapshot-relative string");
  }

  const normalized = normalizeRelativePath(requestedPath);
  const file = snapshot.files.find((candidate) => candidate.path === normalized);
  if (!file) {
    throw new Error("Source path is not present in this snapshot");
  }
  if (isSensitivePath(normalized, snapshot.root)) {
    throw new Error("Source access is blocked for likely credential material");
  }
  if (!isReadableSourcePath(normalized, snapshot.root)) {
    throw new Error("Source access is limited to known text file formats");
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error(`Source access is limited to ${MAX_SOURCE_BYTES} bytes per file`);
  }

  const snapshotRootStat = await lstat(snapshot.root);
  if (snapshotRootStat.isSymbolicLink()) {
    throw new Error("Snapshot repository root cannot be a symbolic link");
  }
  const root = await realpath(snapshot.root);
  const absolute = path.resolve(root, ...normalized.split("/"));
  if (!isWithin(root, absolute)) {
    throw new Error("Source path escapes the repository root");
  }
  await assertNoSymlinks(root, absolute);
  const currentStat = await stat(absolute);
  if (!currentStat.isFile()) {
    throw new Error("Snapshot source is no longer a regular file");
  }
  if (currentStat.size !== file.size || currentStat.size > MAX_SOURCE_BYTES) {
    throw new Error("Snapshot source has changed and must be refreshed");
  }
  const buffer = await readFile(absolute);
  if (buffer.byteLength !== file.size) {
    throw new Error("Snapshot source has changed and must be refreshed");
  }
  const currentHash = `sha256:${createHash("sha256").update(buffer).digest("hex")}`;
  if (currentHash !== file.hash) {
    throw new Error("Snapshot source has changed and must be refreshed");
  }

  const source = decodeUtf8(buffer);
  if (source === null || hasDenseNul(source)) {
    throw new Error("Binary files cannot be read as source");
  }
  if (source.includes("\0")) {
    const supportedType = SUPPORTED_EXTENSIONS.get(path.extname(normalized).toLowerCase());
    if (!supportedType) throw new Error("Binary files cannot be read as source");
    const sourceFile = ts.createSourceFile(
      normalized,
      source,
      ts.ScriptTarget.Latest,
      true,
      supportedType[1],
    );
    if (hasInvalidNul(source, sourceFile)) throw new Error("Binary files cannot be read as source");
  }
  return source;
}

function decodeUtf8(buffer) {
  try {
    // Keep a leading BOM in the text so declaration/source offsets retain the
    // same coordinates as the byte-decoding behavior used by older snapshots.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
  } catch {
    return null;
  }
}

function hasDenseNul(source) {
  let count = 0;
  for (let index = source.indexOf("\0"); index !== -1; index = source.indexOf("\0", index + 1)) {
    count += 1;
  }
  return count >= 32 && count * 256 > source.length;
}

function hasInvalidNul(source, sourceFile) {
  if (!source.includes("\0")) return false;
  return (sourceFile.parseDiagnostics ?? []).some((diagnostic) => {
    const start = diagnostic.start ?? -1;
    const end = start + Math.max(1, diagnostic.length ?? 1);
    const nul = source.indexOf("\0", Math.max(0, start));
    return nul !== -1 && nul < end;
  });
}

async function inventory(requestedRoot, options) {
  const input = path.resolve(requestedRoot);
  const info = await lstat(input);
  if (info.isSymbolicLink()) throw new Error("Repository root cannot be a symbolic link");
  if (!info.isDirectory()) throw new Error("Repository root must be a directory");
  const root = await realpath(input);
  const maxFiles = positiveLimit(options.maxFiles, MAX_FILES);
  const discovered = [], warnings = [], collection = {
    limitReached: false,
    priorityCounts: Array(INVENTORY_PRIORITY.CONFIGURATION + 1).fill(0),
    priorityScores: [],
    candidateFiles: 0,
    eligibleAnalyzedBytes: 0,
    maxAnalyzedFileBytes: positiveLimit(options.maxAnalyzedFileBytes, MAX_ANALYZED_FILE_BYTES),
    inScope: picomatch(options.scope ?? ["**"], { dot: true }),
  };
  await collectFiles(root, root, discovered, warnings, maxFiles, collection);
  if (collection.limitReached)
    warnings.push({
      code: "file-limit-reached",
      message: `${discovered.length} files were retained, giving configuration and requested source priority. The ${maxFiles}-file limit left out ${Math.max(0, collection.candidateFiles - discovered.length)} files. Scan a smaller folder or increase maxFiles using --max-files or Scan settings. This inventory is incomplete.`,
    });
  discovered.sort((left, right) => left.relative.localeCompare(right.relative));
  const discoveryWarnings = warnings
    .map((warning) => [warning.code, warning.path ?? null])
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return {
    root,
    discovered,
    warnings,
    collection,
    inventoryState: {
      inventoryTruncated: collection.limitReached,
      inventoryCandidates: collection.candidateFiles,
      eligibleAnalyzedBytes: collection.eligibleAnalyzedBytes,
      discoveryWarnings,
    },
  };
}

function snapshotRevision(files, options, inventoryState = {}, includeUnsupported = false) {
  const identity = [
    SCANNER_VERSION,
    positiveLimit(options.maxFiles, MAX_FILES),
    positiveLimit(options.maxAnalyzedFileBytes, MAX_ANALYZED_FILE_BYTES),
    positiveLimit(options.maxTotalAnalyzedBytes, MAX_TOTAL_ANALYZED_BYTES),
    [...new Set(options.scope ?? ["**"])].sort(),
    normalizeCustomConditions(options.conditions).sort(),
    Boolean(inventoryState.inventoryTruncated),
    inventoryState.discoveryWarnings ?? [],
  ];
  const hash = createHash("sha256").update(JSON.stringify(identity));
  for (const file of files) {
    if (includeUnsupported || revisionRelevantPath(file.path))
      hash.update(`\n${file.path}\0${file.hash}`);
  }
  return `sha256:${hash.digest("hex")}`;
}

function revisionRelevantPath(relative) {
  const extension = path.posix.extname(relative).toLowerCase();
  return SUPPORTED_EXTENSIONS.has(extension) || isReadableSourcePath(relative);
}

/** Check the exact scanned inventory and settings before accepting an update, without rebuilding ASTs. */
export async function workingTreeRevision(requestedRoot, options = {}) {
  const { discovered, warnings, inventoryState } = await inventory(requestedRoot, options);
  const failure = warnings.find(item => [
    "directory-read-error",
    "stat-error",
  ].includes(item.code));
  if (failure) {
    const location = failure.path ? ` at ${failure.path}` : "";
    throw new Error(`Cannot verify the current inventory${location}: ${failure.code}.`);
  }
  // The source revision intentionally excludes unsupported, non-readable
  // assets. Do not pay to stream those files during every optimistic
  // pre-submit check. Full scans still hash the complete retained inventory
  // and publish inventoryRevision for inventory-sensitive consumers.
  const files = [];
  for (const entry of discovered) {
    if (!options.verifyInventory && !revisionRelevantPath(entry.relative)) continue;
    files.push({ path: entry.relative, hash: await hashFile(entry.absolute) });
  }
  return snapshotRevision(files, options, inventoryState, options.verifyInventory === true);
}

async function collectFiles(root, directory, files, warnings, maxFiles, state) {
  let handle;
  try {
    handle = await opendir(directory);
  } catch (error) {
    warnings.push({
      code: "directory-read-error",
      path: toRelative(root, directory),
      message: error instanceof Error ? error.message : String(error),
    });
    return;
  }

  const entries = [];
  for await (const entry of handle) entries.push(entry);
  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    if (entry.isDirectory() && await ignoredDirectory(directory, entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    const relative = toRelative(root, absolute);
    // A root build folder is conventionally generated output. A workspace
    // package may itself be named build, so do not discard nested source just
    // because one path segment has that ordinary name.
    if (entry.isDirectory() && entry.name === "build") {
      if (relative === "build" || !(await hasPackageManifest(absolute))) continue;
    }
    let entryStat;
    try {
      entryStat = await lstat(absolute);
    } catch (error) {
      warnings.push({
        code: "stat-error",
        path: relative,
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (entryStat.isSymbolicLink()) {
      warnings.push({
        code: "symlink-skipped",
        path: relative,
        message: "Symbolic links are excluded from repository analysis",
      });
    } else if (entryStat.isDirectory()) {
      if (isExcludedCthruDirectory(relative)) continue;
      await collectFiles(root, absolute, files, warnings, maxFiles, state);
    } else if (entryStat.isFile() && isInventoriedCthruFile(relative)) {
      state.candidateFiles += 1;
      const candidate = { absolute, relative, size: entryStat.size };
      const priority = inventoryPriorityPath(relative, state.inScope);
      if (priority === INVENTORY_PRIORITY.SOURCE && entryStat.size <= state.maxAnalyzedFileBytes)
        state.eligibleAnalyzedBytes += entryStat.size;
      if (files.length < maxFiles) {
        files.push(candidate);
        state.priorityCounts[priority] += 1;
        state.priorityScores.push(priority);
      } else if (priority) {
        const minimumPriority = state.priorityCounts.findIndex((count) => count > 0);
        if (priority > minimumPriority) {
          const replace = state.priorityScores.findLastIndex((score) => score === minimumPriority);
          if (replace >= 0) {
            state.priorityCounts[minimumPriority] -= 1;
            state.priorityCounts[priority] += 1;
            files[replace] = candidate;
            state.priorityScores[replace] = priority;
          }
        }
        state.limitReached = true;
      } else {
        state.limitReached = true;
      }
    }
  }
}

async function ignoredDirectory(parent, name) {
  if (IGNORED_DIRECTORIES.has(name)) return true;
  const normalized = name.toLowerCase();
  if (!IGNORED_DIRECTORIES.has(normalized)) return false;
  try {
    // Ignore mixed-case aliases only when this filesystem resolves them to the
    // same directory. A case-sensitive project may legitimately own `Dist`.
    return await realpath(path.join(parent, normalized)) === await realpath(path.join(parent, name));
  } catch {
    return false;
  }
}

async function hasPackageManifest(directory) {
  try {
    return (await lstat(path.join(directory, "package.json"))).isFile();
  } catch {
    return false;
  }
}

function inventoryPriorityPath(relative, inScope) {
  const basename = path.posix.basename(relative).toLowerCase();
  const extension = path.posix.extname(relative).toLowerCase();
  if (SUPPORTED_EXTENSIONS.has(extension) && inScope(relative)) return INVENTORY_PRIORITY.SOURCE;
  if (compilerProjectConfigName(basename)) return INVENTORY_PRIORITY.CONFIGURATION;
  return basename === "package.json" ||
    basename === "pnpm-workspace.yaml" ||
    basename === "pnpm-workspace.yml" ||
    (relative.startsWith(".cthru/rules/") && /\.ya?ml$/i.test(relative))
    ? INVENTORY_PRIORITY.CONFIGURATION
    : INVENTORY_PRIORITY.OTHER;
}

function isExcludedCthruDirectory(relative) {
  const normalized = relative.toLowerCase();
  if (normalized === ".cthru" || normalized === ".cthru/rules") return false;
  if (normalized.startsWith(".cthru/rules/")) return false;
  return normalized.startsWith(".cthru/");
}

function isInventoriedCthruFile(relative) {
  const normalized = relative.toLowerCase();
  if (!normalized.startsWith(".cthru/")) return true;
  return normalized.startsWith(".cthru/rules/") && /\.ya?ml$/.test(normalized);
}

async function findPackageDirectories(entries, warnings) {
  const packages = new Map();
  const workspace = await readWorkspaceDeclaration(entries, warnings);
  const lockfileImporters = await readPnpmLockImporters(entries, warnings);
  for (const entry of entries.filter((candidate) => path.posix.basename(candidate.relative) === "package.json")) {
    if (entry.size > MAX_SOURCE_BYTES) {
      warnings.push({ code: "package-json-error", path: entry.relative, message: "Package manifest exceeds the safe read limit" });
      continue;
    }
    try {
      const parsed = JSON.parse(await readFile(entry.absolute, "utf8"));
      const directory = path.posix.dirname(entry.relative);
      packages.set(directory, {
        name: typeof parsed.name === "string" ? parsed.name : undefined,
        moduleType: ["module", "commonjs"].includes(parsed.type) ? parsed.type : null,
        manifestPath: entry.relative,
        // A nested manifest is a package candidate, but it is internal only
        // when the repository declares it as part of the workspace. Without a
        // workspace declaration, fixtures and examples must not masquerade as
        // production dependencies merely because their package names match.
        workspaceDeclared: directory === "." || (workspace.present && matchesWorkspace(directory, workspace.patterns)),
        workspaceKind: workspace.kind,
        workspacePatterns: workspace.patterns,
        legacyEntries: {
          types: typeof (parsed.types ?? parsed.typings) === "string" ? (parsed.types ?? parsed.typings) : null,
          module: typeof parsed.module === "string" ? parsed.module : null,
          main: typeof parsed.main === "string" ? parsed.main : null,
        },
        publicExports: normalizePackageExports(parsed.exports),
        packageImports: normalizePackageImports(parsed.imports),
        dependencyDeclarations: collectDependencyDeclarations(parsed),
        lockfileDeclarations: lockfileImporters.get(directory) ?? new Map(),
      });
    } catch (error) {
      warnings.push({
        code: "package-json-error",
        path: entry.relative,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (!packages.has(".")) {
    packages.set(".", {
      workspaceDeclared: true,
      workspaceKind: workspace.kind,
      workspacePatterns: workspace.patterns,
      legacyEntries: { types: null, module: null, main: null },
      publicExports: null,
      packageImports: null,
      dependencyDeclarations: new Map(),
      lockfileDeclarations: lockfileImporters.get(".") ?? new Map(),
    });
  }
  return packages;
}

async function readPnpmLockImporters(entries, warnings) {
  const entry = entries.find((candidate) => candidate.relative === "pnpm-lock.yaml");
  if (!entry) return new Map();
  if (entry.size > MAX_SOURCE_BYTES) {
    warnings.push({ code: "lockfile-skipped", path: entry.relative, message: "pnpm lockfile exceeds the safe 2 MiB read limit" });
    return new Map();
  }
  try {
    const parsed = YAML.parse(await readFile(entry.absolute, "utf8"), { maxAliasCount: 0 });
    const result = new Map();
    for (const [importerPath, importer] of Object.entries(parsed?.importers ?? {})) {
      if (!importer || typeof importer !== "object" || Array.isArray(importer)) continue;
      const declarations = new Map();
      for (const field of ["dependencies", "optionalDependencies", "devDependencies"]) {
        for (const [name, value] of Object.entries(importer[field] ?? {})) {
          const specifier = typeof value === "string" ? value : value?.specifier;
          const version = typeof value === "string" ? null : value?.version;
          if (typeof specifier !== "string") continue;
          declarations.set(name, {
            field,
            specifier,
            version: typeof version === "string" ? version : null,
          });
        }
      }
      result.set(importerPath.replace(/^\.\//, "") || ".", declarations);
    }
    return result;
  } catch (error) {
    warnings.push({
      code: "lockfile-error",
      path: entry.relative,
      message: error instanceof Error ? error.message : String(error),
    });
    return new Map();
  }
}

async function readWorkspaceDeclaration(entries, warnings) {
  const pnpm = await readPnpmWorkspace(entries, warnings);
  if (pnpm.present) return { ...pnpm, kind: "pnpm" };
  const manifest = entries.find((candidate) => candidate.relative === "package.json");
  if (!manifest || manifest.size > MAX_SOURCE_BYTES) {
    return { present: false, patterns: [], kind: null };
  }
  try {
    const parsed = JSON.parse(await readFile(manifest.absolute, "utf8"));
    if (!Object.hasOwn(parsed, "workspaces")) return { present: false, patterns: [], kind: null };
    const declared = Array.isArray(parsed.workspaces)
      ? parsed.workspaces
      : Array.isArray(parsed.workspaces?.packages)
        ? parsed.workspaces.packages
        : [];
    const patterns = declared
      .filter((pattern) => typeof pattern === "string" && pattern.trim())
      .map((pattern) => pattern.trim().replace(/^(!?)\.\//, "$1"));
    if (patterns.length === 0) {
      warnings.push({
        code: "workspace-config-error",
        path: "package.json",
        message: "package.json workspaces declares no package patterns",
      });
    }
    return { present: true, patterns, kind: "package" };
  } catch {
    // The package inventory reports malformed manifests through its existing
    // package-json-error path. Avoid adding a duplicate warning here.
    return { present: false, patterns: [], kind: null };
  }
}

async function readPnpmWorkspace(entries, warnings) {
  const entry = entries.find((candidate) => candidate.relative === "pnpm-workspace.yaml");
  if (!entry) return { present: false, patterns: [] };
  if (entry.size > MAX_CONFIG_BYTES) {
    warnings.push({ code: "workspace-config-error", path: entry.relative, message: "pnpm workspace file exceeds the safe read limit" });
    return { present: true, patterns: [] };
  }
  try {
    const parsed = YAML.parse(await readFile(entry.absolute, "utf8"), { maxAliasCount: 0 });
    const patterns = Array.isArray(parsed?.packages)
      ? parsed.packages
        .filter((pattern) => typeof pattern === "string" && pattern.trim())
        .map((pattern) => pattern.trim().replace(/^(!?)\.\//, "$1"))
      : [];
    if (patterns.length === 0) {
      warnings.push({ code: "workspace-config-error", path: entry.relative, message: "pnpm workspace declares no package patterns" });
    }
    return { present: true, patterns };
  } catch (error) {
    warnings.push({ code: "workspace-config-error", path: entry.relative, message: error.message });
    return { present: true, patterns: [] };
  }
}

function matchesWorkspace(directory, patterns) {
  let included = false;
  for (const pattern of patterns) {
    const excluded = pattern.startsWith("!");
    const matcher = picomatch(excluded ? pattern.slice(1) : pattern, { dot: true });
    if (matcher(directory)) included = !excluded;
  }
  return included;
}

function collectDependencyDeclarations(manifest) {
  const declarations = new Map();
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
    for (const [name, specifier] of Object.entries(manifest[field] ?? {})) {
      if (typeof specifier !== "string") continue;
      const values = declarations.get(name) ?? [];
      values.push({
        field,
        specifier,
        workspaceProtocol: specifier.startsWith("workspace:"),
      });
      declarations.set(name, values);
    }
  }
  return declarations;
}

function declarationList(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function preferredDependencyDeclaration(value) {
  const declarations = declarationList(value);
  return declarations.find(isLocalDependencyDeclaration) ?? declarations[0] ?? null;
}

function isLocalDependencyDeclaration(declaration) {
  return /^(?:workspace:|file:|link:|portal:)/.test(declaration?.specifier ?? "");
}

function normalizePackageExports(exportsValue) {
  if (exportsValue === undefined) return null;
  const entries = exportsValue && typeof exportsValue === "object" && !Array.isArray(exportsValue)
    && Object.keys(exportsValue).some((key) => key.startsWith("."))
    ? Object.entries(exportsValue)
    : [[".", exportsValue]];
  return entries.map(([key, value]) => ({
    key,
    targetTree: value,
    targets: flattenExportTargets(value),
  }));
}

function normalizePackageImports(importsValue) {
  if (!importsValue || typeof importsValue !== "object" || Array.isArray(importsValue)) return null;
  return Object.entries(importsValue)
    .filter(([key]) => key.startsWith("#") && key !== "#")
    .map(([key, value]) => ({
      key,
      targetTree: value,
      targets: flattenExportTargets(value),
    }));
}

function flattenExportTargets(value, conditions = []) {
  if (value === null) return [{ target: null, conditions, blocked: true }];
  if (typeof value === "string") return [{ target: value, conditions }];
  if (Array.isArray(value)) return value.flatMap((candidate) => flattenExportTargets(candidate, conditions));
  if (typeof value !== "object") return [{ target: value, conditions, invalid: true }];
  return Object.entries(value).flatMap(([condition, candidate]) => (
    flattenExportTargets(candidate, [...conditions, condition])
  ));
}

async function readCompilerOptions(root, warnings, inventoryPaths) {
  const defaults = {
    allowJs: true,
    resolveJsonModule: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  const candidates = [...inventoryPaths]
    .filter((candidate) => compilerProjectConfigName(path.basename(candidate)))
    .sort((left, right) => left.localeCompare(right));
  const cache = new Map();
  const loadedConfigs = [];
  const queued = new Set(candidates);
  const referenced = new Set();
  for (let index = 0; index < candidates.length; index++) {
    const configPath = candidates[index];
    const loaded = await loadCompilerConfig(
      root,
      configPath,
      warnings,
      inventoryPaths,
      new Set(),
      0,
      cache,
    );
    const relativePath = toRelative(root, configPath);
    for (const reference of loaded?.references ?? []) {
      const referencedPath = await referencedConfigPath(reference, inventoryPaths);
      if (!referencedPath) {
        warnings.push({
          code: "config-reference-skipped",
          path: relativePath,
          message: `Referenced TypeScript project was missing or outside the bounded repository inventory: ${reference}`,
        });
        loaded.complete = false;
        continue;
      }
      if (!queued.has(referencedPath)) {
        queued.add(referencedPath);
        candidates.push(referencedPath);
      }
      referenced.add(referencedPath);
    }
    loadedConfigs.push(loaded
      ? {
        ...loaded,
        options: effectiveCompilerOptions(loaded.options),
        moduleResolutionProvenance: Object.hasOwn(loaded.options, "moduleResolution")
          ? "configured"
          : "typescript-default",
        aliasPatterns: Object.keys(loaded.options.paths ?? {}),
        configPath: relativePath,
        directory: path.posix.dirname(relativePath),
        fileSelection: loaded.fileSelection,
        status: loaded.complete ? "matched" : "invalid",
      }
      : {
        options: defaults,
        moduleResolutionProvenance: "scanner-default",
        aliasPatterns: [],
        pathsBasePath: path.dirname(configPath),
        configPath: relativePath,
        directory: path.posix.dirname(relativePath),
        fileSelection: null,
        status: "invalid",
        complete: false,
        inheritedConfigPaths: [],
      });
  }
  const configs = loadedConfigs.filter((config) => {
    const conventionalName = ["tsconfig.json", "jsconfig.json"]
      .includes(path.posix.basename(config.configPath).toLowerCase());
    const explicitlyReferenced = referenced.has(path.resolve(root, ...config.configPath.split("/")));
    // Named projects such as tsconfig.tests.json are commonly selected with
    // `tsc -p`. A compiler-options-only base file is inheritance input, not a
    // project that should claim every source file below its directory. Keep
    // referenced projects regardless of queue order, including invalid ones
    // whose uncertainty needs to remain visible.
    return conventionalName || explicitlyReferenced ||
      (config.status !== "invalid" && (config.fileSelectionDeclared || config.references?.length));
  });
  for (const config of configs) {
    config.projectReferenced = referenced.has(path.resolve(root, ...config.configPath.split("/")));
  }
  return {
    defaults,
    configs,
    hasProjectReferences: referenced.size > 0 || configs.some((config) => (config.references?.length ?? 0) > 0),
    contextCache: new Map(),
  };
}

function compilerProjectConfigName(name) {
  return /^(?:tsconfig|jsconfig)(?:\.[^/\\]+)?\.json$/i.test(name);
}

function effectiveCompilerOptions(options) {
  return {
    allowJs: true,
    resolveJsonModule: true,
    ...options,
    module: ts.getEmitModuleKind(options),
    moduleResolution: ts.getEmitModuleResolutionKind(options),
  };
}

async function loadCompilerConfig(root, configPath, warnings, inventoryPaths, visited, depth, cache) {
  if (cache.has(configPath)) return cache.get(configPath);
  const relativePath = toRelative(root, configPath);
  if (depth > MAX_CONFIG_DEPTH) {
    warnings.push({ code: "config-extends-skipped", path: relativePath, message: "Config inheritance exceeded the safe depth limit" });
    return null;
  }
  if (!isWithin(root, configPath)) {
    warnings.push({ code: "config-extends-skipped", path: relativePath, message: "Config inheritance outside the repository was skipped" });
    return null;
  }
  if (!inventoryPaths.has(configPath)) {
    warnings.push({ code: "config-extends-skipped", path: relativePath, message: "Config was outside the bounded repository inventory" });
    return null;
  }
  if (visited.has(configPath)) {
    warnings.push({ code: "config-error", path: relativePath, message: "Config inheritance contains a cycle" });
    return null;
  }

  let configStat;
  try {
    await assertNoSymlinks(root, configPath);
    configStat = await lstat(configPath);
  } catch (error) {
    warnings.push({ code: "config-error", path: relativePath, message: error.message });
    return null;
  }
  if (!configStat.isFile() || configStat.size > MAX_CONFIG_BYTES) {
    warnings.push({ code: "config-error", path: relativePath, message: "Config is not a regular file within the 256 KiB limit" });
    return null;
  }

  const text = await readFile(configPath, "utf8");
  let parsed;
  try {
    parsed = ts.parseConfigFileTextToJson(configPath, text);
  } catch {
    warnings.push({
      code: "config-error",
      path: relativePath,
      message: "Configuration could not be parsed by TypeScript",
    });
    return null;
  }
  if (parsed.error) {
    warnings.push({
      code: "config-error",
      path: relativePath,
      message: ts.flattenDiagnosticMessageText(parsed.error.messageText, " "),
    });
    return null;
  }

  const nextVisited = new Set(visited).add(configPath);
  let inheritedOptions = {};
  let inheritedPathsBasePath = null;
  let inheritedFileSelection = null;
  const inheritedFileSelectionFields = { files: false, include: false, exclude: false };
  let complete = true;
  const inheritedConfigPaths = [];
  const inheritedConfigs = Array.isArray(parsed.config.extends)
    ? parsed.config.extends
    : parsed.config.extends
      ? [parsed.config.extends]
      : [];
  for (const inherited of inheritedConfigs) {
    if (typeof inherited !== "string" || (!inherited.startsWith("./") && !inherited.startsWith("../"))) {
      warnings.push({
        code: "config-extends-skipped",
        path: relativePath,
        message: `Only repository-relative config inheritance is read; skipped ${String(inherited)}`,
      });
      complete = false;
      continue;
    }
    const unresolved = path.resolve(path.dirname(configPath), inherited);
    if (!isWithin(root, unresolved)) {
      warnings.push({
        code: "config-extends-skipped",
        path: relativePath,
        message: `Inherited config was outside the repository: ${inherited}`,
      });
      complete = false;
      continue;
    }
    const inheritedPath = await existingConfigPath(unresolved, inventoryPaths);
    if (!inheritedPath || !isWithin(root, inheritedPath)) {
      warnings.push({
        code: "config-extends-skipped",
        path: relativePath,
        message: `Inherited config was missing or outside the repository: ${inherited}`,
      });
      complete = false;
      continue;
    }
    const parent = await loadCompilerConfig(root, inheritedPath, warnings, inventoryPaths, nextVisited, depth + 1, cache);
    if (parent) {
      inheritedOptions = { ...inheritedOptions, ...parent.options };
      inheritedPathsBasePath = parent.pathsBasePath ?? inheritedPathsBasePath;
      const parentSelectionFields = parent.fileSelectionDeclaredFields ?? {
        files: parent.fileSelectionDeclared,
        include: parent.fileSelectionDeclared,
        exclude: parent.fileSelectionDeclared,
      };
      for (const field of ["files", "include", "exclude"]) {
        if (!parentSelectionFields[field]) continue;
        inheritedFileSelection ??= { files: null, include: null, exclude: [] };
        inheritedFileSelection[field] = parent.fileSelection[field];
        inheritedFileSelectionFields[field] = true;
      }
      inheritedConfigPaths.push(toRelative(root, inheritedPath), ...parent.inheritedConfigPaths);
      complete &&= parent.complete;
    } else {
      complete = false;
    }
  }

  const converted = ts.convertCompilerOptionsFromJson(
    parsed.config.compilerOptions ?? {},
    path.dirname(configPath),
    configPath,
  );
  for (const error of converted.errors) {
    complete = false;
    warnings.push({
      code: "config-error",
      path: relativePath,
      message: ts.flattenDiagnosticMessageText(error.messageText, " "),
    });
  }
  const options = { ...inheritedOptions, ...converted.options };
  const declaresPaths = Object.hasOwn(parsed.config.compilerOptions ?? {}, "paths");
  const fileSelectionDeclaredFields = Object.fromEntries(
    ["files", "include", "exclude"].map((field) => [
      field,
      Object.hasOwn(parsed.config, field) || inheritedFileSelectionFields[field],
    ]),
  );
  const references = Array.isArray(parsed.config.references)
    ? parsed.config.references
      .map((reference) => typeof reference?.path === "string"
        ? path.resolve(path.dirname(configPath), reference.path)
        : null)
      .filter(Boolean)
    : [];
  const fileSelection = compilerFileSelection(
    parsed.config,
    path.dirname(configPath),
    root,
    inheritedFileSelection,
  );
  const loaded = {
    options,
    complete,
    references,
    solutionOnly: fileSelection.files?.length === 0
      && fileSelection.include === null
      && references.length > 0,
    fileSelection,
    fileSelectionDeclared: Object.values(fileSelectionDeclaredFields).some(Boolean),
    fileSelectionDeclaredFields,
    inheritedConfigPaths: [...new Set(inheritedConfigPaths)],
    pathsBasePath: options.baseUrl
      ?? (declaresPaths ? path.dirname(configPath) : inheritedPathsBasePath),
  };
  cache.set(configPath, loaded);
  return loaded;
}

async function referencedConfigPath(unresolved, inventoryPaths) {
  for (const candidate of [unresolved, `${unresolved}.json`, path.join(unresolved, "tsconfig.json")]) {
    if (!inventoryPaths.has(candidate)) continue;
    try {
      const candidateStat = await lstat(candidate);
      if (candidateStat.isFile() && !candidateStat.isSymbolicLink()) return candidate;
    } catch (error) {
      if (error.code !== "ENOENT") return null;
    }
  }
  return null;
}

function compilerFileSelection(config, configDirectory, root, inherited = null) {
  const ownFiles = Array.isArray(config.files)
    ? config.files.filter((entry) => typeof entry === "string").map((entry) => toRelative(root, path.resolve(configDirectory, entry)))
    : null;
  const ownInclude = Array.isArray(config.include)
    ? config.include.filter((entry) => typeof entry === "string").map((entry) => configPattern(root, configDirectory, entry))
    : null;
  const ownExclude = Array.isArray(config.exclude)
    ? config.exclude.filter((entry) => typeof entry === "string").map((entry) => configPattern(root, configDirectory, entry))
    : null;
  return {
    files: Object.hasOwn(config, "files") ? ownFiles ?? [] : inherited?.files ?? null,
    include: Object.hasOwn(config, "include") ? ownInclude ?? [] : inherited?.include ?? null,
    exclude: Object.hasOwn(config, "exclude") ? ownExclude ?? [] : inherited?.exclude ?? [],
  };
}

function configPattern(root, configDirectory, pattern) {
  const absolute = path.resolve(configDirectory, pattern);
  const relative = toRelative(root, absolute);
  const normalized = relative.replace(/\/$/, "");
  return /[*?{}[\]]/.test(normalized) || path.posix.extname(normalized)
    ? normalized
    : `${normalized}/**/*`;
}

async function existingConfigPath(unresolved, inventoryPaths) {
  for (const candidate of [unresolved, `${unresolved}.json`]) {
    if (!inventoryPaths.has(candidate)) continue;
    try {
      const candidateStat = await lstat(candidate);
      if (candidateStat.isFile() && !candidateStat.isSymbolicLink()) return candidate;
    } catch (error) {
      if (error.code !== "ENOENT") return null;
    }
  }
  return null;
}

function compilerContextForFile(filePath, configIndex) {
  const cached = configIndex.contextCache.get(filePath);
  if (cached) return cached;
  const ownership = configIndex.configs
    .map((config) => ({ config, strength: configOwnershipStrength(config, filePath) }))
    .filter((candidate) => candidate.strength > 0);
  let eligible = ownership.map((candidate) => candidate.config);
  if (configIndex.hasProjectReferences) {
    const strongest = Math.max(0, ...ownership.map((candidate) => candidate.strength));
    eligible = ownership
      .filter((candidate) => candidate.strength === strongest)
      .map((candidate) => candidate.config);
    if (eligible.length) {
      const nearestDepth = Math.max(...eligible.map((config) => configDirectoryDepthForFile(config, filePath)));
      eligible = eligible.filter((config) => configDirectoryDepthForFile(config, filePath) === nearestDepth);
    }
  }
  if (eligible.length > 1 && configIndex.hasProjectReferences) {
    const context = ambiguousCompilerContext(eligible, configIndex.defaults);
    configIndex.contextCache.set(filePath, context);
    return context;
  }
  eligible.sort((left, right) => {
    const directoryDepth = (directory) => directory === "." ? 0 : directory.split("/").length;
    const depth = directoryDepth(right.directory) - directoryDepth(left.directory);
    if (depth !== 0) return depth;
    if (left.projectReferenced !== right.projectReferenced) return left.projectReferenced ? -1 : 1;
    const leftType = path.posix.basename(left.configPath) === "tsconfig.json" ? 0 : 1;
    const rightType = path.posix.basename(right.configPath) === "tsconfig.json" ? 0 : 1;
    return leftType - rightType;
  });
  const config = eligible[0] ?? null;
  if (!config) {
    const excludedProjectPaths = nearbyExcludedProjectPaths(filePath, configIndex);
    const context = {
      status: "missing",
      complete: false,
      path: null,
      inheritedConfigPaths: [],
      reason: excludedProjectPaths.length
        ? "file-excluded-from-project"
        : configIndex.configs.length
          ? "no-nearby-project"
          : "no-project-config",
      ...(excludedProjectPaths.length ? { excludedProjectPaths } : {}),
      config: {
        options: configIndex.defaults,
        moduleResolutionProvenance: "scanner-default",
        aliasPatterns: [],
        pathsBasePath: null,
      },
    };
    configIndex.contextCache.set(filePath, context);
    return context;
  }
  const context = {
    status: config.status,
    complete: config.complete,
    path: config.configPath,
    inheritedConfigPaths: config.inheritedConfigPaths,
    config,
  };
  configIndex.contextCache.set(filePath, context);
  return context;
}

function nearbyExcludedProjectPaths(filePath, configIndex) {
  const candidates = configIndex.configs
    .filter((config) => (
      !config.solutionOnly
      && configDirectoryDepthForFile(config, filePath) >= 0
      && configOwnershipStrength(config, filePath) === 0
    ));
  if (!candidates.length) return [];
  const nearestDepth = Math.max(...candidates.map((config) => (
    configDirectoryDepthForFile(config, filePath)
  )));
  return candidates
    .filter((config) => configDirectoryDepthForFile(config, filePath) === nearestDepth)
    .map((config) => config.configPath)
    .sort();
}

function configOwnershipStrength(config, filePath) {
  const selection = config.fileSelection;
  if (!selection) {
    return config.directory === "." || filePath.startsWith(`${config.directory}/`) ? 1 : 0;
  }
  if (selection.files?.includes(filePath)) return 3;
  if (selection.include === null) {
    if (selection.files !== null) return 0;
    const underDirectory = config.directory === "." || filePath.startsWith(`${config.directory}/`);
    return underDirectory && !matchesAnyConfigPattern(selection.exclude, filePath) ? 1 : 0;
  }
  const included = matchesAnyConfigPattern(selection.include, filePath);
  return included && !matchesAnyConfigPattern(selection.exclude, filePath) ? 2 : 0;
}

function matchesAnyConfigPattern(patterns, filePath) {
  let matchers = configPatternMatcherCache.get(patterns);
  if (!matchers) {
    matchers = patterns.map((pattern) => picomatch(pattern, { dot: true }));
    configPatternMatcherCache.set(patterns, matchers);
  }
  return matchers.some((matcher) => matcher(filePath));
}

function configDirectoryDepthForFile(config, filePath) {
  if (config.directory === ".") return 0;
  return filePath.startsWith(`${config.directory}/`) ? config.directory.split("/").length : -1;
}

function ambiguousCompilerContext(configs, defaults) {
  const candidatePaths = configs.map((config) => config.configPath).sort();
  return {
    status: "ambiguous",
    complete: false,
    path: null,
    candidatePaths,
    inheritedConfigPaths: [],
    config: {
      options: defaults,
      moduleResolutionProvenance: "scanner-default",
      aliasPatterns: [],
      pathsBasePath: null,
    },
  };
}

function serializableConfigContext(context) {
  return {
    status: context.status,
    complete: context.complete,
    path: context.path,
    inheritedConfigPaths: context.inheritedConfigPaths,
    ...(context.reason ? { reason: context.reason } : {}),
    ...(context.excludedProjectPaths ? { excludedProjectPaths: context.excludedProjectPaths } : {}),
    ...(context.candidatePaths ? { candidatePaths: context.candidatePaths } : {}),
  };
}

function addMissingConfigWarning(edges, warnings) {
  const files = new Map();
  for (const edge of edges) {
    if (edge.resolutionKind !== "missing-config" || files.has(edge.from)) continue;
    files.set(edge.from, edge.configContext);
  }
  if (!files.size) return;

  const countByReason = (reason) => [...files.values()]
    .filter((context) => context.reason === reason).length;
  const excluded = countByReason("file-excluded-from-project");
  const noNearby = countByReason("no-nearby-project");
  const noProject = countByReason("no-project-config");
  const total = files.size;
  const details = [];
  if (excluded) {
    details.push(`${excluded} ${excluded === 1 ? "is" : "are"} outside a nearby project's files/include/exclude selection`);
  }
  if (noNearby) {
    details.push(`${noNearby} ${noNearby === 1 ? "has" : "have"} no nearby project`);
  }
  if (noProject) {
    details.push(`${noProject} ${noProject === 1 ? "has" : "have"} no discovered project configuration`);
  }
  warnings.push({
    code: "config-context-missing",
    message: `${total} analyzed source ${total === 1 ? "file contains a bare import" : "files contain bare imports"} `
      + `that cannot be classified without compiler-project ownership. ${details.join("; ")}. `
      + "Cthru leaves the target unresolved; add the file to the intended tsconfig/jsconfig or create a dedicated project before classifying it.",
  });
}

function extractDeclarations(sourceFile, filePath) {
  const symbols = [];
  // Record candidates during the existing traversal. Build diagrams only on demand.
  const diagramKinds = new Set();
  const exports = new Set();
  const occurrences = new Map();
  const coalescedOverloads = new Set();

  const stateTransitionCandidate = stateSourceFilter(sourceFile);

  function addSymbol(node, name, kind, parentId, inputs = [], output = "", parameterNodes = [], annotation = null) {
    const occurrenceKey = JSON.stringify([parentId, kind, name]);
    const occurrence = (occurrences.get(occurrenceKey) ?? 0) + 1;
    occurrences.set(occurrenceKey, occurrence);
    // The parent already contains the complete path. Escape only the name so
    // ordinary names retain their persisted IDs and delimiters remain unambiguous.
    const segment = name.replace(/[%:#]/g, encodeURIComponent);
    const id = parentId ? `${parentId}:${kind}:${segment}:${occurrence}` : `${filePath}#${kind}:${segment}:${occurrence}`;
    const annotatedParams = annotation && ts.isFunctionTypeNode(annotation)
      ? annotation.parameters.filter(parameter => parameter.name.getText(sourceFile) !== "this") : [];
    const firstValueParam = parameterNodes[0]?.name.getText(sourceFile) === "this" ? 1 : 0;
    const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    symbols.push({
      id,
      name,
      kind,
      signature: signatureFor(node, name, inputs, output),
      inputs,
      ...(annotation ? { declaredCallableType: annotation.getText(sourceFile) } : {}),
      parameters: parameterNodes.map((parameter, index) => {
        const declared = annotatedParams[index - firstValueParam];
        const corresponding = Boolean(parameter.dotDotDotToken) === Boolean(declared?.dotDotDotToken) ? declared : null;
        return {
          name: parameter.name.getText(sourceFile),
          type: parameter.type?.getText(sourceFile) ?? corresponding?.type?.getText(sourceFile) ?? null,
          optional: Boolean(parameter.questionToken || parameter.initializer || corresponding?.questionToken),
          rest: Boolean(parameter.dotDotDotToken),
          default: parameter.initializer?.getText(sourceFile) ?? null,
        };
      }),
      output,
      doc: documentationFor(node),
      line: start,
      endLine: end,
      ...(parentId ? { parentId } : {}),
    });
    return id;
  }

  function visit(node, parentId) {
    if (node.parent === sourceFile && (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)))
      diagramKinds.add("class");
    if (ts.isSwitchStatement(node) && parentId && !diagramKinds.has("state") && stateTransitionCandidate(node))
      diagramKinds.add("state");
    if (ts.isFunctionLike(node) && node.body &&
        (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
         ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent) ||
         ts.isPropertyDeclaration(node.parent) || ts.isExportAssignment(node.parent)))
      diagramKinds.add("activity");
    let nextParent = parentId;
    const defaultDeclaration = node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(node) && (node.name || defaultDeclaration)) {
      const inputs = node.parameters.map((parameter) => parameter.getText(sourceFile));
      const name = node.name?.text ?? "default";
      const siblings = node.name && "statements" in node.parent
        ? node.parent.statements.filter((candidate) =>
          ts.isFunctionDeclaration(candidate) && candidate.name?.text === name
        )
        : [node];
      const implementation = siblings.find((candidate) => candidate.body);
      const representative = implementation ?? siblings[0];
      const overloadKey = siblings.length > 1 ? `${parentId ?? ""}:${name}` : null;
      if (node === representative && (!overloadKey || !coalescedOverloads.has(overloadKey))) {
        if (overloadKey) coalescedOverloads.add(overloadKey);
        nextParent = addSymbol(
          node,
          name,
          "function",
          parentId,
          inputs,
          node.type?.getText(sourceFile) ?? "inferred",
          node.parameters,
        );
        const overloads = siblings.filter((candidate) => candidate !== node).map((candidate) => ({
          legacyId: `${symbols.at(-1).id.replace(/:\d+$/, "")}:${siblings.indexOf(candidate) + 1}`,
          signature: signatureFor(
            candidate,
            name,
            candidate.parameters.map((parameter) => parameter.getText(sourceFile)),
            candidate.type?.getText(sourceFile) ?? "inferred",
          ),
          line: sourceFile.getLineAndCharacterOfPosition(candidate.getStart(sourceFile)).line + 1,
          endLine: sourceFile.getLineAndCharacterOfPosition(candidate.getEnd()).line + 1,
        }));
        if (overloads.length) {
          symbols.at(-1).overloads = overloads;
          symbols.at(-1).aliases = siblings
            .map((candidate, index) => `${symbols.at(-1).id.replace(/:\d+$/, "")}:${index + 1}`)
            .filter((id) => id !== symbols.at(-1).id);
        }
      }
    } else if (ts.isClassDeclaration(node) && (node.name || defaultDeclaration)) {
      const name = node.name?.text ?? "default";
      nextParent = addSymbol(node, name, "class", parentId, [], name);
    } else if (
      (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
      node.name
    ) {
      const inputs = node.parameters.map((parameter) => parameter.getText(sourceFile));
      nextParent = addSymbol(
        node,
        node.name.getText(sourceFile),
        ts.isMethodDeclaration(node) ? "method" : "accessor",
        parentId,
        inputs,
        node.type?.getText(sourceFile) ?? "inferred",
        node.parameters,
      );
    } else if (ts.isConstructorDeclaration(node)) {
      const inputs = node.parameters.map((parameter) => parameter.getText(sourceFile));
      nextParent = addSymbol(node, "constructor", "constructor", parentId, inputs, "instance", node.parameters);
    } else if ((ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
      || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node) || ts.isExportAssignment(node)) {
      const value = ts.isExportAssignment(node) ? node.expression : node.initializer;
      if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) {
        const name = ts.isExportAssignment(node) ? (node.isExportEquals ? "export=" : "default") : node.name.getText(sourceFile);
        let annotation = node.type;
        while (annotation && ts.isParenthesizedTypeNode(annotation)) annotation = annotation.type;
        const declaredReturn = value.type ?? (annotation && ts.isFunctionTypeNode(annotation) ? annotation.type : null);
        nextParent = addSymbol(
          node, name, ts.isArrowFunction(value) ? "arrow" : "function", parentId,
          value.parameters.map((parameter) => parameter.getText(sourceFile)),
          declaredReturn?.getText(sourceFile) ?? "inferred", value.parameters, annotation,
        );
      }
    } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const name = handlerName(node);
      if (name) {
        nextParent = addSymbol(
          node,
          name,
          "handler",
          parentId,
          node.parameters.map((parameter) => parameter.getText(sourceFile)),
          node.type?.getText(sourceFile) ?? "inferred",
          node.parameters,
        );
        if (node.body) diagramKinds.add("activity");
      }
    }

    if (
      hasExportModifier(node) &&
      !node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) &&
      "name" in node &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      exports.add(node.name.text);
    }
    ts.forEachChild(node, (child) => visit(child, nextParent));
  }

  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) {
        exports.add(statement.moduleSpecifier ? `* from ${literalText(statement.moduleSpecifier)}` : "*");
      } else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) exports.add(element.name.text);
      } else if (ts.isNamespaceExport(statement.exportClause)) {
        exports.add(statement.exportClause.name.text);
      }
    } else if (ts.isExportAssignment(statement)) {
      exports.add("default");
    } else if (hasExportModifier(statement)) {
      const defaultExport = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
      if (defaultExport) {
        exports.add("default");
      }
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          for (const name of bindingNames(declaration.name)) exports.add(name);
        }
      } else if (!defaultExport && "name" in statement && statement.name && ts.isIdentifier(statement.name)) {
        exports.add(statement.name.text);
      }
    }
    visit(statement, undefined);
  }
  return { symbols, diagramKinds: [...diagramKinds], exports: [...exports].sort(), exportRecords: collectExportRecords(sourceFile) };
}

function collectExportRecords(sourceFile) {
  const records = [];
  const line = (node) => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement)) {
      const source = statement.moduleSpecifier ? literalText(statement.moduleSpecifier) ?? null : null;
      if (!statement.exportClause) {
        records.push({
          name: "*",
          localName: "*",
          typeOnly: Boolean(statement.isTypeOnly),
          line: line(statement),
          source,
        });
      } else if (ts.isNamespaceExport(statement.exportClause)) {
        records.push({
          name: statement.exportClause.name.text,
          localName: "*",
          typeOnly: Boolean(statement.isTypeOnly),
          line: line(statement.exportClause),
          source,
        });
      } else {
        for (const element of statement.exportClause.elements) {
          records.push({
            name: element.name.text,
            localName: element.propertyName?.text ?? element.name.text,
            typeOnly: Boolean(statement.isTypeOnly || element.isTypeOnly),
            line: line(element),
            source,
          });
        }
      }
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      records.push({
        name: statement.isExportEquals ? "export=" : "default",
        localName: ts.isIdentifier(statement.expression) ? statement.expression.text : null,
        typeOnly: false,
        line: line(statement),
        source: null,
      });
      continue;
    }
    if (!hasExportModifier(statement)) continue;

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of bindingNames(declaration.name)) {
          records.push({
            name,
            localName: name,
            typeOnly: false,
            line: line(declaration),
            source: null,
          });
        }
      }
      continue;
    }

    const defaultExport = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    const localName = "name" in statement && statement.name && ts.isIdentifier(statement.name)
      ? statement.name.text
      : null;
    const typeOnly = ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);
    if (defaultExport) {
      records.push({ name: "default", localName, typeOnly, line: line(statement), source: null });
    } else if (localName) {
      records.push({ name: localName, localName, typeOnly, line: line(statement), source: null });
    }
  }
  return records;
}

function extractReferences(sourceFile, compilerContext) {
  const references = [];
  const declarationFile = sourceFile.isDeclarationFile;
  const nonVerbatimLoads = analyzeNonVerbatimImportLoads(sourceFile, compilerContext);
  const {
    entryFactories,
    urlNames,
    fileURLToPathNames,
    pathToFileURLNames,
    factoryVisible,
    loaderBindingAt,
  } = collectLoaderBindings(sourceFile);
  const add = (
    node,
    specifier,
    kind,
    typeOnly,
    bindings = [],
    {
      computed = false,
      moduleLoad = "runtime",
      moduleLoadReason = "runtime-syntax",
      synthetic = false,
      resolutionFrom,
      resolutionMode,
      resolutionUnavailableReason,
    } = {},
  ) => {
    if (typeof specifier !== "string") return;
    references.push({
      specifier,
      kind,
      typeOnly,
      bindings,
      computed,
      moduleLoad,
      moduleLoadReason,
      synthetic,
      ...(resolutionFrom ? { resolutionFrom } : {}),
      ...(resolutionMode ? { resolutionMode } : {}),
      ...(resolutionUnavailableReason ? { resolutionUnavailableReason } : {}),
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    });
  };
  const addTypeReferenceAt = (position, specifier, reason) => {
    if (typeof specifier !== "string" || !specifier) return;
    const line = sourceFile.getLineAndCharacterOfPosition(Math.max(0, position)).line + 1;
    if (references.some((reference) =>
      reference.specifier === specifier && reference.typeOnly && reference.line === line
    )) return;
    references.push({
      specifier,
      kind: "import",
      typeOnly: true,
      bindings: [],
      computed: false,
      moduleLoad: "erased",
      moduleLoadReason: reason,
      synthetic: true,
      line,
    });
  };

  const visitedJsDoc = new Set();
  const visitJsDoc = (node) => {
    if (!node || visitedJsDoc.has(node)) return;
    visitedJsDoc.add(node);
    if (ts.isJSDocImportTag(node)) {
      addTypeReferenceAt(node.getStart(sourceFile), literalText(node.moduleSpecifier), "jsdoc-import-tag");
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      addTypeReferenceAt(node.getStart(sourceFile), literalText(node.argument.literal), "jsdoc-import-type");
    }
    ts.forEachChild(node, visitJsDoc);
  };

  function visit(node) {
    for (const block of ts.getJSDocCommentsAndTags(node)) visitJsDoc(block);
    if (ts.isImportDeclaration(node)) {
      const specifier = literalText(node.moduleSpecifier);
      const groups = importBindingGroups(node.importClause);
      if (declarationFile) {
        add(node, specifier, "import", true, groups.flatMap((group) => group.bindings), {
          moduleLoad: "erased",
          moduleLoadReason: "declaration-file",
        });
      } else {
        const behavior = staticImportModuleLoad(node, sourceFile, compilerContext, nonVerbatimLoads);
        const valueGroup = groups.find((group) => !group.typeOnly);
        if (!groups.length) {
          add(node, specifier, "import", false, [], behavior);
        } else {
          for (const group of groups) {
            add(node, specifier, "import", group.typeOnly, group.bindings, group.typeOnly
              ? { moduleLoad: "erased", moduleLoadReason: "explicit-type-binding" }
              : behavior);
          }
        }
        if (groups.length && !valueGroup && behavior.moduleLoad !== "erased" && !node.importClause?.isTypeOnly) {
          add(node, specifier, "import", false, [], {
            ...behavior,
            moduleLoadReason: behavior.moduleLoad === "runtime"
              ? "verbatim-inline-type-side-effect"
              : "inline-type-side-effect-uncertain",
            synthetic: true,
          });
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const behavior = importEqualsModuleLoad(node, sourceFile, compilerContext, nonVerbatimLoads);
      add(
        node,
        literalText(node.moduleReference.expression),
        "require",
        declarationFile || Boolean(node.isTypeOnly),
        [{ name: node.name.text, typeOnly: Boolean(node.isTypeOnly), explicitTypeOnly: Boolean(node.isTypeOnly) }],
        behavior,
      );
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const elements = node.exportClause && ts.isNamedExports(node.exportClause)
        ? node.exportClause.elements
        : [];
      if (declarationFile || node.isTypeOnly) {
        add(
          node,
          literalText(node.moduleSpecifier),
          "reexport",
          true,
          elements.map((element) => ({
            name: element.name.text,
            ...(element.propertyName && {
              imported: element.propertyName.text,
              exported: element.name.text,
            }),
            typeOnly: true,
            explicitTypeOnly: true,
          })),
          {
            moduleLoad: "erased",
            moduleLoadReason: declarationFile ? "declaration-file" : "explicit-type-only",
          },
        );
      } else if (!elements.length) {
        const emptyNamedExport = node.exportClause && ts.isNamedExports(node.exportClause);
        add(
          node,
          literalText(node.moduleSpecifier),
          "reexport",
          false,
          [],
          emptyNamedExport
            ? inlineTypeReexportModuleLoad(compilerContext)
            : { moduleLoad: "runtime", moduleLoadReason: "reexport-runtime" },
        );
      } else {
        const typeBindings = elements.filter((element) => element.isTypeOnly).map((element) => ({
          name: element.name.text,
          ...(element.propertyName && {
            imported: element.propertyName.text,
            exported: element.name.text,
          }),
          typeOnly: true,
          explicitTypeOnly: true,
        }));
        const valueBindings = elements.filter((element) => !element.isTypeOnly).map((element) => ({
          name: element.name.text,
          ...(element.propertyName && {
            imported: element.propertyName.text,
            exported: element.name.text,
          }),
          typeOnly: false,
          explicitTypeOnly: false,
        }));
        if (valueBindings.length) {
          add(
            node,
            literalText(node.moduleSpecifier),
            "reexport",
            false,
            valueBindings,
            namedReexportModuleLoad(sourceFile, compilerContext),
          );
        }
        if (typeBindings.length) add(node, literalText(node.moduleSpecifier), "reexport", true, typeBindings, {
          moduleLoad: "erased",
          moduleLoadReason: "explicit-type-binding",
        });
        if (!valueBindings.length) {
          const behavior = inlineTypeReexportModuleLoad(compilerContext);
          if (behavior.moduleLoad !== "erased") {
            add(node, literalText(node.moduleSpecifier), "reexport", false, [], {
              ...behavior,
              synthetic: true,
            });
          }
        }
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node, literalText(node.argument.literal), "import", true, [], {
        moduleLoad: "erased",
        moduleLoadReason: "import-type-query",
      });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const literal = literalText(node.arguments[0]);
      const requireResolve = createRequireResolveExpression(
        node.arguments[0],
        pathToFileURLNames,
        factoryVisible,
        loaderBindingAt,
      );
      const relativeUrl = moduleRelativeUrlExpression(node.arguments[0], urlNames, factoryVisible);
      const urlLiteral = relativeUrl ? literalText(relativeUrl.arguments[0]) : undefined;
      const moduleRelativeLiteral = isSafeModuleRelativeSpecifier(urlLiteral) ? urlLiteral : undefined;
      const specifier = literal ?? requireResolve?.literal ?? moduleRelativeLiteral;
      add(node, specifier ?? node.arguments[0].getText(sourceFile), "dynamic", declarationFile, [], {
        computed: specifier === undefined,
        moduleLoad: declarationFile ? "erased" : "runtime",
        moduleLoadReason: declarationFile
          ? "declaration-file"
          : requireResolve
            ? "dynamic-import-create-require-resolve"
            : moduleRelativeLiteral
              ? "dynamic-import-url"
              : "dynamic-import",
        resolutionFrom: requireResolve?.loader.resolutionFrom,
        resolutionMode: requireResolve ? "require" : undefined,
        resolutionUnavailableReason: requireResolve?.loader.reason,
      });
    } else if (entryFactories.size && !declarationFile && (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
      ts.isIdentifier(node.expression) && entryFactories.has(node.expression.text) && node.arguments?.length &&
      factoryVisible(node, node.expression.text)) {
      const kind = entryFactories.get(node.expression.text);
      if (ts.isNewExpression(node) === (kind === "worker")) {
        const argument = ts.skipParentheses(node.arguments[0]);
        const directUrl = moduleRelativeUrlExpression(argument, urlNames, factoryVisible);
        const convertedUrl = fileURLToPathUrlExpression(
          argument,
          fileURLToPathNames,
          urlNames,
          factoryVisible,
        );
        const binding = ts.isIdentifier(argument) ? loaderBindingAt(argument, argument.text) : null;
        const savedUrl = binding?.entryUrl && binding.declaredAt <= argument.pos ? binding.entryUrl : null;
        const relativeUrl = directUrl || convertedUrl || savedUrl;
        const literal = relativeUrl ? literalText(relativeUrl.arguments[0]) : literalText(argument);
        add(node, literal ?? (ts.isIdentifier(argument) ? argument.text : "<computed entry>"), kind, false, [], {
          computed: literal === undefined,
          moduleLoadReason: relativeUrl ? "node-entry-url" : "node-entry-path",
        });
      }
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length >= 1) {
      const loader = loaderBindingAt(node, node.expression.text);
      if (loader && ["module", "uncertain-module"].includes(loader.kind)) {
        const literal = literalText(node.arguments[0]);
        add(node, literal ?? node.arguments[0].getText(sourceFile), "require", declarationFile, [], {
          computed: literal === undefined,
          moduleLoad: declarationFile ? "erased" : "runtime",
          moduleLoadReason: declarationFile
            ? "declaration-file"
            : loader.source === "create-require"
              ? "create-require-call"
              : "require-call",
          resolutionFrom: loader.resolutionFrom,
          resolutionMode: loader.source === "create-require" ? "require" : undefined,
          resolutionUnavailableReason: loader.reason,
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  // TypeScript exposes triple-slash path directives outside the ordinary AST
  // walk. They still affect the type dependency graph and must not disappear
  // behind a misleading "complete" resolution summary.
  for (const reference of sourceFile.referencedFiles ?? []) {
    addTypeReferenceAt(reference.pos, reference.fileName, "triple-slash-reference");
  }

  return references;
}

function isImportMetaUrl(base) {
  return ts.isPropertyAccessExpression(base) && base.name.text === "url" &&
    ts.isMetaProperty(base.expression) && base.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    base.expression.name.text === "meta";
}

function isModuleRelativeUrl(node, urlNames) {
  return ts.isNewExpression(node) && ts.isIdentifier(node.expression) && urlNames.has(node.expression.text) &&
    node.arguments?.length === 2 && isImportMetaUrl(ts.skipParentheses(node.arguments[1]));
}

function moduleRelativeUrlExpression(node, urlNames, factoryVisible) {
  const value = ts.skipParentheses(node);
  const candidate = ts.isPropertyAccessExpression(value) && value.name.text === "href"
    ? ts.skipParentheses(value.expression)
    : value;
  return isModuleRelativeUrl(candidate, urlNames)
    && factoryVisible(candidate, candidate.expression.text)
    ? candidate
    : null;
}

function fileURLToPathUrlExpression(node, fileURLToPathNames, urlNames, factoryVisible) {
  if (!node) return null;
  const value = ts.skipParentheses(node);
  if (!ts.isCallExpression(value) || value.questionDotToken || value.arguments.length !== 1 ||
      !ts.isIdentifier(value.expression) || !fileURLToPathNames.has(value.expression.text) ||
      !factoryVisible(value, value.expression.text)) return null;
  return moduleRelativeUrlExpression(value.arguments[0], urlNames, factoryVisible);
}

function isSafeModuleRelativeSpecifier(specifier) {
  return typeof specifier === "string"
    && (specifier.startsWith("./") || specifier.startsWith("../"))
    && !/[\\?#%]/.test(specifier);
}

function createRequireResolveExpression(node, pathToFileURLNames, factoryVisible, loaderBindingAt) {
  let candidate = ts.skipParentheses(node);
  let readsHref = false;
  if (ts.isPropertyAccessExpression(candidate) && candidate.name.text === "href") {
    readsHref = true;
    candidate = ts.skipParentheses(candidate.expression);
  }
  const wrapped = ts.isCallExpression(candidate) && ts.isIdentifier(candidate.expression)
    && pathToFileURLNames.has(candidate.expression.text)
    && factoryVisible(candidate, candidate.expression.text)
    && candidate.arguments.length === 1
    && !candidate.questionDotToken;
  if (wrapped) candidate = ts.skipParentheses(candidate.arguments[0]);
  else if (readsHref) return null;
  if (!ts.isCallExpression(candidate) || candidate.arguments.length !== 1
    || candidate.questionDotToken
    || !ts.isPropertyAccessExpression(candidate.expression)
    || candidate.expression.name.text !== "resolve"
    || candidate.expression.questionDotToken
    || !ts.isIdentifier(candidate.expression.expression)) return null;
  const loader = loaderBindingAt(candidate, candidate.expression.expression.text);
  if (loader?.source !== "create-require") return null;
  const literal = literalText(ts.skipParentheses(candidate.arguments[0]));
  // A builtin resolves to its name, not a filename. Wrapping it creates a
  // working-directory-dependent URL and cannot prove a builtin dependency.
  if (wrapped && BUILT_INS.has(literal)) return null;
  return { loader, literal };
}

function collectLoaderBindings(sourceFile) {
  const bindings = new Map();
  const entryFactories = new Map();
  const urlNames = new Set(["URL"]);
  const fileURLToPathNames = new Set();
  const pathToFileURLNames = new Set();
  const createRequireNames = new Set();
  const moduleNamespaces = new Set();
  const factoryImportBindings = new WeakSet();

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    const builtin = literalText(statement.moduleSpecifier)?.replace(/^node:/, "");
    if (!["module", "child_process", "worker_threads", "url"].includes(builtin)) continue;
    const named = statement.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) {
      for (const element of named.elements) {
        if (element.isTypeOnly) continue;
        const imported = element.propertyName?.text ?? element.name.text;
        if (builtin === "module" && imported === "createRequire") createRequireNames.add(element.name.text);
        else if (builtin === "child_process" && imported === "fork") entryFactories.set(element.name.text, "process");
        else if (builtin === "worker_threads" && imported === "Worker") entryFactories.set(element.name.text, "worker");
        else if (builtin === "url" && imported === "URL") urlNames.add(element.name.text);
        else if (builtin === "url" && imported === "fileURLToPath") fileURLToPathNames.add(element.name.text);
        else if (builtin === "url" && imported === "pathToFileURL") pathToFileURLNames.add(element.name.text);
        else continue;
        factoryImportBindings.add(element);
      }
    } else if (builtin === "module" && named && ts.isNamespaceImport(named)) {
      moduleNamespaces.add(named.name.text);
      factoryImportBindings.add(named);
    }
  }

  const loaderNames = new Set(["require"]);
  const add = (scope, name, binding) => {
    if (!scope || !loaderNames.has(name)) return;
    const scoped = bindings.get(scope) ?? new Map();
    scoped.set(name, scoped.has(name) ? { kind: "local" } : binding);
    bindings.set(scope, scoped);
  };
  const variableScope = (node) => {
    if (ts.isCatchClause(node.parent)) return node.parent;
    const list = node.parent;
    const blockScoped = ts.isVariableDeclarationList(list) && Boolean(list.flags & ts.NodeFlags.BlockScoped);
    return enclosingBindingScope(list, blockScoped);
  };
  const factoryNames = new Set([
    ...createRequireNames,
    ...moduleNamespaces,
    ...entryFactories.keys(),
    ...urlNames,
    ...fileURLToPathNames,
    ...pathToFileURLNames,
  ]);
  const factoryShadows = new Map();
  const importClauseFor = (node) => ts.isImportSpecifier(node) ? node.parent.parent : node.parent;
  const addFactoryShadow = (scope, names) => {
    const matching = names.filter((name) => factoryNames.has(name));
    if (!scope || !matching.length) return;
    const existing = factoryShadows.get(scope) ?? new Set();
    for (const name of matching) existing.add(name);
    factoryShadows.set(scope, existing);
  };
  const factoryVisible = (node, name) => {
    for (let current = node.parent; current; current = current.parent) {
      if (factoryShadows.get(current)?.has(name)) return false;
    }
    return true;
  };
  const createRequireInitializer = (node) => {
    if (!node || !ts.isCallExpression(node)) return false;
    if (ts.isIdentifier(node.expression)) {
      return createRequireNames.has(node.expression.text)
        && factoryVisible(node, node.expression.text);
    }
    return ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === "createRequire"
      && ts.isIdentifier(node.expression.expression)
      && moduleNamespaces.has(node.expression.expression.text)
      && factoryVisible(node, node.expression.expression.text);
  };

  function collectFactoryShadows(node) {
    if (ts.isVariableDeclaration(node)) {
      // Index only possible loaders. Check their scope again once all
      // declarations, including later shadows, have been collected.
      if (ts.isIdentifier(node.name) && (createRequireInitializer(node.initializer) ||
          (entryFactories.size && fileURLToPathNames.size &&
            fileURLToPathUrlExpression(node.initializer, fileURLToPathNames, urlNames, factoryVisible))))
        loaderNames.add(node.name.text);
      addFactoryShadow(variableScope(node), bindingNames(node.name));
    } else if (ts.isParameter(node)) {
      addFactoryShadow(node.parent, bindingNames(node.name));
    } else if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))
      && node.name
    ) {
      addFactoryShadow(enclosingBindingScope(node, true), [node.name.text]);
    } else if (
      (ts.isFunctionExpression(node) || ts.isClassExpression(node))
      && node.name
    ) {
      addFactoryShadow(node, [node.name.text]);
    } else if (ts.isImportClause(node) && !node.isTypeOnly && node.name) {
      addFactoryShadow(sourceFile, [node.name.text]);
    } else if (ts.isImportSpecifier(node) && !node.isTypeOnly
      && !importClauseFor(node).isTypeOnly && !factoryImportBindings.has(node)) {
      addFactoryShadow(sourceFile, [node.name.text]);
    } else if (ts.isNamespaceImport(node)
      && !importClauseFor(node).isTypeOnly && !factoryImportBindings.has(node)) {
      addFactoryShadow(sourceFile, [node.name.text]);
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) {
      addFactoryShadow(enclosingBindingScope(node, true), [node.name.text]);
    }
    ts.forEachChild(node, collectFactoryShadows);
  }
  collectFactoryShadows(sourceFile);

  const sourcePath = path.posix.normalize(sourceFile.fileName.replaceAll("\\", "/"));
  const createRequireBase = (initializer) => {
    if (initializer.arguments.length !== 1) return null;
    const argument = ts.skipParentheses(initializer.arguments[0]);
    if (isImportMetaUrl(argument)) return sourcePath;
    const relativeUrl = moduleRelativeUrlExpression(argument, urlNames, factoryVisible);
    const literal = relativeUrl ? literalText(relativeUrl.arguments[0]) : undefined;
    if (!isSafeModuleRelativeSpecifier(literal) || /\/(?:\.{1,2})?$/.test(literal)) return null;
    const candidate = path.posix.normalize(path.posix.join(path.posix.dirname(sourcePath), literal));
    return !path.posix.isAbsolute(candidate) && candidate !== ".." && !candidate.startsWith("../")
      ? candidate
      : null;
  };

  function visit(node) {
    if (ts.isVariableDeclaration(node)) {
      const scope = variableScope(node);
      const initializer = ts.isIdentifier(node.name) && createRequireInitializer(node.initializer)
        ? node.initializer
        : null;
      const immutable = ts.isVariableDeclarationList(node.parent)
        && Boolean(node.parent.flags & ts.NodeFlags.Const);
      const resolutionFrom = initializer && immutable ? createRequireBase(initializer) : null;
      const entryUrl = immutable && ts.isIdentifier(node.name) && loaderNames.has(node.name.text)
        ? fileURLToPathUrlExpression(node.initializer, fileURLToPathNames, urlNames, factoryVisible) : null;
      const loader = !initializer
        ? { kind: "local" }
        : !immutable
          ? { kind: "uncertain-module", source: "create-require", reason: "create-require-binding-mutable" }
          : resolutionFrom
            ? { kind: "module", source: "create-require", resolutionFrom }
            : { kind: "uncertain-module", source: "create-require", reason: "create-require-base-unavailable" };
      if (entryUrl && isSafeModuleRelativeSpecifier(literalText(entryUrl.arguments[0]))) {
        loader.entryUrl = entryUrl;
        loader.declaredAt = node.end;
      }
      for (const name of bindingNames(node.name)) add(scope, name, loader);
    } else if (ts.isParameter(node)) {
      for (const name of bindingNames(node.name)) add(node.parent, name, { kind: "local" });
    } else if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))
      && node.name
    ) {
      add(enclosingBindingScope(node, true), node.name.text, { kind: "local" });
    } else if (
      (ts.isFunctionExpression(node) || ts.isClassExpression(node))
      && node.name
    ) {
      add(node, node.name.text, { kind: "local" });
    } else if (ts.isImportClause(node) && !node.isTypeOnly && node.name) {
      add(sourceFile, node.name.text, { kind: "local" });
    } else if (
      (ts.isImportSpecifier(node) || ts.isNamespaceImport(node))
      && !importClauseFor(node).isTypeOnly
      && (!ts.isImportSpecifier(node) || !node.isTypeOnly)
    ) {
      add(sourceFile, node.name.text, { kind: "local" });
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) {
      add(enclosingBindingScope(node, true), node.name.text, { kind: "local" });
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  const loaderBindingAt = (node, name) => {
    if (!loaderNames.has(name)) return null;
    for (let current = node.parent; current; current = current.parent) {
      const binding = bindings.get(current)?.get(name);
      if (binding) return binding;
    }
    return name === "require" ? { kind: "module", source: "commonjs-require" } : null;
  };
  return {
    entryFactories,
    urlNames,
    fileURLToPathNames,
    pathToFileURLNames,
    factoryVisible,
    loaderBindingAt,
  };
}

function enclosingBindingScope(node, blockScoped) {
  for (let current = node?.parent; current; current = current.parent) {
    if (ts.isSourceFile(current) || ts.isFunctionLike(current) ||
        ts.isClassStaticBlockDeclaration(current) || ts.isModuleBlock(current)) return current;
    if (blockScoped && (
      ts.isBlock(current)
      || ts.isCaseBlock(current)
      || ts.isCatchClause(current)
      || ts.isForStatement(current)
      || ts.isForInStatement(current)
      || ts.isForOfStatement(current)
    )) return current;
  }
  return null;
}

function staticImportModuleLoad(node, sourceFile, compilerContext, nonVerbatimLoads) {
  if (!node.importClause) return { moduleLoad: "runtime", moduleLoadReason: "side-effect-import" };
  if (node.importClause.isTypeOnly) return { moduleLoad: "erased", moduleLoadReason: "explicit-type-only" };
  if (sourceFile.scriptKind === ts.ScriptKind.JS || sourceFile.scriptKind === ts.ScriptKind.JSX) {
    return { moduleLoad: "runtime", moduleLoadReason: "javascript-import" };
  }
  return compilerControlledModuleLoad(
    compilerContext,
    nonVerbatimLoads.loads.get(moduleLoadNodeKey(node)),
  );
}

function importEqualsModuleLoad(node, sourceFile, compilerContext, nonVerbatimLoads) {
  if (sourceFile.isDeclarationFile) return { moduleLoad: "erased", moduleLoadReason: "declaration-file" };
  if (node.isTypeOnly) return { moduleLoad: "erased", moduleLoadReason: "explicit-type-only" };
  return compilerControlledModuleLoad(
    compilerContext,
    nonVerbatimLoads.loads.get(moduleLoadNodeKey(node)),
  );
}

function compilerControlledModuleLoad(compilerContext, nonVerbatimRuntime) {
  if (compilerContext.complete) {
    if (compilerContext.config.options.verbatimModuleSyntax === true) {
      return { moduleLoad: "runtime", moduleLoadReason: "verbatim-import-preserved" };
    }
    if (nonVerbatimRuntime === true) {
      return { moduleLoad: "runtime", moduleLoadReason: "value-reference-preserved" };
    }
    if (nonVerbatimRuntime === false) {
      return { moduleLoad: "erased", moduleLoadReason: "nonverbatim-import-elided" };
    }
    return { moduleLoad: "uncertain", moduleLoadReason: "emit-analysis-unavailable" };
  }
  if (nonVerbatimRuntime === true) {
    return { moduleLoad: "runtime", moduleLoadReason: "value-reference-preserved" };
  }
  return {
    moduleLoad: "uncertain",
    moduleLoadReason: compilerContext.status === "missing"
      ? "compiler-options-missing"
      : "compiler-options-incomplete",
  };
}

function namedReexportModuleLoad(sourceFile, compilerContext) {
  if (sourceFile.scriptKind === ts.ScriptKind.JS || sourceFile.scriptKind === ts.ScriptKind.JSX) {
    return { moduleLoad: "runtime", moduleLoadReason: "javascript-reexport" };
  }
  if (compilerContext.complete && compilerContext.config.options.verbatimModuleSyntax === true) {
    return { moduleLoad: "runtime", moduleLoadReason: "verbatim-reexport-preserved" };
  }
  return {
    moduleLoad: "uncertain",
    moduleLoadReason: compilerContext.complete
      ? "named-reexport-symbol-kind-unknown"
      : compilerContext.status === "missing"
        ? "compiler-options-missing"
        : "compiler-options-incomplete",
  };
}

function inlineTypeReexportModuleLoad(compilerContext) {
  if (!compilerContext.complete) {
    return {
      moduleLoad: "uncertain",
      moduleLoadReason: compilerContext.status === "missing"
        ? "compiler-options-missing"
        : "compiler-options-incomplete",
    };
  }
  return compilerContext.config.options.verbatimModuleSyntax === true
    ? { moduleLoad: "runtime", moduleLoadReason: "verbatim-inline-type-side-effect" }
    : { moduleLoad: "erased", moduleLoadReason: "nonverbatim-inline-type-elided" };
}

function analyzeNonVerbatimImportLoads(sourceFile, compilerContext) {
  const loads = new Map();
  if (
    sourceFile.isDeclarationFile
    || sourceFile.scriptKind === ts.ScriptKind.JS
    || sourceFile.scriptKind === ts.ScriptKind.JSX
    || (compilerContext.complete && compilerContext.config.options.verbatimModuleSyntax === true)
    || !sourceFile.statements.some((statement) => (
      (ts.isImportDeclaration(statement) && statement.importClause && !statement.importClause.isTypeOnly)
      || (ts.isImportEqualsDeclaration(statement) && !statement.isTypeOnly)
    ))
  ) {
    return { complete: true, loads };
  }
  try {
    const transformer = (context) => (root) => {
      const resolver = context.getEmitResolver();
      for (const statement of root.statements) {
        if (ts.isImportDeclaration(statement)) {
          const clause = statement.importClause;
          let runtime = !clause;
          if (clause?.isTypeOnly) runtime = false;
          else if (clause) {
            runtime = importAliasDeclarations(clause).some((declaration) => (
              resolver.isReferencedAliasDeclaration(declaration)
            ));
          }
          loads.set(moduleLoadNodeKey(statement), runtime);
        } else if (ts.isImportEqualsDeclaration(statement)) {
          loads.set(
            moduleLoadNodeKey(statement),
            !statement.isTypeOnly && resolver.isReferencedAliasDeclaration(statement),
          );
        }
      }
      // Only the resolver decisions above are consumed. Returning an empty
      // source file keeps the emit pipeline valid without transforming and
      // printing the repository source that transpileModule would discard.
      return ts.factory.updateSourceFile(root, []);
    };
    ts.transpileModule(sourceFile.text, {
      fileName: sourceFile.fileName,
      compilerOptions: {
        ...compilerContext.config.options,
        declaration: false,
        emitDeclarationOnly: false,
        inlineSourceMap: false,
        inlineSources: false,
        noEmit: false,
        sourceMap: false,
        verbatimModuleSyntax: false,
      },
      reportDiagnostics: false,
      transformers: { before: [transformer] },
    });
    return { complete: true, loads };
  } catch {
    return { complete: false, loads };
  }
}

function importAliasDeclarations(importClause) {
  const declarations = [];
  if (importClause.name) declarations.push(importClause);
  if (importClause.namedBindings) {
    if (ts.isNamespaceImport(importClause.namedBindings)) declarations.push(importClause.namedBindings);
    else declarations.push(...importClause.namedBindings.elements);
  }
  return declarations;
}

function moduleLoadNodeKey(node) {
  return `${node.pos}:${node.end}`;
}

function viteAssetQuerySourcePath(specifier, fromFile, root, knownFiles) {
  const queryIndex = specifier.indexOf("?");
  if (queryIndex <= 0) return null;
  const query = specifier.slice(queryIndex + 1);
  // Raw is a complete, valueless query parameter; values and lookalike names
  // must keep their existing unresolved classification.
  const raw = /(?:^|&)raw(?:&|$)/.test(query);
  if (!raw && query !== "url") return null;
  const candidate = path.posix.normalize(path.posix.join(
    path.posix.dirname(fromFile), specifier.slice(0, queryIndex),
  ));
  const file = knownFiles.get(candidate);
  if (!file || isSensitivePath(candidate, root)) return null;
  return raw || !file.supported ? candidate : null;
}

// A public export can identify a CSS file, but it cannot establish that the
// importer supports stylesheets. Keep both pieces of evidence on the edge.
function resolveStylesheet(file, reference, resolution, context, packages) {
  const {to: sourcePath, resolutionKind, association} = resolution;
  const options = context.config.options;
  const workspaceExport = resolutionKind === "workspace-export";
  const exactExport = workspaceExport && resolution.workspaceDeclaration?.declared &&
    resolution.conditionContext?.selectionCertain !== false &&
    path.posix.join(association.packagePath, association.exportTarget) === sourcePath;
  let loader;
  if (sourcePath.endsWith(".css") && (resolutionKind === "relative" || exactExport) && context.complete &&
      moduleResolutionName(options.moduleResolution) === "bundler" &&
      reference.kind === "import" && !reference.typeOnly && reference.moduleLoad === "runtime") {
    const importer = packageDetailsForFile(file, packages);
    const dependencies = importer.details?.dependencyDeclarations;
    const vite = declarationList(dependencies?.get("vite"));
    loader = stylesheetAssociation({
      file, sourcePath, workspaceExport, sideEffect:reference.moduleLoadReason === "side-effect-import",
      packagePath: importer.path, manifestPath: importer.details?.manifestPath,
      nextVersion: preferredDependencyDeclaration(dependencies?.get("next"))?.specifier,
      viteVersion: vite.length === 1 ? vite[0].specifier : undefined,
      configPath: context.path, types: options.types, plugins: options.plugins,
    });
  }
  const evidence = loader ?? {kind:"unsupported-asset", sourcePath};
  return {
    ...resolution,
    association: association ? {...association, stylesheet:evidence} : evidence,
    ...(loader ? {resolutionKind:"stylesheet"} : {
      to:null, status:"unresolved", reason:"unsupported-asset-reference",
      resolutionKind:workspaceExport ? "workspace-unresolved" :
        resolutionKind === "relative" ? "relative-unresolved" : "internal-unresolved",
    }),
  };
}

function resolveReference(
  specifier,
  fromFile,
  root,
  configIndex,
  knownFiles,
  packageDirectories,
  typeOnly = false,
  referenceKind = "import",
  configuredConditions = [],
  moduleLoad = "runtime",
  moduleLoadReason,
) {
  const compilerContext = compilerContextForFile(fromFile, configIndex);
  const configContext = serializableConfigContext(compilerContext);
  const dynamicUrl = moduleLoadReason === "dynamic-import-url";
  if (moduleLoadReason === "css-import") {
    const target = path.posix.join(path.posix.dirname(fromFile), specifier);
    if (knownFiles.has(target) && !isSensitivePath(target, root)) {
      return {to:target, status:"resolved", resolutionKind:"stylesheet",
        association:{kind:"css-import", sourcePath:target, transformVerified:false}};
    }
    return {to:null, status:"unresolved", resolutionKind:"relative-unresolved", reason:"relative-target-missing"};
  }
  if (dynamicUrl || referenceKind === "process" || referenceKind === "worker") {
    // An import.meta.url target names an exact file. TypeScript paths and
    // extension substitution do not apply. String paths depend on the caller's cwd.
    if (!dynamicUrl && moduleLoadReason !== "node-entry-url")
      return { to:null, status:"unresolved", resolutionKind:"internal-unresolved", configContext,
        reason:"node-entry-path" };
    const relative = specifier && !/^(?:[a-z][a-z\d+.-]*:|\/)|[\\?#%]/i.test(specifier);
    const candidate = path.posix.join(path.posix.dirname(fromFile), specifier);
    if (relative && knownFiles.get(candidate)?.supported && !isSensitivePath(candidate, root))
      return { to:candidate, status:"resolved", resolutionKind:dynamicUrl ? "module-relative-url" : "node-entry", configContext };
    return { to:null, status:"unresolved", resolutionKind:"relative-unresolved", configContext,
      reason:relative && !knownFiles.has(candidate) ? "relative-target-missing" :
        dynamicUrl ? "module-url-unavailable" : "node-entry-unavailable" };
  }
  if (BUILT_INS.has(specifier)) {
    return { to: null, status: "external", resolutionKind: "builtin", externalKind: "runtime-builtin", configContext };
  }

  if (specifier.startsWith(".")) {
    if (nodeEsmReferenceRequiresExplicitExtension(
      specifier,
      fromFile,
      compilerContext,
      packageDirectories,
      referenceKind,
    )) {
      return {
        to: null,
        status: "unresolved",
        resolutionKind: "relative-unresolved",
        configContext,
        reason: "node-esm-extension-required",
      };
    }
    const useConfiguredResolution = compilerContext.complete && moduleResolutionName(
      compilerContext.config.options.moduleResolution,
    ) === "bundler";
    const configuredResolution = useConfiguredResolution
      ? resolveConfiguredModule(
        specifier,
        fromFile,
        root,
        compilerContext,
        knownFiles,
        moduleLoad !== "erased",
      )
      : null;
    const explicitRuntimeFallback = useConfiguredResolution
      && moduleLoad !== "erased"
      && /\.(?:[cm]?js|jsx)$/i.test(specifier)
      ? resolveKnownFileDetails(
        specifier,
        fromFile,
        knownFiles,
        compilerContext.config.options.moduleSuffixes,
        true,
      )
      : null;
    const target = useConfiguredResolution
      ? configuredResolution ?? explicitRuntimeFallback
      : resolveKnownFileDetails(
        specifier,
        fromFile,
        knownFiles,
        compilerContext.config.options.moduleSuffixes,
        moduleLoad !== "erased",
      );
    if (target && knownFiles.get(target.path)?.language !== "stylesheet") {
      return {
        to: target.path,
        status: "resolved",
        resolutionKind: "relative",
        configContext,
        association: useConfiguredResolution && configuredResolution
          ? typescriptResolutionAssociation(target, compilerContext, root)
          : moduleSuffixAssociation(target, compilerContext),
      };
    }
    const typescriptTarget = !useConfiguredResolution && Array.isArray(compilerContext.config.options.rootDirs)
      ? resolveConfiguredModule(
        specifier,
        fromFile,
        root,
        compilerContext,
        knownFiles,
        moduleLoad !== "erased",
      )
      : null;
    if (typescriptTarget) {
      return {
        to: typescriptTarget.path,
        status: "resolved",
        resolutionKind: "typescript-config",
        configContext,
        association: typescriptResolutionAssociation(typescriptTarget, compilerContext, root),
      };
    }
    const outputAssociation = associateRelativeOutputWithSource(
      root,
      fromFile,
      specifier,
      configIndex,
      knownFiles,
      packageDirectories,
      moduleLoad !== "erased",
    );
    const exactRelativePath = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
    const exactUnsupportedAsset = knownFiles.get(exactRelativePath);
    const queryAssetPath = exactUnsupportedAsset
      ? null
      : viteAssetQuerySourcePath(specifier, fromFile, root, knownFiles);
    const unsupportedAssetPath = exactUnsupportedAsset && !exactUnsupportedAsset.supported
      ? exactRelativePath
      : queryAssetPath;
    if (!outputAssociation && unsupportedAssetPath) {
      if (!queryAssetPath && exactRelativePath.endsWith(".css") && moduleLoad !== "erased")
        return {to:exactRelativePath, status:"resolved", resolutionKind:"relative", configContext};
      return {
        to: null,
        status: "unresolved",
        resolutionKind: "relative-unresolved",
        configContext,
        reason: "unsupported-asset-reference",
        association: { kind: "unsupported-asset", sourcePath: unsupportedAssetPath },
      };
    }
    return outputAssociation
      ? { to: outputAssociation.sourcePath, status: "resolved", resolutionKind: "source-output", configContext, association: outputAssociation }
      : { to: null, status: "unresolved", resolutionKind: "relative-unresolved", configContext, reason: "relative-target-missing" };
  }

  const aliases = aliasCandidates(specifier, compilerContext.config, root);
  for (const base of aliases.candidates) {
    const candidate = resolveKnownBaseDetails(
      base,
      knownFiles,
      compilerContext.config.options.moduleSuffixes,
      moduleLoad !== "erased",
    );
    if (candidate) {
      return {
        to: candidate.path,
        status: "resolved",
        resolutionKind: "tsconfig-path",
        configContext,
        association: moduleSuffixAssociation(candidate, compilerContext),
      };
    }
  }
  if (specifier.startsWith("#")) {
    const packageImportResolution = resolvePackageImport(
      specifier,
      fromFile,
      root,
      configIndex,
      packageDirectories,
      knownFiles,
      typeOnly,
      referenceKind,
      configuredConditions,
      moduleLoad !== "erased",
    );
    if (packageImportResolution.reason !== "package-import-not-defined") {
      return { ...packageImportResolution, configContext };
    }
    if (!aliases.matched && !compilerContext.complete) {
      return {
        to: null,
        status: "unresolved",
        resolutionKind: compilerContext.status === "missing" ? "missing-config" : "config-incomplete",
        configContext,
        reason: compilerContext.status === "missing" ? "no-importer-config" : "importer-config-incomplete",
      };
    }
    if (!aliases.matched) return { ...packageImportResolution, configContext };
  }

  const compilerOptions = compilerContext.config.options;
  if (compilerOptions.baseUrl && !specifier.startsWith("/")) {
    const absolute = path.resolve(compilerOptions.baseUrl, specifier);
    if (isWithin(root, absolute)) {
      const base = toRelative(root, absolute);
      const candidate = nodeEsmReferenceRequiresExplicitExtension(
        specifier,
        fromFile,
        compilerContext,
        packageDirectories,
        referenceKind,
      )
        ? (knownFiles.has(base) ? { path: base, moduleSuffix: "" } : null)
        : resolveKnownBaseDetails(
          base,
          knownFiles,
          compilerContext.config.options.moduleSuffixes,
          moduleLoad !== "erased",
        );
      if (candidate) {
        return {
          to: candidate.path,
          status: "resolved",
          resolutionKind: "base-url",
          configContext,
          association: moduleSuffixAssociation(candidate, compilerContext),
        };
      }
    }
  }

  const moduleResolution = moduleResolutionName(compilerOptions.moduleResolution);
  if (moduleResolution === "classic") {
    const typescriptTarget = resolveConfiguredModule(
      specifier,
      fromFile,
      root,
      compilerContext,
      knownFiles,
      moduleLoad !== "erased",
    );
    if (typescriptTarget) {
      return {
        to: typescriptTarget.path,
        status: "resolved",
        resolutionKind: "typescript-config",
        configContext,
        association: typescriptResolutionAssociation(typescriptTarget, compilerContext, root),
      };
    }
  }

  const importer = packageDetailsForFile(fromFile, packageDirectories);
  const packageName = packageNameFromSpecifier(specifier);
  const declarations = declarationList(importer.details?.dependencyDeclarations?.get(packageName));
  const declarationCandidates = ancestorDependencyDeclarationCandidates(
    fromFile,
    packageName,
    packageDirectories,
    importer.path,
  );
  const declaration = preferredDependencyDeclaration(declarations);
  const workspaceResolution = resolveWorkspacePackage(
    specifier,
    fromFile,
    root,
    configIndex,
    packageDirectories,
    knownFiles,
    typeOnly,
    referenceKind,
    configuredConditions,
    moduleLoad !== "erased",
  );
  if (workspaceResolution) return {
    ...workspaceResolution,
    configContext,
    ...(declaration ? { dependencyDeclaration: { packageName, ...declaration } } : {}),
    dependencyDeclarations: declarations.map((candidate) => ({ packageName, ...candidate })),
  };

  if (specifier === "") {
    return { to: null, status: "unresolved", resolutionKind: "internal-unresolved", configContext, reason: "internal-target-missing" };
  }

  if (declaration?.workspaceProtocol) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "workspace-unresolved",
      configContext,
      reason: "workspace-declaration-target-missing",
      workspaceDeclaration: {
        importerPackagePath: importer.path,
        importerPackageName: importer.details?.name ?? null,
        targetPackagePath: null,
        targetPackageName: packageName,
        targetWorkspaceDeclared: null,
        targetPresent: false,
        declared: true,
        field: declaration.field,
        specifier: declaration.specifier,
        workspaceProtocol: true,
      },
      dependencyDeclaration: { packageName, ...declaration },
      dependencyDeclarations: declarations.map((candidate) => ({ packageName, ...candidate })),
    };
  }
  if (declaration) {
    return {
      to: null,
      status: "external",
      resolutionKind: "package-dependency",
      externalKind: "declared-package",
      configContext,
      dependencyDeclaration: { packageName, ...declaration },
      dependencyDeclarations: declarations.map((candidate) => ({ packageName, ...candidate })),
    };
  }
  if (aliases.matched) {
    return { to: null, status: "unresolved", resolutionKind: "tsconfig-path-unresolved", configContext, reason: "configured-path-target-missing" };
  }
  const lockedAncestorDeclaration = declarationCandidates.find((candidate) => (
    candidate.lockfileDeclaration?.specifier === candidate.specifier
  ));
  if (
    compilerContext.status === "missing"
    && specifier === packageName
    && lockedAncestorDeclaration
  ) {
    return {
      to: null,
      status: "external",
      resolutionKind: "ancestor-package-dependency",
      externalKind: "locked-ancestor-package",
      configContext,
      reason: "no-importer-config",
      dependencyDeclarationCandidates: declarationCandidates,
      configurationContextIncomplete: true,
    };
  }
  if (!compilerContext.complete) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: compilerContext.status === "missing" ? "missing-config" : "config-incomplete",
      configContext,
      reason: compilerContext.status === "missing" ? "no-importer-config" : "importer-config-incomplete",
      dependencyDeclarationCandidates: declarationCandidates,
    };
  }
  if (!["node10", "node16", "nodenext", "bundler"].includes(moduleResolution)) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "config-incomplete",
      configContext: { ...configContext, complete: false },
      reason: `unsupported-module-resolution:${moduleResolution}`,
    };
  }
  return {
    to: null,
    status: "external",
    resolutionKind: "external",
    externalKind: "undeclared-or-virtual",
    configContext,
  };
}

function resolvePackageImport(
  specifier,
  fromFile,
  root,
  configIndex,
  packageDirectories,
  knownFiles,
  typeOnly,
  referenceKind,
  configuredConditions,
  requireExecutable,
) {
  const importer = packageDetailsForFile(fromFile, packageDirectories);
  const importMatch = matchPackageImport(importer.details?.packageImports, specifier);
  if (!importMatch) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "package-import-not-defined",
      association: packageImportDetails(importer, null, specifier, new Set()),
    };
  }

  const compilerContext = compilerContextForFile(fromFile, configIndex);
  const resolutionContext = conditionalResolutionContext(
    fromFile,
    typeOnly,
    referenceKind,
    compilerContext,
    packageDirectories,
    configuredConditions,
  );
  const conditionContext = exportTreeUsesConditions(importMatch.targetTree)
    ? resolutionContext
    : null;
  if (conditionContext && !conditionContext.complete) {
    conditionContext.selectionCertain = conditionalSelectionIsInvariant(
      importMatch.targetTree,
      conditionContext,
      typeOnly,
      referenceKind,
      fromFile,
      validatePackageImportTarget,
    );
  }
  const activeConditions = new Set(resolutionContext.activeConditions);
  if (conditionContext && !conditionContext.selectionCertain) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "conditional-environment-unknown",
      conditionContext,
      association: packageImportDetails(importer, importMatch, specifier, activeConditions),
    };
  }

  const selected = selectPackageExport(
    importMatch.targetTree,
    activeConditions,
    [],
    validatePackageImportTarget,
  );
  if (selected.status === "no-match") {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "package-import-conditions-not-active",
      conditionContext,
      association: packageImportDetails(importer, importMatch, specifier, activeConditions),
    };
  }
  if (selected.status === "blocked") {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "package-import-blocked",
      conditionContext,
      association: packageImportDetails(importer, importMatch, specifier, activeConditions, selected),
    };
  }
  if (selected.status === "invalid") {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: selected.reason === "export-target-outside-package"
        ? "package-import-target-outside-package"
        : "invalid-package-import-target",
      conditionContext,
      association: packageImportDetails(
        importer,
        importMatch,
        specifier,
        activeConditions,
        selected,
        typeof selected.target === "string" ? selected.target : null,
      ),
    };
  }

  const expandedTarget = selected.target.replaceAll("*", importMatch.wildcard ?? "");
  if (!expandedTarget.startsWith("./")) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "package-import-external-target-unsupported",
      conditionContext,
      association: packageImportDetails(importer, importMatch, specifier, activeConditions, selected, expandedTarget),
    };
  }
  const validation = validatePackageExportTarget(expandedTarget);
  if (!validation.valid) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "package-import-target-outside-package",
      conditionContext,
      association: packageImportDetails(importer, importMatch, specifier, activeConditions, selected, expandedTarget),
    };
  }

  const packagePrefix = importer.path === "." ? "" : `${importer.path}/`;
  const outputPath = path.posix.normalize(`${packagePrefix}${expandedTarget.slice(2)}`);
  if (!isWithinPackagePath(importer.path, outputPath)) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "package-import-target-outside-package",
      conditionContext,
      association: packageImportDetails(importer, importMatch, specifier, activeConditions, selected, expandedTarget),
    };
  }
  const sourceResolution = resolveKnownBaseDetails(
    outputPath,
    knownFiles,
    compilerContext.config.options.moduleSuffixes,
    requireExecutable,
  );
  if (!sourceResolution) {
    return {
      to: null,
      status: "unresolved",
      resolutionKind: "package-import-unresolved",
      reason: "package-import-target-missing",
      conditionContext,
      association: packageImportDetails(importer, importMatch, specifier, activeConditions, selected, expandedTarget),
    };
  }
  return {
    to: sourceResolution.path,
    status: "resolved",
    resolutionKind: "package-import",
    conditionContext,
    association: packageImportDetails(
      importer,
      importMatch,
      specifier,
      activeConditions,
      selected,
      expandedTarget,
      sourceResolution,
      compilerContext,
    ),
  };
}

function resolveWorkspacePackage(
  specifier,
  fromFile,
  root,
  configIndex,
  packageDirectories,
  knownFiles,
  typeOnly,
  referenceKind,
  configuredConditions,
  requireExecutable,
) {
  const packages = [...packageDirectories]
    .filter(([, details]) => typeof details.name === "string" && details.name.length > 0)
    .sort((left, right) => (
      right[1].name.length - left[1].name.length ||
      Number(right[1].workspaceDeclared !== false) - Number(left[1].workspaceDeclared !== false)
    ));
  for (const [packagePath, details] of packages) {
    if (specifier !== details.name && !specifier.startsWith(`${details.name}/`)) continue;
    const subpath = specifier === details.name ? "" : specifier.slice(details.name.length + 1);
    const prefix = packagePath === "." ? "" : `${packagePath}/`;
    const importer = packageDetailsForFile(fromFile, packageDirectories);
    const importerCompilerContext = compilerContextForFile(fromFile, configIndex);
    const declarations = importer.path === packagePath
      ? [{ field: "self", specifier: details.name, workspaceProtocol: true }]
      : declarationList(importer.details?.dependencyDeclarations?.get(details.name));
    const declaration = importer.path === packagePath
      ? { field: "self", specifier: details.name, workspaceProtocol: true }
      : preferredDependencyDeclaration(declarations);
    const workspaceDeclaration = {
      importerPackagePath: importer.path,
      importerPackageName: importer.details?.name ?? null,
      targetPackagePath: packagePath,
      targetPackageName: details.name,
      targetWorkspaceDeclared: details.workspaceDeclared !== false,
      declared: Boolean(declaration),
      field: declaration?.field ?? null,
      specifier: declaration?.specifier ?? null,
      workspaceProtocol: declaration?.workspaceProtocol ?? false,
    };
    if (details.workspaceDeclared === false && importer.path !== packagePath) {
      // A same-named package outside the declared workspace must not turn an
      // ordinary registry dependency into an internal edge.
      if (declaration && !isLocalDependencyDeclaration(declaration)) return null;
      if (!isLocalDependencyDeclaration(declaration)) {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "workspace-unresolved",
          reason: details.workspaceKind === "pnpm"
            ? "package-not-declared-by-pnpm-workspace"
            : "package-not-declared-by-workspace",
          workspaceDeclaration,
        };
      }
      // An explicit local protocol is sufficient evidence of the developer's
      // intent even when no root workspace file is present.
    }

    if (details.publicExports) {
      const exportMatch = matchPublicExport(details.publicExports, subpath);
      if (!exportMatch) {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "workspace-unresolved",
          reason: "subpath-not-exported",
          workspaceDeclaration,
          association: {
            kind: "package-export",
            packagePath,
            packageName: details.name,
            publicSubpath: subpath ? `./${subpath}` : ".",
            exportTargets: [],
          },
        };
      }
      const resolutionContext = conditionalResolutionContext(
        fromFile,
        typeOnly,
        referenceKind,
        importerCompilerContext,
        packageDirectories,
        configuredConditions,
      );
      const conditionContext = exportTreeUsesConditions(exportMatch.targetTree)
        ? resolutionContext
        : null;
      if (conditionContext && !conditionContext.complete) {
        conditionContext.selectionCertain = conditionalSelectionIsInvariant(
          exportMatch.targetTree,
          conditionContext,
          typeOnly,
          referenceKind,
          fromFile,
        );
      }
      const activeConditions = new Set(resolutionContext.activeConditions);
      if (conditionContext && !conditionContext.selectionCertain) {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "conditional-unresolved",
          reason: "conditional-environment-unknown",
          workspaceDeclaration,
          conditionContext,
          association: packageExportDetails(packagePath, details.name, exportMatch, activeConditions),
        };
      }
      const exportTarget = selectPackageExport(exportMatch.targetTree, activeConditions);
      if (exportTarget.status === "no-match") {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "workspace-unresolved",
          reason: "export-conditions-not-active",
          workspaceDeclaration,
          conditionContext,
          association: packageExportDetails(packagePath, details.name, exportMatch, activeConditions),
        };
      }
      if (exportTarget.status === "blocked") {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "workspace-unresolved",
          reason: "subpath-blocked",
          workspaceDeclaration,
          conditionContext,
          association: packageExportDetails(packagePath, details.name, exportMatch, activeConditions, exportTarget),
        };
      }
      if (exportTarget.status === "invalid") {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "workspace-unresolved",
          reason: exportTarget.reason,
          workspaceDeclaration,
          conditionContext,
          association: packageExportDetails(
            packagePath,
            details.name,
            exportMatch,
            activeConditions,
            exportTarget,
            typeof exportTarget.target === "string" ? exportTarget.target : null,
          ),
        };
      }
      const expandedTarget = exportTarget.target.replaceAll("*", exportMatch.wildcard ?? "");
      const expandedValidation = validatePackageExportTarget(expandedTarget);
      if (!expandedValidation.valid) {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "workspace-unresolved",
          reason: expandedValidation.reason,
          workspaceDeclaration,
          conditionContext,
          association: packageExportDetails(packagePath, details.name, exportMatch, activeConditions, exportTarget, expandedTarget),
        };
      }
      const outputPath = path.posix.normalize(`${prefix}${expandedTarget.slice(2)}`);
      if (!isWithinPackagePath(packagePath, outputPath)) {
        return {
          to: null,
          status: "unresolved",
          resolutionKind: "workspace-unresolved",
          reason: "export-target-outside-package",
          workspaceDeclaration,
          conditionContext,
          association: packageExportDetails(packagePath, details.name, exportMatch, activeConditions, exportTarget, expandedTarget),
        };
      }
      const direct = resolveKnownBaseDetails(
        outputPath,
        knownFiles,
        importerCompilerContext.config.options.moduleSuffixes,
        requireExecutable,
      );
      if (direct) {
        return {
          to: direct.path,
          status: "resolved",
          resolutionKind: "workspace-export",
          workspaceDeclaration,
          conditionContext,
          association: packageExportAssociation(
            packagePath,
            details.name,
            exportMatch,
            exportTarget,
            expandedTarget,
            direct,
            activeConditions,
            importerCompilerContext,
          ),
        };
      }
      const sourceAssociation = associateOutputWithSource(
        root,
        packagePath,
        details.name,
        outputPath,
        exportMatch,
        exportTarget,
        expandedTarget,
        configIndex,
        knownFiles,
        activeConditions,
        importerCompilerContext,
        requireExecutable,
      );
      if (sourceAssociation) {
        return {
          to: sourceAssociation.sourcePath,
          status: "resolved",
          resolutionKind: "source-output",
          workspaceDeclaration,
          conditionContext,
          association: sourceAssociation,
        };
      }
      return {
        to: null,
        status: "unresolved",
        resolutionKind: "workspace-unresolved",
        reason: "export-target-not-in-inventory",
        workspaceDeclaration,
        conditionContext,
        association: packageExportDetails(packagePath, details.name, exportMatch, activeConditions, exportTarget, expandedTarget),
      };
    }

    const entries = subpath
      ? [{ field: "subpath", target: subpath }]
      : legacyPackageEntries(
        details,
        typeOnly,
        referenceKind,
        fromFile,
        importerCompilerContext,
        packageDirectories,
      );
    if (!subpath) entries.push({ field: "index", target: "index" });
    for (const entry of entries) {
      const base = path.posix.normalize(`${prefix}${entry.target.replace(/^\.\//, "")}`);
      const candidate = resolveLegacyPackageTarget(
        base,
        entry.field,
        knownFiles,
        importerCompilerContext.config.options.moduleSuffixes,
        requireExecutable,
      );
      if (candidate) {
        return {
          to: candidate.path,
          status: "resolved",
          resolutionKind: subpath ? "workspace-source" : "workspace-entry",
          workspaceDeclaration,
          association: {
            kind: subpath ? "package-subpath" : "package-entry",
            packagePath,
            packageName: details.name,
            publicSubpath: subpath ? `./${subpath}` : ".",
            entryField: entry.field,
            declaredTarget: entry.target,
            sourcePath: candidate.path,
            ...moduleSuffixFields(candidate, importerCompilerContext),
          },
        };
      }
      if (!subpath && entry.field !== "index") {
        const sourceAssociation = associateLegacyEntryWithSource(
          root,
          packagePath,
          details.name,
          base,
          entry,
          configIndex,
          knownFiles,
          importerCompilerContext,
          requireExecutable,
        );
        if (sourceAssociation) {
          return {
            to: sourceAssociation.sourcePath,
            status: "resolved",
            resolutionKind: "source-output",
            workspaceDeclaration,
            association: sourceAssociation,
          };
        }
      }
    }
    return { to: null, status: "unresolved", resolutionKind: "workspace-unresolved", reason: "workspace-target-missing", workspaceDeclaration };
  }
  return null;
}

function legacyPackageEntries(
  details,
  typeOnly,
  referenceKind,
  fromFile,
  compilerContext,
  packageDirectories,
) {
  const entries = details.legacyEntries ?? {};
  const add = (result, field) => {
    if (typeof entries[field] === "string" && !result.some((entry) => entry.field === field)) {
      result.push({ field, target: entries[field] });
    }
  };
  const result = [];
  if (typeOnly) add(result, "types");
  const moduleResolution = moduleResolutionName(compilerContext.config.options.moduleResolution);
  const format = importerModuleFormat(
    fromFile,
    moduleResolution,
    compilerContext.config.options.module,
    packageDirectories,
  );
  const mode = emittedReferenceMode(
    referenceKind,
    moduleResolution,
    compilerContext.config.options.module,
    format.format,
  ).mode;
  if (moduleResolution === "bundler" && mode === "import") {
    add(result, "module");
    add(result, "main");
  } else {
    add(result, "main");
  }
  return result;
}

function resolveLegacyPackageTarget(base, field, knownFiles, moduleSuffixes, requireExecutable) {
  if (
    field !== "types"
    && knownFiles.has(base)
    && !(requireExecutable && isDeclarationPath(base))
  ) return { path: base, moduleSuffix: "" };
  const resolved = resolveKnownBaseDetails(base, knownFiles, moduleSuffixes, requireExecutable);
  return resolved;
}

function isDeclarationPath(filePath) {
  return /\.d\.[cm]?ts$/i.test(filePath);
}

function associateLegacyEntryWithSource(
  root,
  packagePath,
  packageName,
  outputPath,
  entry,
  configIndex,
  knownFiles,
  importerCompilerContext,
  requireExecutable,
) {
  const outputAbsolute = path.resolve(root, ...outputPath.split("/"));
  const targetContext = compilerContextForOutput(outputAbsolute, configIndex);
  if (!targetContext) return null;
  const rootDir = targetContext.config.options.rootDir;
  const outDir = targetContext.config.options.outDir;
  if (!targetContext.complete || !rootDir || !outDir) return null;
  if (!isWithin(outDir, outputAbsolute)) return null;
  const sourceAbsolute = path.resolve(rootDir, path.relative(outDir, outputAbsolute));
  if (!isWithin(root, sourceAbsolute)) return null;
  const sourceResolution = resolveKnownBaseDetails(
    toRelative(root, sourceAbsolute),
    knownFiles,
    importerCompilerContext.config.options.moduleSuffixes,
    requireExecutable,
  );
  if (!sourceResolution) return null;
  return {
    kind: "rootDir-outDir",
    packagePath,
    packageName,
    publicSubpath: ".",
    entryField: entry.field,
    declaredTarget: entry.target,
    configPath: targetContext.path,
    rootDir: toRelative(root, rootDir),
    outDir: toRelative(root, outDir),
    outputPath,
    sourcePath: sourceResolution.path,
    ...moduleSuffixFields(sourceResolution, importerCompilerContext),
  };
}

function packageDetailsForFile(filePath, packageDirectories) {
  const packagePath = nearestPackage(filePath, packageDirectories);
  return { path: packagePath, details: packageDirectories.get(packagePath) };
}

function ancestorDependencyDeclarationCandidates(filePath, packageName, packageDirectories, importerPath) {
  return [...packageDirectories]
    .filter(([packagePath, details]) => (
      packagePath !== importerPath
      && (packagePath === "." || filePath.startsWith(`${packagePath}/`))
      && details.dependencyDeclarations?.has(packageName)
    ))
    .sort(([left], [right]) => right.length - left.length)
    .flatMap(([packagePath, details]) => declarationList(details.dependencyDeclarations.get(packageName))
      .map((declaration) => {
        const locked = details.lockfileDeclarations?.get(packageName);
        return {
          packageName,
          packagePath,
          manifestPath: details.manifestPath ?? null,
          ...declaration,
          ...(locked ? {
            lockfileDeclaration: {
              path: "pnpm-lock.yaml",
              importerPath: packagePath,
              ...locked,
            },
          } : {}),
        };
      }));
}

function packageNameFromSpecifier(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function matchPublicExport(publicExports, subpath) {
  return matchPackageKey(publicExports, subpath ? `./${subpath}` : ".");
}

function matchPackageImport(packageImports, specifier) {
  return matchPackageKey(packageImports, specifier);
}

function conditionalResolutionContext(
  fromFile,
  typeOnly,
  referenceKind,
  compilerContext,
  packageDirectories,
  configuredConditions,
) {
  const moduleResolution = moduleResolutionName(compilerContext.config.options.moduleResolution);
  const supported = ["node16", "nodenext", "bundler"].includes(moduleResolution);
  const importerFormat = importerModuleFormat(
    fromFile,
    moduleResolution,
    compilerContext.config.options.module,
    packageDirectories,
  );
  const reference = emittedReferenceMode(
    referenceKind,
    moduleResolution,
    compilerContext.config.options.module,
    importerFormat.format,
  );
  const scanConditions = normalizeCustomConditions(configuredConditions);
  const tsconfigConditions = normalizeCustomConditions(compilerContext.config.options.customConditions);
  const customConditions = [...new Set([...scanConditions, ...tsconfigConditions])];
  const activeConditions = [];
  const conditionSources = {};
  const addCondition = (condition, source) => {
    if (!activeConditions.includes(condition)) activeConditions.push(condition);
    if (!Object.hasOwn(conditionSources, condition)) conditionSources[condition] = source;
  };
  addCondition("default", "universal");
  if (["node16", "nodenext"].includes(moduleResolution)) {
    addCondition("node", "module-resolution");
    addCondition("node-addons", "node-runtime");
    addCondition("module-sync", "node-runtime");
  }
  addCondition(reference.mode, reference.source);
  if (typeOnly) addCondition("types", "type-only-reference");
  for (const condition of scanConditions) addCondition(condition, "scan-options");
  for (const condition of tsconfigConditions) addCondition(condition, "tsconfig-customConditions");

  const compilerConditions = [reference.mode, "types"];
  if (["node16", "nodenext"].includes(moduleResolution)) compilerConditions.push("node");
  compilerConditions.push(...tsconfigConditions.filter((condition) => !compilerConditions.includes(condition)));
  let uncertaintyReason = null;
  if (compilerContext.status === "missing") uncertaintyReason = "no-importer-config";
  else if (!compilerContext.complete) uncertaintyReason = "importer-config-incomplete";
  else if (!supported) uncertaintyReason = `unsupported-module-resolution:${moduleResolution}`;
  else if (importerFormat.format === "unknown") uncertaintyReason = "importer-module-format-unknown";

  const complete = uncertaintyReason === null;
  const runtimeConditions = activeConditions.filter((condition) => (
    condition !== "types" || customConditions.includes("types")
  ));
  return {
    supported,
    complete,
    selectionCertain: complete,
    moduleResolution,
    moduleResolutionSource: compilerContext.config.moduleResolutionProvenance === "configured"
      ? compilerContext.path
      : compilerContext.config.moduleResolutionProvenance === "typescript-default"
        ? `typescript-default:${compilerContext.path}`
        : "scanner-default",
    moduleFormat: importerFormat.format,
    moduleFormatSource: importerFormat.source,
    referenceMode: reference.mode,
    referenceModeSource: reference.source,
    activeConditions,
    compilerConditions,
    runtimeConditions,
    conditionSources,
    customConditions,
    uncertaintyReason,
  };
}

function moduleResolutionName(value) {
  if (value === ts.ModuleResolutionKind.Node16) return "node16";
  if (value === ts.ModuleResolutionKind.NodeNext) return "nodenext";
  if (value === ts.ModuleResolutionKind.Bundler) return "bundler";
  if (value === ts.ModuleResolutionKind.Node10) return "node10";
  if (value === ts.ModuleResolutionKind.Classic) return "classic";
  return "unknown";
}

function importerModuleFormat(filePath, moduleResolution, moduleKind, packageDirectories) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".mts") || lower.endsWith(".mjs")) {
    return { format: "module", source: `extension:${path.posix.extname(lower)}` };
  }
  if (lower.endsWith(".cts") || lower.endsWith(".cjs")) {
    return { format: "commonjs", source: `extension:${path.posix.extname(lower)}` };
  }
  if (moduleResolution === "bundler") {
    return { format: "module", source: "module-resolution:bundler" };
  }
  if (["node16", "nodenext"].includes(moduleResolution)) {
    const importerPackage = packageDetailsForFile(filePath, packageDirectories);
    if (importerPackage.details?.moduleType === "module") {
      return { format: "module", source: "package-type:module" };
    }
    if (importerPackage.details?.moduleType === "commonjs") {
      return { format: "commonjs", source: "package-type:commonjs" };
    }
    return { format: "commonjs", source: "package-default:commonjs" };
  }
  if (moduleKind === ts.ModuleKind.CommonJS) {
    return { format: "commonjs", source: "compiler-module:commonjs" };
  }
  if ([
    ts.ModuleKind.ES2015,
    ts.ModuleKind.ES2020,
    ts.ModuleKind.ES2022,
    ts.ModuleKind.ESNext,
    ts.ModuleKind.Preserve,
  ].includes(moduleKind)) {
    return { format: "module", source: "compiler-module:esm" };
  }
  return { format: "unknown", source: "compiler-module:unknown" };
}

function emittedReferenceMode(referenceKind, moduleResolution, moduleKind, moduleFormat) {
  if (referenceKind === "require") return { mode: "require", source: "require-call" };
  if (moduleResolution === "bundler") {
    return { mode: "import", source: "bundler-preserves-import" };
  }
  if (referenceKind === "dynamic") {
    if ([ts.ModuleKind.CommonJS, ts.ModuleKind.AMD, ts.ModuleKind.UMD].includes(moduleKind)
      && !["node16", "nodenext"].includes(moduleResolution)) {
      return { mode: "require", source: "dynamic-import-downlevel" };
    }
    return { mode: "import", source: "dynamic-import-preserved" };
  }
  if (["node16", "nodenext"].includes(moduleResolution)) {
    return moduleFormat === "commonjs"
      ? { mode: "require", source: "static-import-emission" }
      : { mode: "import", source: "static-import-emission" };
  }
  return moduleFormat === "commonjs"
    ? { mode: "require", source: "compiler-module-emission" }
    : { mode: "import", source: "compiler-module-emission" };
}

function selectPackageExport(
  target,
  activeConditions,
  conditions = [],
  validateTarget = validatePackageExportTarget,
) {
  if (typeof target === "string") {
    const validation = validateTarget(target);
    return validation.valid
      ? { status: "selected", target, conditions }
      : { status: "invalid", target, conditions, reason: validation.reason };
  }
  if (target === null) return { status: "blocked", target: null, conditions, blocked: true };
  if (Array.isArray(target)) {
    if (target.length === 0) return { status: "blocked", target: null, conditions, blocked: true };
    let lastFallback = null;
    for (const candidate of target) {
      const selected = selectPackageExport(candidate, activeConditions, conditions, validateTarget);
      if (selected.status === "selected") return selected;
      if (selected.status === "invalid" || selected.status === "blocked") lastFallback = selected;
      // Node fallback arrays skip invalid targets, null targets, and condition
      // objects with no active branch. A valid selected path is terminal even
      // when the corresponding file is absent.
    }
    return lastFallback ?? { status: "blocked", target: null, conditions, blocked: true };
  }
  if (!target || typeof target !== "object") {
    return { status: "invalid", target, conditions, reason: "invalid-export-target" };
  }
  if (Object.keys(target).some(isArrayIndexProperty)) {
    return { status: "invalid", target: null, conditions, reason: "invalid-export-condition-key" };
  }
  for (const [condition, candidate] of Object.entries(target)) {
    if (condition !== "default" && !activeConditions.has(condition)) continue;
    const selected = selectPackageExport(candidate, activeConditions, [...conditions, condition], validateTarget);
    if (selected.status !== "no-match") return selected;
  }
  return { status: "no-match", target: null, conditions };
}

function exportTreeUsesConditions(target) {
  if (!target || typeof target !== "object") return false;
  return Array.isArray(target)
    ? target.some(exportTreeUsesConditions)
    : true;
}

function conditionalSelectionIsInvariant(
  target,
  context,
  typeOnly,
  referenceKind,
  fromFile,
  validateTarget = validatePackageExportTarget,
) {
  const conditionNames = new Set();
  collectExportConditionNames(target, conditionNames);
  for (const condition of ["default", "types", "import", "require", ...context.customConditions]) {
    conditionNames.delete(condition);
  }
  const fixed = new Set(["default", ...context.customConditions]);
  if (typeOnly) fixed.add("types");
  if (context.supported && context.moduleResolutionSource !== "scanner-default") {
    for (const condition of context.activeConditions) {
      if (!["default", "types", "import", "require"].includes(condition)) fixed.add(condition);
    }
  }
  for (const condition of fixed) conditionNames.delete(condition);
  const variableConditions = [...conditionNames];
  const referenceModes = possibleReferenceModes(context, referenceKind, fromFile);
  if (variableConditions.length > 10 || referenceModes.length === 0) return false;
  const outcomes = new Set();
  const combinations = 2 ** variableConditions.length;
  for (const referenceMode of referenceModes) {
    for (let mask = 0; mask < combinations; mask += 1) {
      const active = new Set([...fixed, referenceMode]);
      for (let index = 0; index < variableConditions.length; index += 1) {
        if (mask & (2 ** index)) active.add(variableConditions[index]);
      }
      const selected = selectPackageExport(target, active, [], validateTarget);
      outcomes.add(JSON.stringify({
        status: selected.status,
        target: selected.target ?? null,
        reason: selected.reason ?? null,
      }));
      if (outcomes.size > 1) return false;
    }
  }
  return true;
}

function possibleReferenceModes(context, referenceKind, fromFile) {
  if (referenceKind === "require") return ["require"];
  const lower = fromFile.toLowerCase();
  if (lower.endsWith(".mts") || lower.endsWith(".mjs")) return ["import"];
  if (context.supported && context.moduleResolutionSource !== "scanner-default") {
    return [context.referenceMode];
  }
  if (referenceKind === "dynamic") return ["import", "require"];
  if (lower.endsWith(".cts") || lower.endsWith(".cjs")) return ["import", "require"];
  return ["import", "require"];
}

function collectExportConditionNames(target, names) {
  if (!target || typeof target !== "object") return;
  if (Array.isArray(target)) {
    for (const candidate of target) collectExportConditionNames(candidate, names);
    return;
  }
  for (const [condition, candidate] of Object.entries(target)) {
    names.add(condition);
    collectExportConditionNames(candidate, names);
  }
}

function validatePackageImportTarget(target) {
  if (target.startsWith("./")) return validatePackageExportTarget(target);
  if (target.startsWith("../") || target.startsWith("/") || /^[a-zA-Z][a-zA-Z+.-]*:/.test(target)) {
    return { valid: false, reason: "export-target-outside-package" };
  }
  return { valid: true };
}

function validatePackageExportTarget(target) {
  if (!target.startsWith("./")) return { valid: false, reason: "invalid-export-target" };
  const pathPart = target.slice(2).split(/[?#]/, 1)[0];
  const segments = pathPart.split(/[\\/]/);
  for (const segment of segments) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return { valid: false, reason: "invalid-export-target" };
    }
    if (
      decoded === ""
      || decoded === "."
      || decoded === ".."
      || decoded.includes("/")
      || decoded.includes("\\")
      || decoded.toLowerCase() === "node_modules"
    ) {
      return { valid: false, reason: "export-target-outside-package" };
    }
  }
  return { valid: true };
}

function isArrayIndexProperty(value) {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) return false;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number < 0xffffffff;
}

function isWithinPackagePath(packagePath, candidate) {
  if (path.posix.isAbsolute(candidate) || candidate === ".." || candidate.startsWith("../")) return false;
  return packagePath === "."
    ? true
    : candidate.startsWith(`${packagePath}/`);
}

function packageImportDetails(
  importer,
  importMatch,
  requestedSpecifier,
  activeConditions,
  selected = null,
  expandedTarget = null,
  sourceResolution = null,
  compilerContext = null,
) {
  const moduleSuffixes = compilerContext?.config.options.moduleSuffixes;
  return {
    kind: "package-import",
    packagePath: importer.path,
    packageName: importer.details?.name ?? null,
    manifestPath: importer.details?.manifestPath ?? null,
    importKey: importMatch?.key ?? null,
    requestedSpecifier,
    wildcard: importMatch?.wildcard ?? null,
    activeConditions: [...activeConditions],
    importTarget: expandedTarget,
    importConditions: selected?.conditions ?? [],
    importTargets: importMatch?.targets.map((target) => ({ ...target })) ?? [],
    ...(sourceResolution && Array.isArray(moduleSuffixes)
      ? {
        configPath: compilerContext.path,
        moduleSuffix: sourceResolution.moduleSuffix,
        moduleSuffixes: [...moduleSuffixes],
      }
      : {}),
    ...(sourceResolution ? { sourcePath: sourceResolution.path } : {}),
  };
}

function packageExportDetails(packagePath, packageName, exportMatch, activeConditions, exportTarget = null, expandedTarget = null) {
  return {
    kind: "package-export",
    packagePath,
    packageName,
    publicSubpath: exportMatch.key,
    activeConditions: [...activeConditions],
    exportTarget: expandedTarget,
    exportConditions: exportTarget?.conditions ?? [],
    exportTargets: exportMatch.targets.map((target) => ({ ...target })),
  };
}

function packageExportAssociation(
  packagePath,
  packageName,
  exportMatch,
  exportTarget,
  expandedTarget,
  sourceResolution,
  activeConditions,
  compilerContext,
) {
  return {
    ...packageExportDetails(packagePath, packageName, exportMatch, activeConditions, exportTarget, expandedTarget),
    sourcePath: sourceResolution.path,
    ...moduleSuffixFields(sourceResolution, compilerContext),
  };
}

function associateOutputWithSource(
  root,
  packagePath,
  packageName,
  outputPath,
  exportMatch,
  exportTarget,
  expandedTarget,
  configIndex,
  knownFiles,
  activeConditions,
  importerCompilerContext,
  requireExecutable,
) {
  const outputAbsolute = path.resolve(root, ...outputPath.split("/"));
  const targetContext = compilerContextForOutput(outputAbsolute, configIndex);
  if (!targetContext) return null;
  const rootDir = targetContext.config.options.rootDir;
  const outDir = targetContext.config.options.outDir;
  if (!targetContext.complete || !rootDir || !outDir) return null;
  if (!isWithin(outDir, outputAbsolute)) return null;
  const emittedRelative = path.relative(outDir, outputAbsolute);
  const sourceAbsolute = path.resolve(rootDir, emittedRelative);
  if (!isWithin(root, sourceAbsolute)) return null;
  const sourceBase = toRelative(root, sourceAbsolute);
  const sourceResolution = resolveKnownBaseDetails(
    sourceBase,
    knownFiles,
    importerCompilerContext.config.options.moduleSuffixes,
    requireExecutable,
  );
  if (!sourceResolution) return null;
  return {
    ...packageExportDetails(packagePath, packageName, exportMatch, activeConditions, exportTarget, expandedTarget),
    kind: "rootDir-outDir",
    configPath: targetContext.path,
    rootDir: toRelative(root, rootDir),
    outDir: toRelative(root, outDir),
    outputPath,
    sourcePath: sourceResolution.path,
    ...moduleSuffixFields(sourceResolution, importerCompilerContext),
  };
}

function compilerContextForOutput(outputAbsolute, configIndex) {
  const config = configIndex.configs
    .filter((candidate) => (
      candidate.complete
      && candidate.options.rootDir
      && candidate.options.outDir
      && isWithin(candidate.options.outDir, outputAbsolute)
    ))
    .sort((left, right) => (
      right.options.outDir.length - left.options.outDir.length
      || right.directory.length - left.directory.length
      || left.configPath.localeCompare(right.configPath)
    ))[0];
  return config
    ? {
        status: config.status,
        complete: config.complete,
        path: config.configPath,
        inheritedConfigPaths: config.inheritedConfigPaths,
        config,
      }
    : null;
}

function associateRelativeOutputWithSource(
  root,
  fromFile,
  specifier,
  configIndex,
  knownFiles,
  packageDirectories,
  requireExecutable,
) {
  const importerAbsolute = path.resolve(root, ...path.posix.dirname(fromFile).split("/"));
  const outputAbsolute = path.resolve(importerAbsolute, specifier);
  const importerCompilerContext = compilerContextForFile(fromFile, configIndex);
  const configs = configIndex.configs
    .filter((config) => (
      config.complete
      && config.options.rootDir
      && config.options.outDir
      && isWithin(config.options.outDir, outputAbsolute)
    ))
    .sort((left, right) => right.options.outDir.length - left.options.outDir.length);
  for (const config of configs) {
    const emittedRelative = path.relative(config.options.outDir, outputAbsolute);
    const sourceAbsolute = path.resolve(config.options.rootDir, emittedRelative);
    if (!isWithin(root, sourceAbsolute)) continue;
    const sourceResolution = resolveKnownBaseDetails(
      toRelative(root, sourceAbsolute),
      knownFiles,
      importerCompilerContext.config.options.moduleSuffixes,
      requireExecutable,
    );
    if (!sourceResolution) continue;
    const packagePath = nearestPackage(sourceResolution.path, packageDirectories);
    return {
      kind: "rootDir-outDir",
      packagePath,
      packageName: packageDirectories.get(packagePath)?.name ?? null,
      publicSubpath: null,
      exportTarget: null,
      exportConditions: [],
      configPath: config.configPath,
      rootDir: toRelative(root, config.options.rootDir),
      outDir: toRelative(root, config.options.outDir),
      outputPath: toRelative(root, outputAbsolute),
      sourcePath: sourceResolution.path,
      ...moduleSuffixFields(sourceResolution, importerCompilerContext),
    };
  }
  return null;
}

function resolveConfiguredModule(
  specifier,
  fromFile,
  root,
  compilerContext,
  knownFiles,
  requireExecutable = false,
) {
  if (!compilerContext.complete) return null;
  const host = boundedResolutionHost(root, knownFiles);
  const containingFile = path.resolve(root, ...fromFile.split("/"));
  const resolved = ts.resolveModuleName(
    specifier,
    containingFile,
    compilerContext.config.options,
    host,
  ).resolvedModule;
  if (!resolved || !isWithin(root, resolved.resolvedFileName)) return null;
  const relative = toRelative(root, resolved.resolvedFileName);
  if (requireExecutable && isDeclarationPath(relative)) return null;
  return knownFiles.has(relative)
    ? { path: relative, extension: resolved.extension, externalLibraryImport: resolved.isExternalLibraryImport }
    : null;
}

function boundedResolutionHost(root, knownFiles) {
  const cached = boundedResolutionHosts.get(knownFiles);
  if (cached?.root === root) return cached.host;
  const directories = new Set([root]);
  for (const relative of knownFiles.keys()) {
    let directory = path.dirname(path.resolve(root, ...relative.split("/")));
    while (isWithin(root, directory)) {
      directories.add(directory);
      if (directory === root) break;
      directory = path.dirname(directory);
    }
  }
  const host = {
    fileExists(filename) {
      return isWithin(root, filename) && knownFiles.has(toRelative(root, filename));
    },
    readFile() {
      return undefined;
    },
    directoryExists(directory) {
      return isWithin(root, directory) && directories.has(path.resolve(directory));
    },
    getCurrentDirectory() {
      return root;
    },
    realpath(filename) {
      return filename;
    },
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
  };
  boundedResolutionHosts.set(knownFiles, { root, host });
  return host;
}

function typescriptResolutionAssociation(resolution, compilerContext, root) {
  return {
    kind: "typescript-config-resolution",
    configPath: compilerContext.path,
    moduleResolution: moduleResolutionName(compilerContext.config.options.moduleResolution),
    rootDirs: (compilerContext.config.options.rootDirs ?? []).map((directory) => toRelative(root, directory)),
    sourcePath: resolution.path,
  };
}

function resolveKnownFileDetails(specifier, fromFile, knownFiles, moduleSuffixes, requireExecutable = false) {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  return resolveKnownBaseDetails(base, knownFiles, moduleSuffixes, requireExecutable);
}

function moduleSuffixAssociation(resolution, compilerContext) {
  if (!Array.isArray(compilerContext.config.options.moduleSuffixes)) return null;
  return {
    kind: "module-suffix",
    configPath: compilerContext.path,
    moduleSuffix: resolution.moduleSuffix,
    moduleSuffixes: [...compilerContext.config.options.moduleSuffixes],
    sourcePath: resolution.path,
  };
}

function moduleSuffixFields(resolution, compilerContext) {
  if (!Array.isArray(compilerContext?.config.options.moduleSuffixes)) return {};
  return {
    moduleSuffix: resolution.moduleSuffix,
    moduleSuffixes: [...compilerContext.config.options.moduleSuffixes],
    moduleSuffixConfigPath: compilerContext.path,
  };
}

function nodeEsmReferenceRequiresExplicitExtension(
  specifier,
  fromFile,
  compilerContext,
  packageDirectories,
  referenceKind,
) {
  if (!compilerContext.complete || path.posix.extname(specifier)) return false;
  const compilerOptions = compilerContext.config.options;
  const moduleResolution = moduleResolutionName(compilerOptions.moduleResolution);
  if (!["node16", "nodenext"].includes(moduleResolution)) return false;
  const importerFormat = importerModuleFormat(
    fromFile,
    moduleResolution,
    compilerOptions.module,
    packageDirectories,
  );
  const referenceMode = emittedReferenceMode(
    referenceKind,
    moduleResolution,
    compilerOptions.module,
    importerFormat.format,
  );
  return referenceMode.mode === "import";
}

function resolveKnownBaseDetails(base, knownFiles, configuredModuleSuffixes, requireExecutable = false) {
  if (requireExecutable && isDeclarationPath(base)) return null;
  const extension = path.posix.extname(base).toLowerCase();
  const candidates = [];
  if (base.endsWith(".d.ts")) {
    const stem = base.slice(0, -5);
    candidates.push(base, `${stem}.ts`, `${stem}.tsx`);
  } else if (base.endsWith(".d.mts")) {
    candidates.push(base, `${base.slice(0, -6)}.mts`);
  } else if (base.endsWith(".d.cts")) {
    candidates.push(base, `${base.slice(0, -6)}.cts`);
  } else if (extension === ".js") {
    const stem = base.slice(0, -extension.length);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`, base, `${stem}.jsx`);
  } else if (extension === ".jsx") {
    const stem = base.slice(0, -extension.length);
    candidates.push(`${stem}.tsx`, `${stem}.ts`, `${stem}.d.ts`, base, `${stem}.js`);
  } else if (extension === ".mjs") {
    candidates.push(`${base.slice(0, -4)}.mts`, `${base.slice(0, -4)}.d.mts`, base);
  } else if (extension === ".cjs") {
    candidates.push(`${base.slice(0, -4)}.cts`, `${base.slice(0, -4)}.d.cts`, base);
  } else if (!extension) {
    candidates.push(
      base,
      ...EXTENSIONLESS_RESOLUTION_EXTENSIONS.map((candidateExtension) => `${base}${candidateExtension}`),
      ...EXTENSIONLESS_RESOLUTION_EXTENSIONS.map((candidateExtension) => `${base}/index${candidateExtension}`),
      `${base}.json`,
      `${base}/index.json`,
    );
  } else {
    candidates.push(base);
  }
  const moduleSuffixes = Array.isArray(configuredModuleSuffixes) ? configuredModuleSuffixes : [""];
  for (const candidate of candidates) {
    for (const moduleSuffix of moduleSuffixes) {
      const suffixed = applyModuleSuffix(candidate, moduleSuffix);
      if (knownFiles.has(suffixed) && !(requireExecutable && isDeclarationPath(suffixed)))
        return { path: suffixed, moduleSuffix };
    }
  }
  return null;
}

function applyModuleSuffix(candidate, moduleSuffix) {
  if (!moduleSuffix) return candidate;
  const extension = candidate.match(/(?:\.d\.[cm]?ts|\.[cm]?[jt]sx?|\.json)$/i)?.[0] ?? "";
  return extension
    ? `${candidate.slice(0, -extension.length)}${moduleSuffix}${extension}`
    : `${candidate}${moduleSuffix}`;
}

function aliasCandidates(specifier, config, root) {
  const entries = Object.entries(config.options.paths ?? {});
  let selected = entries.find(([pattern]) => !pattern.includes("*") && pattern === specifier) ?? null;
  let wildcard = "";
  if (!selected) {
    let longestPrefix = -1;
    for (const entry of entries) {
      const [pattern, replacements] = entry;
      const [prefix, suffix, extra] = pattern.split("*");
      if (!Array.isArray(replacements) || suffix === undefined || extra !== undefined) continue;
      if (prefix.length <= longestPrefix || specifier.length < prefix.length + suffix.length) continue;
      if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
      selected = entry;
      wildcard = specifier.slice(prefix.length, specifier.length - suffix.length);
      longestPrefix = prefix.length;
    }
  }
  if (!selected) return { matched: false, candidates: [] };
  const replacements = selected[1];
  if (!Array.isArray(replacements)) return { matched: true, candidates: [] };
  const candidates = [];
  for (const replacement of replacements) {
    const mapped = replacement.replace("*", wildcard);
    const absolute = path.resolve(config.pathsBasePath ?? root, mapped);
    if (isWithin(root, absolute)) candidates.push(toRelative(root, absolute));
  }
  return { matched: true, candidates };
}

function importBindingGroups(importClause) {
  if (!importClause) return [{ typeOnly: false, bindings: [] }];
  if (importClause.isTypeOnly) {
    const bindings = [];
    if (importClause.name) {
      bindings.push({
        name: importClause.name.text,
        imported: "default",
        local: importClause.name.text,
        typeOnly: true,
        explicitTypeOnly: true,
      });
    }
    if (importClause.namedBindings) {
      if (ts.isNamespaceImport(importClause.namedBindings)) {
        bindings.push({
          name: importClause.namedBindings.name.text,
          imported: "*",
          local: importClause.namedBindings.name.text,
          typeOnly: true,
          explicitTypeOnly: true,
        });
      } else {
        bindings.push(...importClause.namedBindings.elements.map((element) => ({
          name: element.name.text,
          ...(element.propertyName && { imported: element.propertyName.text, local: element.name.text }),
          typeOnly: true,
          explicitTypeOnly: true,
        })));
      }
    }
    return [{ typeOnly: true, bindings }];
  }

  const valueBindings = importClause.name
    ? [{
        name: importClause.name.text,
        imported: "default",
        local: importClause.name.text,
        typeOnly: false,
        explicitTypeOnly: false,
      }]
    : [];
  const typeBindings = [];
  if (importClause.namedBindings) {
    if (ts.isNamespaceImport(importClause.namedBindings)) {
      valueBindings.push({
        name: importClause.namedBindings.name.text,
        imported: "*",
        local: importClause.namedBindings.name.text,
        typeOnly: false,
        explicitTypeOnly: false,
      });
    } else {
      for (const element of importClause.namedBindings.elements) {
        (element.isTypeOnly ? typeBindings : valueBindings).push({
          name: element.name.text,
          ...(element.propertyName && { imported: element.propertyName.text, local: element.name.text }),
          typeOnly: Boolean(element.isTypeOnly),
          explicitTypeOnly: Boolean(element.isTypeOnly),
        });
      }
    }
  }
  const groups = [];
  if (valueBindings.length) groups.push({ typeOnly: false, bindings: valueBindings });
  if (typeBindings.length) groups.push({ typeOnly: true, bindings: typeBindings });
  return groups;
}

function bindingNames(name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => ts.isOmittedExpression(element) ? [] : bindingNames(element.name));
}

function signatureFor(node, name, inputs, output) {
  if (ts.isClassDeclaration(node)) return `class ${name}`;
  const prefix = ts.isConstructorDeclaration(node) ? "" : name;
  return `${prefix}(${inputs.join(", ")})${output ? `: ${output}` : ""}`;
}

function documentationFor(node) {
  const blocks = ts.getJSDocCommentsAndTags(node);
  return blocks
    .map((block) => {
      if (typeof block.comment === "string") return block.comment;
      if (Array.isArray(block.comment)) return block.comment.map((part) => part.text ?? "").join("");
      return "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

function hasExportModifier(node) {
  return Boolean(node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

function literalText(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

function nearestPackage(filePath, packages) {
  let directory = path.posix.dirname(filePath);
  while (directory !== ".") {
    if (packages.has(directory)) return directory;
    directory = path.posix.dirname(directory);
  }
  return ".";
}

function componentId(filePath) {
  const [first, second] = filePath.split("/");
  if (!second) return "root";
  return first;
}

function humanize(value) {
  return value
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function languageForExtension(extension) {
  if (extension === ".json" || extension === ".jsonc") return "json";
  if ([".md", ".mdx"].includes(extension)) return "markdown";
  if ([".css", ".scss", ".sass", ".less"].includes(extension)) return "stylesheet";
  if ([".html", ".htm"].includes(extension)) return "html";
  return "other";
}

async function hashFile(filePath) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return `sha256:${hash.digest("hex")}`;
}

function shortHash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 20);
}

function normalizeRelativePath(value) {
  const normalized = value.replaceAll("\\", "/");
  if (
    !normalized ||
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").some((part) => part === ".." || part === "") ||
    normalized !== path.posix.normalize(normalized)
  ) {
    throw new Error("Source path must be a normalized repository-relative path");
  }
  return normalized;
}

function isSensitivePath(relative, root) {
  const lower = relative.toLowerCase();
  const basename = path.posix.basename(lower);
  // A user may review one known source module under a protected directory.
  // Keep credential names blocked and never accept a directory or pattern.
  if (/(?:^|\/)(?:secrets?|credentials)(?:\.|\/|$)/.test(lower)) {
    const allowed = process.env.CTHRU_REVIEW_SOURCE;
    if (/^(?:secrets?|credentials)(?:\.|$)/.test(basename) ||
        !root || !allowed || !path.isAbsolute(allowed) ||
        !SUPPORTED_EXTENSIONS.has(path.posix.extname(lower)) ||
        path.resolve(root, relative) !== path.resolve(allowed)) return true;
  }
  return (
    basename === ".npmrc" ||
    basename === ".pnpmrc" ||
    basename === ".netrc" ||
    basename === ".pypirc" ||
    basename === ".yarnrc" ||
    basename === ".yarnrc.yml" ||
    basename === ".git-credentials" ||
    basename === "credentials" ||
    basename === "secrets" ||
    basename === "id_rsa" ||
    basename === "id_dsa" ||
    basename === "id_ecdsa" ||
    basename === "id_ed25519" ||
    basename === ".env" ||
    basename.startsWith(".env.") ||
    /\.(?:key|pem|p12|pfx)$/.test(basename) ||
    /^(?:auth|client[-_]secret|service[-_]account|credentials)\.json$/.test(basename) ||
    /(?:^|\/)\.docker\/config\.json$/.test(lower)
  );
}

export function isReadableSourcePath(relative, root) {
  const normalized = String(relative).replaceAll("\\", "/");
  if (isSensitivePath(normalized, root)) return false;
  const basename = path.posix.basename(normalized).toLowerCase();
  const extension = path.posix.extname(basename);
  return READABLE_TEXT_EXTENSIONS.has(extension) || READABLE_TEXT_NAMES.has(basename);
}

async function assertNoSymlinks(root, absolute) {
  const relative = path.relative(root, absolute);
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const currentStat = await lstat(current);
    if (currentStat.isSymbolicLink()) {
      throw new Error("Source access through symbolic links is blocked");
    }
  }
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function positiveLimit(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function normalizeCustomConditions(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((condition) => (
    typeof condition === "string"
      && condition.length > 0
      && !condition.startsWith(".")
      && !condition.includes(",")
  )))];
}

function toRelative(root, absolute) {
  const relative = path.relative(root, absolute).split(path.sep).join("/");
  return relative || ".";
}
