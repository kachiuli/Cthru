import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import ts from "typescript";

import { scanRepository } from "../src/analysis/scanner.js";
import { resolutionSummary } from "../src/resolution-status.js";
import { potetoCheck } from "../src/server/poteto-check.js";
import { parseRule } from "../src/server/rules.js";
import { temporaryDirectory } from "../scripts/temporary-subject.mjs";

const run = promisify(execFile);

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

function parsedOptions(root, configName) {
  const configPath = path.join(root, configName);
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(loaded.error, undefined);
  return ts.parseJsonConfigFileContent(loaded.config, ts.sys, path.dirname(configPath), {}, configPath).options;
}

function typescriptTarget(root, importer, specifier, options) {
  const resolved = ts.resolveModuleName(
    specifier,
    path.join(root, ...importer.split("/")),
    options,
    ts.sys,
  ).resolvedModule?.resolvedFileName;
  return resolved ? path.relative(root, resolved).replaceAll("\\", "/") : null;
}

test("case-only relative import mismatches retain the actual source spelling without establishing a dependency", async (t) => {
  const root = await temporaryDirectory(t, "cthru-case-sensitive-");
  await write(root, "src/app.ts", "import './foo.js';\nimport './absent.js';\nimport './Foo.js';\n");
  await write(root, "src/Foo.ts", "export const value = 1;\n");
  const { edges } = await scanRepository(root);
  const mismatched = edges.find(edge => edge.specifier === "./foo.js");
  assert.equal(mismatched.resolution, "unresolved");
  assert.equal(mismatched.targetId, null);
  assert.equal(mismatched.reason, "relative-path-case-mismatch");
  assert.deepEqual(mismatched.association.candidatePaths, ["src/Foo.ts"]);
  assert.equal(edges.find(edge => edge.specifier === "./absent.js").reason, "relative-target-missing");
  assert.equal(edges.find(edge => edge.specifier === "./Foo.js").to, "src/Foo.ts");
});

test("package export wildcard precedence matches Node's longest pattern prefix", async (t) => {
  const root = await temporaryDirectory(t, "cthru-export-pattern-");
  await write(root, "package.json", JSON.stringify({
    name: "@fixture/patterns",
    type: "module",
    exports: {
      "./*longsuffix": "./dist/suffix.js",
      "./core/*": "./dist/prefix.js",
      "./empty*.js": "./dist/suffix.js",
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext", moduleResolution: "NodeNext", rootDir: "src", outDir: "dist",
    },
  }));
  await write(root, "src/suffix.ts", "export default 'suffix';\n");
  await write(root, "src/prefix.ts", "export default 'prefix';\n");
  await write(root, "src/app.ts", "import value from '@fixture/patterns/core/longsuffix'; export { value };\nimport '@fixture/patterns/empty.js';\n");
  await write(root, "dist/suffix.js", "export default 'suffix';\n");
  await write(root, "dist/prefix.js", "export default 'prefix';\n");
  await write(root, "probe.mjs", "import value from '@fixture/patterns/core/longsuffix'; console.log(value);\n");

  const node = await run(process.execPath, [path.join(root, 'probe.mjs')], { cwd: root, encoding: 'utf8' });
  assert.equal(node.stdout.trim(), 'prefix');
  await write(root, "missing.mjs", "import '@fixture/patterns/empty.js';\n");
  await assert.rejects(run(process.execPath, ['missing.mjs'], {cwd:root}), /ERR_PACKAGE_PATH_NOT_EXPORTED/);
  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find(candidate => candidate.specifier === '@fixture/patterns/core/longsuffix');
  assert.equal(edge.to, 'src/prefix.ts');
  assert.equal(edge.association.exportTarget, './dist/prefix.js');
  assert.equal(snapshot.edges.find(candidate => candidate.specifier.endsWith('/empty.js')).targetId, null);
});

