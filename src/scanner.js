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
import ts from "typescript";

export const MAX_ANALYZED_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SOURCE_BYTES = 1024 * 1024;
export const MAX_FILES = 10_000;
export const MAX_TOTAL_ANALYZED_BYTES = 30 * 1024 * 1024;

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".cthru-analysis",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".yarn",
  "build",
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

const READABLE_TEXT_EXTENSIONS = new Set([
  ...SUPPORTED_EXTENSIONS.keys(),
  ".c", ".conf", ".cpp", ".cs", ".css", ".csv", ".go", ".graphql", ".gql",
  ".h", ".hpp", ".htm", ".html", ".ini", ".java", ".json", ".jsonc", ".kt",
  ".kts", ".less", ".md", ".mdx", ".php", ".properties", ".ps1", ".py", ".rb",
  ".rs", ".sass", ".scala", ".scss", ".sh", ".sql", ".svelte", ".svg", ".swift",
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
  const maxFiles = positiveLimit(options.maxFiles, MAX_FILES);
  const maxAnalyzedFileBytes = positiveLimit(options.maxAnalyzedFileBytes, MAX_ANALYZED_FILE_BYTES);
  const maxTotalAnalyzedBytes = positiveLimit(options.maxTotalAnalyzedBytes, MAX_TOTAL_ANALYZED_BYTES);
  const rootInput = path.resolve(requestedRoot);
  const rootStat = await lstat(rootInput);
  if (rootStat.isSymbolicLink()) {
    throw new Error("Repository root cannot be a symbolic link");
  }
  if (!rootStat.isDirectory()) {
    throw new Error("Repository root must be a directory");
  }

  const root = await realpath(rootInput);
  const warnings = [];
  const discovered = [];
  const collection = { limitReached: false };
  await collectFiles(root, root, discovered, warnings, maxFiles, collection);
  if (collection.limitReached) {
    warnings.push({
      code: "file-limit-reached",
      message: `Only the first ${maxFiles} files were inventoried`,
    });
  }
  discovered.sort((left, right) => left.relative.localeCompare(right.relative));

  const packageDirectories = await findPackageDirectories(discovered, warnings);
  const inventoryPaths = new Set(discovered.map((entry) => entry.absolute));
  const config = await readCompilerOptions(root, warnings, inventoryPaths);
  const files = [];
  const sourceFiles = new Map();
  let analyzedBytes = 0;

  for (const entry of discovered) {
    const extension = path.extname(entry.relative).toLowerCase();
    const supportedType = SUPPORTED_EXTENSIONS.get(extension);
    const withinBudget = entry.size <= maxAnalyzedFileBytes
      && analyzedBytes + entry.size <= maxTotalAnalyzedBytes;
    const bytes = supportedType && withinBudget ? await readFile(entry.absolute) : null;
    const hash = bytes ? "sha256:" + createHash("sha256").update(bytes).digest("hex") : await hashFile(entry.absolute);
    const file = {
      id: entry.relative,
      path: entry.relative,
      component: componentId(entry.relative),
      package: nearestPackage(entry.relative, packageDirectories),
      language: supportedType?.[0] ?? languageForExtension(extension),
      supported: Boolean(supportedType),
      hash,
      size: entry.size,
      symbols: [],
      exports: [],
      exportRecords: [],
      analysisComplete: false,
      parseDiagnostics: [],
    };

    if (bytes) {
      try {
        const source = bytes.toString("utf8");
        if (source.includes("\0")) {
          file.supported = false;
          warnings.push({
            code: "binary-source",
            path: entry.relative,
            message: "Skipped structural analysis because the file appears binary",
          });
        } else {
          const sourceFile = ts.createSourceFile(
            entry.relative,
            source,
            ts.ScriptTarget.Latest,
            true,
            supportedType[1],
          );
          sourceFiles.set(entry.relative, sourceFile);
          analyzedBytes += bytes.length;
          file.lineCount = sourceFile.getLineStarts().length;
          const extracted = extractDeclarations(sourceFile, entry.relative);
          file.symbols = extracted.symbols;
          file.exports = extracted.exports;
          file.exportRecords = extracted.exportRecords;
          file.parseDiagnostics = (sourceFile.parseDiagnostics ?? []).map((diagnostic) => ({
            line: sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1,
            message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
          }));
          file.analysisComplete = file.parseDiagnostics.length === 0;
          for (const diagnostic of file.parseDiagnostics) {
            warnings.push({
              code: "parse-diagnostic",
              path: entry.relative,
              line: diagnostic.line,
              message: diagnostic.message,
            });
          }
        }
      } catch (error) {
        warnings.push({
          code: "read-error",
          path: entry.relative,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } else if (supportedType) {
      file.supported = false;
      warnings.push({
        code: "analysis-size-limit",
        path: entry.relative,
        message: "The source file exceeded an analysis size limit",
      });
    }

    files.push(file);
  }

  const knownFiles = new Map(files.map((file) => [file.path, file]));
  const edges = [];
  const edgeOccurrences = new Map();
  for (const [filePath, sourceFile] of sourceFiles) {
    for (const reference of extractReferences(sourceFile)) {
      const resolution = reference.computed
        ? { to: null, status: "unresolved" }
        : resolveReference(
          reference.specifier,
          filePath,
          root,
        config,
          knownFiles,
          packageDirectories,
        );
      const edgeKey = [
        filePath,
        reference.kind,
        reference.specifier,
        reference.typeOnly,
      ].join("|");
      const occurrence = edgeOccurrences.get(edgeKey) ?? 0;
      edgeOccurrences.set(edgeKey, occurrence + 1);
      edges.push({
        id: `edge:${shortHash(`${edgeKey}|${occurrence}`)}`,
        from: filePath,
        to: resolution.to,
        specifier: reference.specifier,
        kind: reference.kind,
        typeOnly: reference.typeOnly,
        computed: reference.computed,
        line: reference.line,
        status: resolution.status,
        bindings: reference.bindings,
      });
    }
  }
  edges.sort((left, right) => left.id.localeCompare(right.id));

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

  const revision = `sha256:${createHash("sha256")
    .update(files.map((file) => `${file.path}\0${file.hash}`).join("\n"))
    .digest("hex")}`;
  const packages = [...packageDirectories]
    .map(([packagePath, details]) => ({
      path: packagePath,
      name: details.name ?? (packagePath === "." ? path.basename(root) : path.posix.basename(packagePath)),
    }))
    .sort((left, right) => left.path.localeCompare(right.path));

  return {
    root,
    name: packageDirectories.get(".")?.name ?? path.basename(root),
    revision,
    files,
    components,
    packages,
    edges,
    warnings,
    analysisComplete: files.every((file) => !file.supported || file.analysisComplete)
      && !warnings.some((warning) => [
        "analysis-size-limit",
        "binary-source",
        "directory-read-error",
        "file-limit-reached",
        "package-json-error",
        "read-error",
        "stat-error",
        "symlink-skipped",
      ].includes(warning.code)),
    dependencyResolutionComplete: !warnings.some((warning) => (
      warning.code === "config-error" || warning.code === "config-extends-skipped"
    )),
  };
}

/**
 * Read source only when it is still the exact, safe file represented by a
 * snapshot. This blocks likely credential files, binary content, symlinks,
 * path traversal, files over 1 MiB, and content changed since the scan.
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
  if (isSensitivePath(normalized)) {
    throw new Error("Source access is blocked for likely credential material");
  }
  if (!isReadableSourcePath(normalized)) {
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

  const source = buffer.toString("utf8");
  if (source.includes("\0")) {
    throw new Error("Binary files cannot be read as source");
  }
  return source;
}

async function collectFiles(root, directory, files, warnings, maxFiles, state) {
  if (files.length >= maxFiles) {
    state.limitReached = true;
    return;
  }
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
    if (files.length >= maxFiles) {
      state.limitReached = true;
      return;
    }
    if (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    const relative = toRelative(root, absolute);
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
      files.push({ absolute, relative, size: entryStat.size });
    }
  }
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
  for (const entry of entries.filter((candidate) => path.posix.basename(candidate.relative) === "package.json")) {
    if (entry.size > MAX_SOURCE_BYTES) continue;
    try {
      const parsed = JSON.parse(await readFile(entry.absolute, "utf8"));
      const directory = path.posix.dirname(entry.relative);
      packages.set(directory, {
        name: typeof parsed.name === "string" ? parsed.name : undefined,
        entryPoints: [parsed.types, parsed.module, parsed.main, typeof parsed.exports === "string" ? parsed.exports : null]
          .filter((value) => typeof value === "string"),
      });
    } catch (error) {
      warnings.push({
        code: "package-json-error",
        path: entry.relative,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (!packages.has(".")) packages.set(".", {});
  return packages;
}

async function readCompilerOptions(root, warnings, inventoryPaths) {
  const defaults = {
    allowJs: true,
    resolveJsonModule: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  let configPath = null;
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const candidate = path.join(root, name);
    if (!inventoryPaths.has(candidate)) continue;
    try {
      const candidateStat = await lstat(candidate);
      if (candidateStat.isFile() && !candidateStat.isSymbolicLink()) {
        configPath = candidate;
        break;
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        warnings.push({ code: "config-error", path: name, message: error.message });
      }
    }
  }
  if (!configPath) return { options: defaults, aliasPatterns: [], pathsBasePath: root };

  const loaded = await loadCompilerConfig(root, configPath, warnings, inventoryPaths, new Set(), 0);
  if (!loaded) return { options: defaults, aliasPatterns: [], pathsBasePath: root };
  const options = { ...defaults, ...loaded.options };
  return {
    options,
    aliasPatterns: Object.keys(options.paths ?? {}),
    pathsBasePath: loaded.pathsBasePath ?? options.baseUrl ?? root,
  };
}

async function loadCompilerConfig(root, configPath, warnings, inventoryPaths, visited, depth) {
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
  const parsed = ts.parseConfigFileTextToJson(configPath, text);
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
      continue;
    }
    const unresolved = path.resolve(path.dirname(configPath), inherited);
    if (!isWithin(root, unresolved)) {
      warnings.push({
        code: "config-extends-skipped",
        path: relativePath,
        message: `Inherited config was outside the repository: ${inherited}`,
      });
      continue;
    }
    const inheritedPath = await existingConfigPath(unresolved, inventoryPaths);
    if (!inheritedPath || !isWithin(root, inheritedPath)) {
      warnings.push({
        code: "config-extends-skipped",
        path: relativePath,
        message: `Inherited config was missing or outside the repository: ${inherited}`,
      });
      continue;
    }
    const parent = await loadCompilerConfig(root, inheritedPath, warnings, inventoryPaths, nextVisited, depth + 1);
    if (parent) {
      inheritedOptions = { ...inheritedOptions, ...parent.options };
      inheritedPathsBasePath = parent.pathsBasePath ?? inheritedPathsBasePath;
    }
  }

  const converted = ts.convertCompilerOptionsFromJson(
    parsed.config.compilerOptions ?? {},
    path.dirname(configPath),
    configPath,
  );
  for (const error of converted.errors) {
    warnings.push({
      code: "config-error",
      path: relativePath,
      message: ts.flattenDiagnosticMessageText(error.messageText, " "),
    });
  }
  const options = { ...inheritedOptions, ...converted.options };
  const declaresPaths = Object.hasOwn(parsed.config.compilerOptions ?? {}, "paths");
  return {
    options,
    pathsBasePath: declaresPaths
      ? converted.options.baseUrl ?? path.dirname(configPath)
      : inheritedPathsBasePath ?? converted.options.baseUrl ?? path.dirname(configPath),
  };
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

function extractDeclarations(sourceFile, filePath) {
  const symbols = [];
  const exports = new Set();
  const occurrences = new Map();

  function addSymbol(node, name, kind, parentId, inputs = [], output = "", parameterNodes = []) {
    const occurrenceKey = `${parentId ?? "file"}|${kind}|${name}`;
    const occurrence = (occurrences.get(occurrenceKey) ?? 0) + 1;
    occurrences.set(occurrenceKey, occurrence);
    const id = `${filePath}#${parentId ? `${parentId.split("#").at(-1)}:` : ""}${kind}:${name}:${occurrence}`;
    const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    symbols.push({
      id,
      name,
      kind,
      signature: signatureFor(node, name, inputs, output),
      inputs,
      parameters: parameterNodes.map((parameter) => ({
        name: parameter.name.getText(sourceFile),
        type: parameter.type?.getText(sourceFile) ?? null,
        optional: Boolean(parameter.questionToken || parameter.initializer),
        rest: Boolean(parameter.dotDotDotToken),
        default: parameter.initializer?.getText(sourceFile) ?? null,
      })),
      output,
      doc: documentationFor(node),
      line: start,
      endLine: end,
      ...(parentId ? { parentId } : {}),
    });
    return id;
  }

  function visit(node, parentId) {
    let nextParent = parentId;
    const defaultDeclaration = node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(node) && (node.name || defaultDeclaration)) {
      const inputs = node.parameters.map((parameter) => parameter.getText(sourceFile));
      nextParent = addSymbol(
        node,
        node.name?.text ?? "default",
        "function",
        parentId,
        inputs,
        node.type?.getText(sourceFile) ?? "inferred",
        node.parameters,
      );
    } else if (ts.isClassDeclaration(node) && node.name) {
      nextParent = addSymbol(node, node.name.text, "class", parentId, [], node.name.text);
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
      || ts.isPropertyAssignment(node) || ts.isExportAssignment(node)) {
      const value = ts.isExportAssignment(node) ? node.expression : node.initializer;
      if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) {
        const name = ts.isExportAssignment(node) ? (node.isExportEquals ? "export=" : "default") : node.name.getText(sourceFile);
        nextParent = addSymbol(
          node, name, ts.isArrowFunction(value) ? "arrow" : "function", parentId,
          value.parameters.map((parameter) => parameter.getText(sourceFile)),
          value.type?.getText(sourceFile) ?? node.type?.getText(sourceFile) ?? "inferred", value.parameters,
        );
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
  return { symbols, exports: [...exports].sort(), exportRecords: collectExportRecords(sourceFile) };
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

function extractReferences(sourceFile) {
  const references = [];
  const declarationFile = sourceFile.isDeclarationFile;
  const add = (node, specifier, kind, typeOnly, bindings = [], computed = false) => {
    if (typeof specifier !== "string") return;
    references.push({
      specifier,
      kind,
      typeOnly,
      bindings,
      computed,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    });
  };

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const specifier = literalText(node.moduleSpecifier);
      const groups = importBindingGroups(node.importClause);
      if (declarationFile) {
        add(node, specifier, "import", true, groups.flatMap((group) => group.bindings));
      } else {
        for (const group of groups) add(node, specifier, "import", group.typeOnly, group.bindings);
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(
        node,
        literalText(node.moduleReference.expression),
        "require",
        declarationFile || Boolean(node.isTypeOnly),
        [node.name.text],
      );
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const elements = node.exportClause && ts.isNamedExports(node.exportClause)
        ? node.exportClause.elements
        : [];
      if (declarationFile || node.isTypeOnly) {
        add(node, literalText(node.moduleSpecifier), "reexport", true, elements.map((element) => element.name.text));
      } else if (!elements.length) {
        add(node, literalText(node.moduleSpecifier), "reexport", false, []);
      } else {
        const typeBindings = elements.filter((element) => element.isTypeOnly).map((element) => element.name.text);
        const valueBindings = elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text);
        if (valueBindings.length) add(node, literalText(node.moduleSpecifier), "reexport", false, valueBindings);
        if (typeBindings.length) add(node, literalText(node.moduleSpecifier), "reexport", true, typeBindings);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const literal = literalText(node.arguments[0]);
      add(node, literal ?? node.arguments[0].getText(sourceFile), "dynamic", declarationFile, [], literal === undefined);
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length >= 1
    ) {
      const literal = literalText(node.arguments[0]);
      add(node, literal ?? node.arguments[0].getText(sourceFile), "require", declarationFile, [], literal === undefined);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return references;
}

function resolveReference(specifier, fromFile, root, config, knownFiles, packageDirectories) {
  if (BUILT_INS.has(specifier)) return { to: null, status: "external" };
  const manual = resolveKnownFile(specifier, fromFile, knownFiles);
  if (manual) return { to: manual, status: "resolved" };

  for (const base of aliasCandidates(specifier, config, root)) {
    const candidate = resolveKnownBase(base, knownFiles);
    if (candidate) return { to: candidate, status: "resolved" };
  }
  const workspaceResolution = resolveWorkspacePackage(specifier, packageDirectories, knownFiles);
  if (workspaceResolution) return workspaceResolution;
  if (config.options.baseUrl && !specifier.startsWith(".") && !specifier.startsWith("/")) {
    const absolute = path.resolve(config.options.baseUrl, specifier);
    if (isWithin(root, absolute)) {
      const candidate = resolveKnownBase(toRelative(root, absolute), knownFiles);
      if (candidate) return { to: candidate, status: "resolved" };
    }
  }

  const shouldBeInternal = specifier === ""
    || specifier.startsWith(".")
    || specifier.startsWith("#")
    || config.aliasPatterns.some((pattern) => aliasMatches(pattern, specifier));
  return { to: null, status: shouldBeInternal ? "unresolved" : "external" };
}

function resolveWorkspacePackage(specifier, packageDirectories, knownFiles) {
  const packages = [...packageDirectories]
    .filter(([, details]) => typeof details.name === "string" && details.name.length > 0)
    .sort((left, right) => right[1].name.length - left[1].name.length);
  for (const [packagePath, details] of packages) {
    if (specifier !== details.name && !specifier.startsWith(`${details.name}/`)) continue;
    const subpath = specifier === details.name ? "" : specifier.slice(details.name.length + 1);
    const prefix = packagePath === "." ? "" : `${packagePath}/`;
    const bases = subpath
      ? [`${prefix}${subpath}`]
      : [
        ...(details.entryPoints ?? []).map((entry) => path.posix.normalize(`${prefix}${entry.replace(/^\.\//, "")}`)),
        `${prefix}index`,
      ];
    for (const base of bases) {
      const candidate = resolveKnownBase(base, knownFiles);
      if (candidate) return { to: candidate, status: "resolved" };
    }
    return { to: null, status: "unresolved" };
  }
  return null;
}

function resolveKnownFile(specifier, fromFile, knownFiles) {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  return resolveKnownBase(base, knownFiles);
}

function resolveKnownBase(base, knownFiles) {
  const extension = path.posix.extname(base).toLowerCase();
  const candidates = [
    base,
  ];
  if ([".js", ".jsx"].includes(extension)) {
    const stem = base.slice(0, -extension.length);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`);
  } else if (extension === ".mjs") {
    candidates.push(`${base.slice(0, -4)}.mts`, `${base.slice(0, -4)}.d.mts`);
  } else if (extension === ".cjs") {
    candidates.push(`${base.slice(0, -4)}.cts`, `${base.slice(0, -4)}.d.cts`);
  } else if (!extension) {
    candidates.push(
      ...SUPPORTED_EXTENSIONS.keys().map((candidateExtension) => `${base}${candidateExtension}`),
      ...SUPPORTED_EXTENSIONS.keys().map((candidateExtension) => `${base}/index${candidateExtension}`),
      `${base}.json`,
      `${base}/index.json`,
    );
  }
  return candidates.find((candidate) => knownFiles.has(candidate)) ?? null;
}

function aliasCandidates(specifier, config, root) {
  const candidates = [];
  for (const [pattern, replacements] of Object.entries(config.options.paths ?? {})) {
    if (!Array.isArray(replacements)) continue;
    const wildcard = aliasWildcard(pattern, specifier);
    if (wildcard === null) continue;
    for (const replacement of replacements) {
      const mapped = replacement.replace("*", wildcard);
      const absolute = path.resolve(config.pathsBasePath ?? root, mapped);
      if (isWithin(root, absolute)) candidates.push(toRelative(root, absolute));
    }
  }
  return candidates;
}

function aliasWildcard(pattern, specifier) {
  if (!pattern.includes("*")) return pattern === specifier ? "" : null;
  const [prefix, suffix] = pattern.split("*");
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return null;
  return specifier.slice(prefix.length, specifier.length - suffix.length);
}

function importBindingGroups(importClause) {
  if (!importClause) return [{ typeOnly: false, bindings: [] }];
  if (importClause.isTypeOnly) {
    const bindings = [];
    if (importClause.name) bindings.push(importClause.name.text);
    if (importClause.namedBindings) {
      if (ts.isNamespaceImport(importClause.namedBindings)) {
        bindings.push(importClause.namedBindings.name.text);
      } else {
        bindings.push(...importClause.namedBindings.elements.map((element) => element.name.text));
      }
    }
    return [{ typeOnly: true, bindings }];
  }

  const valueBindings = importClause.name ? [importClause.name.text] : [];
  const typeBindings = [];
  if (importClause.namedBindings) {
    if (ts.isNamespaceImport(importClause.namedBindings)) {
      valueBindings.push(importClause.namedBindings.name.text);
    } else {
      for (const element of importClause.namedBindings.elements) {
        (element.isTypeOnly ? typeBindings : valueBindings).push(element.name.text);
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

function isSensitivePath(relative) {
  const lower = relative.toLowerCase();
  const basename = path.posix.basename(lower);
  return (
    basename === ".npmrc" ||
    basename === ".pnpmrc" ||
    basename === ".netrc" ||
    basename === ".pypirc" ||
    basename === ".yarnrc" ||
    basename === ".yarnrc.yml" ||
    basename === ".git-credentials" ||
    basename === "credentials" ||
    basename === "id_rsa" ||
    basename === "id_dsa" ||
    basename === "id_ecdsa" ||
    basename === "id_ed25519" ||
    basename === ".env" ||
    basename.startsWith(".env.") ||
    /\.(?:key|pem|p12|pfx)$/.test(basename) ||
    /^(?:auth|client[-_]secret|service[-_]account|credentials)\.json$/.test(basename) ||
    /(?:^|\/)\.docker\/config\.json$/.test(lower) ||
    /(?:^|\/)(?:secrets?|credentials)(?:\.|\/|$)/.test(lower)
  );
}

export function isReadableSourcePath(relative) {
  const normalized = String(relative).replaceAll("\\", "/");
  if (isSensitivePath(normalized)) return false;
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

function aliasMatches(pattern, specifier) {
  if (!pattern.includes("*")) return pattern === specifier;
  const [prefix, suffix] = pattern.split("*");
  return specifier.startsWith(prefix) && specifier.endsWith(suffix);
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function positiveLimit(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function toRelative(root, absolute) {
  const relative = path.relative(root, absolute).split(path.sep).join("/");
  return relative || ".";
}