test("runtime relative imports select implementations while erased imports may select declarations", async (t) => {
  const root = await temporaryDirectory(t, "cthru-runtime-relative-");
  await write(root, "package.json", JSON.stringify({ name: "runtime-relative", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", allowJs: true },
  }));
  await write(root, "src/app.ts", [
    "import { value } from './impl.js';",
    "import type { Shape } from './types.js';",
    "export const result: Shape = { value: value() };",
  ].join("\n"));
  await write(root, "src/impl.js", "export const value = () => 1;\n");
  await write(root, "src/impl.d.ts", "export declare const value: () => number;\n");
  await write(root, "src/types.d.ts", "export interface Shape { value: number }\n");

  const snapshot = await scanRepository(root);
  const runtime = snapshot.edges.find((edge) => edge.specifier === "./impl.js" && edge.moduleLoad === "runtime");
  const erased = snapshot.edges.find((edge) => edge.specifier === "./types.js" && edge.moduleLoad === "erased");
  assert.equal(runtime.to, "src/impl.js");
  assert.equal(erased.to, "src/types.d.ts");

  const rule = parseRule(`
id: runtime-boundary
title: Keep the implementation behind its public API
requirement: The application must not load the implementation directly.
categories: [Static analysis]
scope: { include: [src/app.ts], exclude: [] }
rationale: Preserve the runtime boundary.
check: { kind: forbid-import, targets: [src/impl.js] }
`);
  const check = potetoCheck({ snapshot, rules: [rule], project: { projectId: "fixture", ci: "all" } });
  assert.equal(check.status, "failed");
  assert.equal(check.exitCode, 4);
  assert.equal(check.confirmed.total, 1);
});

test("a referenced TypeScript project owns its included files and supplies aliases", async (t) => {
  const root = await temporaryDirectory(t, "cthru-project-reference-");
  await write(root, "package.json", JSON.stringify({ name: "project-reference", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    files: [],
    references: [{ path: "./tsconfig.app.json" }],
  }));
  await write(root, "tsconfig.app.json", JSON.stringify({
    compilerOptions: {
      composite: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: { "@data": ["src/data.ts"] },
    },
    include: ["src"],
  }));
  await write(root, "src/app.ts", "import { value } from '@data'; export const result = value;\n");
  await write(root, "src/data.ts", "export const value = 1;\n");
  await write(root, "src/data-next.ts", "export const value = 2;\n");

  assert.equal(
    typescriptTarget(root, "src/app.ts", "@data", parsedOptions(root, "tsconfig.app.json")),
    "src/data.ts",
  );
  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => candidate.specifier === "@data");
  assert.equal(edge.to, "src/data.ts");
  assert.equal(edge.configContext.path, "tsconfig.app.json");
  assert.equal(edge.configContext.complete, true);
  assert.equal(snapshot.dependencyResolutionComplete, true);

  await write(root, "tsconfig.app.json", JSON.stringify({
    compilerOptions: {
      composite: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: { "@data": ["src/data-next.ts"] },
    },
    include: ["src"],
  }));
  const refreshed = await scanRepository(root);
  assert.notEqual(refreshed.revision, snapshot.revision);
  assert.equal(refreshed.edges.find((candidate) => candidate.specifier === "@data").to, "src/data-next.ts");
});

test("a missing referenced TypeScript project leaves dependency coverage incomplete", async (t) => {
  const root = await temporaryDirectory(t, "cthru-missing-reference-");
  await write(root, "package.json", JSON.stringify({ name: "missing-reference", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    files: [],
    references: [{ path: "./tsconfig.missing.json" }],
  }));
  await write(root, "src/app.ts", "import { value } from '@data'; export const result = value;\n");

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => candidate.specifier === "@data");
  assert.equal(edge.resolutionKind, "missing-config");
  assert.equal(snapshot.dependencyResolutionComplete, false);
  assert.ok(snapshot.warnings.some((warning) => warning.code === "config-reference-skipped"));
});

test("a compiler config does not claim excluded importers when no project references exist", async (t) => {
  const root = await temporaryDirectory(t, "cthru-config-membership-");
  await write(root, "package.json", JSON.stringify({ name: "config-membership", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: { "@data": ["src/data.ts"] },
    },
    include: ["src/**/*.ts"],
    exclude: ["scripts/**"],
  }));
  await write(root, "src/data.ts", "export const value = 'data';\n");
  await write(root, "scripts/job.ts", "import { value } from '@data'; export { value };\n");

  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, path.dirname(configPath), {}, configPath);
  assert.equal(parsed.fileNames.includes(path.join(root, "scripts/job.ts")), false);

  const snapshot = await scanRepository(root);
  const job = snapshot.files.find((file) => file.path === "scripts/job.ts");
  const edge = snapshot.edges.find((candidate) => candidate.from === "scripts/job.ts");
  assert.equal(job.configContext.status, "missing");
  assert.equal(job.configContext.reason, "file-excluded-from-project");
  assert.deepEqual(job.configContext.excludedProjectPaths, ["tsconfig.json"]);
  assert.equal(edge.targetId, null);
  assert.equal(edge.resolutionKind, "missing-config");
  assert.equal(edge.configContext.reason, "file-excluded-from-project");
  assert.deepEqual(edge.configContext.excludedProjectPaths, ["tsconfig.json"]);
  const contextWarning = snapshot.warnings.find((warning) => warning.code === "config-context-missing");
  assert.match(contextWarning?.message ?? "", /1 analyzed source file contains a bare import/);
  assert.match(contextWarning?.message ?? "", /outside a nearby project's files\/include\/exclude selection/);
  assert.match(contextWarning?.message ?? "", /leaves the target unresolved/);
  assert.equal(snapshot.literalResolutionComplete, false);
});

test("an unresolved test import retains an ancestor development declaration as evidence", async (t) => {
  const root = await temporaryDirectory(t, "cthru-ancestor-declaration-");
  await write(root, "package.json", JSON.stringify({
    name: "ancestor-declaration",
    private: true,
    workspaces: ["packages/*"],
    devDependencies: { vitest: "^3.0.0", unlocked: "^1.0.0" },
  }));
  await write(root, "packages/web/package.json", JSON.stringify({ name: "@fixture/web" }));
  await write(root, "pnpm-lock.yaml", [
    "lockfileVersion: '9.0'",
    "importers:",
    "  .:",
    "    devDependencies:",
    "      vitest:",
    "        specifier: ^3.0.0",
    "        version: 3.2.4",
  ].join("\n"));
  await write(root, "packages/web/tsconfig.json", JSON.stringify({
    compilerOptions: { module: "ESNext", moduleResolution: "Bundler" },
    include: ["src/**/*.ts"],
  }));
  await write(root, "packages/web/src/value.ts", "export const value = true;\n");
  await write(root, "packages/web/test/value.test.ts", [
    "import { test } from 'vitest';",
    "import unlocked from 'unlocked';",
    "test('value', () => unlocked);",
  ].join("\n"));

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => candidate.specifier === "vitest");
  assert.equal(edge.resolutionKind, "ancestor-package-dependency");
  assert.equal(edge.resolution, "external");
  assert.equal(edge.externalKind, "locked-ancestor-package");
  assert.equal(edge.configurationContextIncomplete, true);
  assert.equal(edge.targetId, null);
  assert.deepEqual(edge.dependencyDeclarationCandidates, [{
    packageName: "vitest",
    packagePath: ".",
    manifestPath: "package.json",
    field: "devDependencies",
    specifier: "^3.0.0",
    workspaceProtocol: false,
    lockfileDeclaration: {
      path: "pnpm-lock.yaml",
      importerPath: ".",
      field: "devDependencies",
      specifier: "^3.0.0",
      version: "3.2.4",
    },
  }]);
  const unlocked = snapshot.edges.find((candidate) => candidate.specifier === "unlocked");
  assert.equal(unlocked.resolutionKind, "missing-config");
  assert.equal(unlocked.resolution, "unresolved",
    "a manifest candidate without matching lockfile evidence remains unresolved");
  assert.equal(snapshot.literalResolutionComplete, false,
    "locked package availability does not certify the missing compiler-project context");
  assert.equal(snapshot.coverage.unresolvedConfigWithDeclarationCandidates, 1);
  assert.equal(snapshot.coverage.unresolvedConfig, 1);
  assert.equal(snapshot.coverage.incompleteConfigReferences, 2);
  assert.equal(snapshot.coverage.lockedAncestorPackageReferences, 1);
  assert.match(resolutionSummary(snapshot), /1 locked ancestor-package reference has incomplete compiler-project context/);
});

test("a named TypeScript project supplies the configuration for files excluded by the main project", async (t) => {
  const root = await temporaryDirectory(t, "cthru-named-project-");
  await write(root, "package.json", JSON.stringify({ name: "named-project", type: "module" }));
  await write(root, "tsconfig.base.json", JSON.stringify({
    compilerOptions: {
      module: "ESNext", moduleResolution: "Bundler", baseUrl: ".",
      paths: { "#fixture": ["src/fixture.ts"] },
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    extends: "./tsconfig.base.json",
    include: ["src/**/*.ts"],
    exclude: ["src/**/*.test.ts"],
  }));
  await write(root, "tsconfig.tests.json", JSON.stringify({
    extends: "./tsconfig.base.json",
    include: ["src/**/*.test.ts"],
  }));
  await write(root, "src/fixture.ts", "export const value = 1;\n");
  await write(root, "src/fixture.test.ts", "import { value } from '#fixture'; export { value };\n");
  await write(root, "tools/loose.ts", "import { value } from '#fixture'; export { value };\n");

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find(candidate => candidate.specifier === "#fixture");
  assert.equal(edge.to, "src/fixture.ts");
  assert.equal(edge.resolutionKind, "tsconfig-path");
  assert.equal(edge.configContext.path, "tsconfig.tests.json");
  const loose = snapshot.edges.find(candidate => candidate.from === "tools/loose.ts");
  assert.equal(loose.resolutionKind, "missing-config",
    "a compiler-options-only base file is inheritance input, not an implicit project");
});

test("an options-only named project remains active when a later config references it", async (t) => {
  const root = await temporaryDirectory(t, "cthru-referenced-options-project-");
  await write(root, "package.json", JSON.stringify({ name: "referenced-options", type: "module" }));
  // Lexical discovery sees this file before tsconfig.json.
  await write(root, "tsconfig.app.json", JSON.stringify({
    compilerOptions: {
      composite: true, module: "ESNext", moduleResolution: "Bundler", baseUrl: ".",
      paths: { "#fixture": ["src/fixture.ts"] },
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    files: [], references: [{ path: "./tsconfig.app.json" }],
  }));
  await write(root, "src/fixture.ts", "export const value = 1;\n");
  await write(root, "src/app.ts", "import { value } from '#fixture'; export { value };\n");

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find(candidate => candidate.specifier === "#fixture");
  assert.equal(edge.to, "src/fixture.ts");
  assert.equal(edge.configContext.path, "tsconfig.app.json");
});

test("an unreferenced malformed named config cannot shadow the valid project", async (t) => {
  const root = await temporaryDirectory(t, "cthru-malformed-named-project-");
  await write(root, "package.json", JSON.stringify({ name: "malformed-project", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "ESNext", moduleResolution: "Bundler", baseUrl: ".",
      paths: { "#fixture": ["src/fixture.ts"] },
    },
  }));
  await write(root, "src/tsconfig.base.json", "{ invalid json");
  await write(root, "src/fixture.ts", "export const value = 1;\n");
  await write(root, "src/app.ts", "import { value } from '#fixture'; export { value };\n");

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find(candidate => candidate.specifier === "#fixture");
  assert.equal(edge.to, "src/fixture.ts");
  assert.equal(edge.configContext.path, "tsconfig.json");
  assert.ok(snapshot.warnings.some(warning =>
    warning.code === "config-error" && warning.path === "src/tsconfig.base.json"));
});

test("project ownership follows explicit and inherited membership without choosing a conflicting sibling", async (t) => {
  const root = await temporaryDirectory(t, "cthru-multi-project-reference-");
  await write(root, "package.json", JSON.stringify({ name: "multi-project-reference", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    files: [],
    references: [
      { path: "./packages/a" },
      { path: "./packages/b" },
      { path: "./packages/c" },
    ],
  }));
  await write(root, "packages/a/tsconfig.json", JSON.stringify({
    compilerOptions: {
      composite: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: { "@data": ["data.ts"] },
    },
    files: ["../../shared/conflict.ts", "../../shared/only-a.ts"],
  }));
  await write(root, "packages/b/tsconfig.json", JSON.stringify({
    compilerOptions: {
      composite: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: { "@data": ["data.ts"] },
    },
    files: ["../../shared/conflict.ts"],
  }));
  await write(root, "configs/base.json", JSON.stringify({
    files: ["../shared/inherited-explicit.ts"],
    include: ["../shared/inherited"],
    exclude: ["../shared/inherited/excluded"],
  }));
  await write(root, "packages/c/tsconfig.json", JSON.stringify({
    extends: "../../configs/base.json",
    compilerOptions: {
      composite: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: { "@inherited": ["data.ts"] },
    },
  }));
  await write(root, "packages/a/data.ts", "export const value = 'a';\n");
  await write(root, "packages/b/data.ts", "export const value = 'b';\n");
  await write(root, "packages/c/data.ts", "export const value = 'c';\n");
  await write(root, "shared/conflict.ts", "import { value } from '@data'; export { value };\n");
  await write(root, "shared/only-a.ts", "import { value } from '@data'; export { value };\n");
  await write(root, "shared/inherited/app.ts", "import { value } from '@inherited'; export { value };\n");
  await write(root, "shared/inherited-explicit.ts", "import { value } from '@inherited'; export { value };\n");
  await write(root, "shared/inherited/excluded/app.ts", "import { value } from '@inherited'; export { value };\n");

  const snapshot = await scanRepository(root);
  const edge = (from) => snapshot.edges.find((candidate) => candidate.from === from);
  assert.equal(edge("shared/only-a.ts").to, "packages/a/data.ts");
  assert.equal(edge("shared/only-a.ts").configContext.path, "packages/a/tsconfig.json");
  assert.equal(edge("shared/inherited/app.ts").to, "packages/c/data.ts");
  assert.equal(edge("shared/inherited-explicit.ts").to, "packages/c/data.ts");

  const conflict = edge("shared/conflict.ts");
  assert.equal(conflict.targetId, null);
  assert.equal(conflict.resolutionKind, "config-incomplete");
  assert.equal(conflict.configContext.status, "ambiguous");
  assert.deepEqual(conflict.configContext.candidatePaths, [
    "packages/a/tsconfig.json",
    "packages/b/tsconfig.json",
  ]);
  const excluded = edge("shared/inherited/excluded/app.ts");
  assert.equal(excluded.targetId, null);
  assert.equal(excluded.resolutionKind, "missing-config");
  assert.equal(snapshot.dependencyResolutionComplete, false);
});

test("multiple config inheritance merges file-selection fields and preserves path/baseUrl provenance", async (t) => {
  const root = await temporaryDirectory(t, "cthru-multiple-extends-provenance-");
  await write(root, "package.json", JSON.stringify({ name: "multiple-extends", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    files: [],
    references: [{ path: "./project" }],
  }));
  await write(root, "configs/a.json", JSON.stringify({
    compilerOptions: {
      baseUrl: ".",
      paths: { "@value/*": ["lib/*"] },
    },
    include: ["../src"],
  }));
  await write(root, "configs/b.json", JSON.stringify({
    exclude: ["../src/excluded"],
  }));
  await write(root, "configs/c.json", JSON.stringify({
    compilerOptions: { strict: true },
    files: [],
  }));
  await write(root, "project/tsconfig.json", JSON.stringify({
    extends: ["../configs/a.json", "../configs/b.json", "../configs/c.json"],
    compilerOptions: { composite: true, module: "ESNext", moduleResolution: "Bundler" },
  }));
  await write(root, "src/app.ts", "import { value } from '@value/item'; export { value };\n");
  await write(root, "src/excluded/skip.ts", "import { value } from '@value/item'; export { value };\n");
  await write(root, "configs/lib/item.ts", "export const value = 'correct';\n");
  await write(root, "project/lib/item.ts", "export const value = 'wrong';\n");

  const configPath = path.join(root, "project/tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, path.dirname(configPath), {}, configPath);
  assert.deepEqual(
    parsed.fileNames.map((filename) => path.relative(root, filename).replaceAll("\\", "/")),
    ["src/app.ts"],
  );

  assert.equal(
    typescriptTarget(root, "src/app.ts", "@value/item", parsedOptions(root, "project/tsconfig.json")),
    "configs/lib/item.ts",
  );
  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => candidate.from === "src/app.ts");
  assert.equal(edge.configContext.path, "project/tsconfig.json");
  assert.equal(edge.configContext.complete, true);
  assert.equal(edge.to, "configs/lib/item.ts");
  const excluded = snapshot.edges.find((candidate) => candidate.from === "src/excluded/skip.ts");
  assert.equal(excluded.targetId, null);
  assert.equal(excluded.resolutionKind, "missing-config");
  assert.equal(snapshot.literalResolutionComplete, false);
});

test("an explicit declaration-file specifier cannot certify a runtime dependency", async (t) => {
  const root = await temporaryDirectory(t, "cthru-explicit-declaration-runtime-");
  await write(root, "package.json", JSON.stringify({ name: "declaration-runtime", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { module: "ESNext", moduleResolution: "Bundler", allowImportingTsExtensions: true },
  }));
  await write(root, "src/app.ts", "import './contract.d.ts';\n");
  await write(root, "src/contract.d.ts", "export declare const value: number;\n");

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => candidate.specifier === "./contract.d.ts");
  assert.equal(edge.moduleLoad, "runtime");
  assert.equal(edge.targetId, null);
  assert.equal(edge.resolutionKind, "relative-unresolved");
  assert.equal(snapshot.dependencyResolutionComplete, false);
});

test("package imports remain available after the selected paths replacement misses", async (t) => {
  const root = await temporaryDirectory(t, "cthru-path-package-fallback-");
  await write(root, "package.json", JSON.stringify({
    name: "path-package-fallback",
    type: "module",
    imports: {
      "#data": "./src/data.js",
      "#only": "./src/only.js",
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      baseUrl: ".",
      paths: { "*": ["overrides/*"] },
    },
  }));
  await write(root, "src/app.ts", [
    "import { value } from '#data';",
    "import type { Shape } from '#data';",
    "import '#only';",
    "import type { Only } from '#only';",
    "export const result: Shape = { value };",
  ].join("\n"));
  await write(root, "src/data.js", "export const value = 1;\n");
  await write(root, "src/data.d.ts", [
    "export declare const value: number;",
    "export interface Shape { value: number }",
  ].join("\n"));
  await write(root, "src/only.d.ts", "export interface Only { id: string }\n");

  assert.equal(
    typescriptTarget(root, "src/app.ts", "#data", parsedOptions(root, "tsconfig.json")),
    "src/data.d.ts",
  );
  const snapshot = await scanRepository(root);
  const edges = snapshot.edges.filter((candidate) => candidate.specifier === "#data");
  const runtime = edges.find((candidate) => candidate.moduleLoad === "runtime");
  const erased = edges.find((candidate) => candidate.moduleLoad === "erased");
  assert.equal(runtime.to, "src/data.js");
  assert.equal(runtime.resolutionKind, "package-import");
  assert.equal(erased.to, "src/data.d.ts");
  assert.equal(erased.resolutionKind, "package-import");
  const only = snapshot.edges.filter((candidate) => candidate.specifier === "#only");
  assert.equal(only.find((candidate) => candidate.moduleLoad === "runtime").targetId, null);
  assert.equal(only.find((candidate) => candidate.moduleLoad === "runtime").reason, "package-import-target-missing");
  assert.equal(only.find((candidate) => candidate.moduleLoad === "erased").to, "src/only.d.ts");
  assert.equal(snapshot.dependencyResolutionComplete, false);
});

test("multi-dot TypeScript projects keep priority when the inventory is capped", async (t) => {
  const root = await temporaryDirectory(t, "cthru-multi-dot-project-priority-");
  await write(root, "aaa.md", "ordinary documentation\n");
  await write(root, "main.ts", "import { value } from '@fixture/value'; export { value };\n");
  await write(root, "value.ts", "export const value = 1;\n");
  await write(root, "tsconfig.web.test.json", JSON.stringify({
    compilerOptions: {
      module: "ESNext", moduleResolution: "Bundler", baseUrl: ".",
      paths: { "@fixture/*": ["./*"] },
    },
    include: ["*.ts"],
  }));
  const snapshot = await scanRepository(root, { maxFiles: 3 });
  assert.equal(snapshot.coverage.inventoryTruncated, true);
  assert.ok(snapshot.files.some(file => file.path === "tsconfig.web.test.json"));
  const edge = snapshot.edges.find(candidate => candidate.specifier === "@fixture/value");
  assert.equal(edge?.to, "value.ts");
  assert.equal(edge?.resolution, "internal");

  const tightlyCapped = await scanRepository(root, { maxFiles: 2 });
  assert.ok(tightlyCapped.files.some(file => file.path === "tsconfig.web.test.json"),
    "a later source must not evict the project configuration");
});

test("package manifests keep priority when the inventory is capped", async (t) => {
  const root = await temporaryDirectory(t, "cthru-package-manifest-priority-");
  await write(root, "a/main.ts", "export const value = 1;\n");
  await write(root, "package.json", JSON.stringify({ name: "manifest-priority" }));

  const snapshot = await scanRepository(root, { maxFiles: 1 });
  assert.deepEqual(snapshot.files.map(file => file.path), ["package.json"]);
  assert.match(snapshot.warnings.find(warning => warning.code === "file-limit-reached")?.message ?? "",
    /increase maxFiles/i);
});

test("generated-directory casing follows the host filesystem semantics", async (t) => {
  const root = await temporaryDirectory(t, "cthru-generated-directory-case-");
  for (const directory of [".GIT", "NODE_MODULES", "Dist", "src"])
    await write(root, `${directory}/entry.ts`, `export const value = ${JSON.stringify(directory)};\n`);
  let caseInsensitive = false;
  try { caseInsensitive = await realpath(path.join(root, "dist")) === await realpath(path.join(root, "Dist")); }
  catch { /* A case-sensitive filesystem has no lower-case alias. */ }
  const snapshot = await scanRepository(root);
  const paths = snapshot.files.map(file => file.path).sort();
  if (caseInsensitive) assert.deepEqual(paths, ["src/entry.ts"]);
  else assert.deepEqual(paths, [".GIT/entry.ts", "Dist/entry.ts", "NODE_MODULES/entry.ts", "src/entry.ts"]);
});

test("workspace exports keep runtime and type targets separate when declarations are adjacent", async (t) => {
  const root = await temporaryDirectory(t, "cthru-workspace-export-runtime-");
  await write(root, "package.json", JSON.stringify({ name: "workspace-export-runtime", private: true }));
  await write(root, "pnpm-workspace.yaml", "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
  await write(root, "packages/model/package.json", JSON.stringify({
    name: "@fixture/model",
    type: "module",
    exports: {
      ".": {
        types: "./src/index.d.ts",
        import: "./src/index.js",
      },
      "./only": {
        types: "./src/only.d.ts",
        import: "./src/only.js",
      },
    },
  }));
  await write(root, "packages/model/src/index.js", "export const value = 1;\n");
  await write(root, "packages/model/src/index.d.ts", [
    "export declare const value: number;",
    "export interface Shape { value: number }",
  ].join("\n"));
  await write(root, "packages/model/src/only.d.ts", "export interface Only { id: string }\n");
  await write(root, "packages/declaration-main/package.json", JSON.stringify({
    name: "@fixture/declaration-main",
    main: "./src/index.d.ts",
  }));
  await write(root, "packages/declaration-main/src/index.d.ts", "export declare const value: number;\n");
  await write(root, "apps/web/package.json", JSON.stringify({
    name: "@fixture/web",
    type: "module",
    dependencies: {
      "@fixture/model": "workspace:*",
      "@fixture/declaration-main": "workspace:*",
    },
  }));
  await write(root, "apps/web/tsconfig.json", JSON.stringify({
    compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" },
  }));
  await write(root, "apps/web/main.ts", [
    "import { value } from '@fixture/model';",
    "import type { Shape } from '@fixture/model';",
    "import '@fixture/model/only';",
    "import type { Only } from '@fixture/model/only';",
    "import '@fixture/declaration-main';",
    "export const result: Shape = { value };",
  ].join("\n"));

  const snapshot = await scanRepository(root);
  const edges = snapshot.edges.filter((candidate) => candidate.from === "apps/web/main.ts");
  const index = edges.filter((candidate) => candidate.specifier === "@fixture/model");
  assert.equal(index.find((candidate) => candidate.moduleLoad === "runtime").to, "packages/model/src/index.js");
  assert.equal(index.find((candidate) => candidate.moduleLoad === "erased").to, "packages/model/src/index.d.ts");
  const only = edges.filter((candidate) => candidate.specifier === "@fixture/model/only");
  assert.equal(only.find((candidate) => candidate.moduleLoad === "runtime").targetId, null);
  assert.equal(only.find((candidate) => candidate.moduleLoad === "runtime").reason, "export-target-not-in-inventory");
  assert.equal(only.find((candidate) => candidate.moduleLoad === "erased").to, "packages/model/src/only.d.ts");
  const declarationMain = edges.find((candidate) => candidate.specifier === "@fixture/declaration-main");
  assert.equal(declarationMain.targetId, null);
  assert.equal(declarationMain.reason, "workspace-target-missing");
});

test("output-to-source associations reject runtime declarations and retain type evidence", async (t) => {
  const root = await temporaryDirectory(t, "cthru-relative-output-runtime-");
  await write(root, "package.json", JSON.stringify({ name: "relative-output-runtime", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      rootDir: "src",
      outDir: "dist",
    },
  }));
  await write(root, "src/app.ts", [
    "import '../dist/runtime.js';",
    "export type Model = import('../dist/model.d.ts').Model;",
  ].join("\n"));
  await write(root, "src/runtime.d.ts", "export declare const runtime: true;\n");
  await write(root, "src/model.ts", "export interface Model { id: string }\n");

  const snapshot = await scanRepository(root);
  const runtime = snapshot.edges.find((candidate) => candidate.specifier === "../dist/runtime.js");
  const type = snapshot.edges.find((candidate) => candidate.specifier === "../dist/model.d.ts");
  assert.equal(runtime.moduleLoad, "runtime");
  assert.equal(runtime.targetId, null);
  assert.equal(runtime.resolutionKind, "relative-unresolved");
  assert.equal(type.moduleLoad, "erased");
  assert.equal(type.to, "src/model.ts");
  assert.equal(type.resolutionKind, "source-output");
});
