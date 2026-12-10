import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { scanRepository } from "../src/analysis/scanner.js";

const execFileAsync = promisify(execFile);

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

async function nodeProbe(root, relative, options = []) {
  return execFileAsync(process.execPath, [...options, path.join(root, ...relative.split("/"))], {
    cwd: root,
    encoding: "utf8",
  });
}

test("matches Node condition order and does not fall through a selected export branch", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-conditions-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({
    name: "@acme/conditions",
    type: "module",
    exports: {
      "./ordered": {
        default: "./dist/default.js",
        import: "./dist/import.js",
      },
      "./blocked": {
        import: null,
        require: "./dist/require.cjs",
      },
      "./missing": {
        import: "./dist/missing.js",
        require: "./dist/require.cjs",
      },
      "./typed": {
        types: "./dist/typed.d.ts",
        default: "./dist/typed.js",
      },
      "./custom": {
        browser: "./dist/browser.js",
        default: "./dist/default.js",
      },
      "./nested": {
        node: {
          development: "./dist/import.js",
          default: "./dist/nested.js",
        },
        default: "./dist/default.js",
      },
      "./array": ["../invalid.js", "./dist/array.js"],
      "./null-array": [null, "./dist/array.js"],
      "./missing-array": ["./dist/missing-array.js", "./dist/array.js"],
      "./escape": "./../outside.js",
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      rootDir: "src",
      outDir: "dist",
      customConditions: ["browser"],
    },
  }));
  await write(root, "src/default.ts", "export default 'default';\n");
  await write(root, "src/import.ts", "export default 'import';\n");
  await write(root, "src/require.cts", "export = 'require';\n");
  await write(root, "src/typed.ts", "export type Value = string; export default 'typed';\n");
  await write(root, "src/browser.ts", "export default 'browser';\n");
  await write(root, "src/nested.ts", "export default 'nested';\n");
  await write(root, "src/array.ts", "export default 'array';\n");
  await write(root, "src/importer.mts", [
    "import ordered from '@acme/conditions/ordered';",
    "import blocked from '@acme/conditions/blocked';",
    "import missing from '@acme/conditions/missing';",
    "import typed from '@acme/conditions/typed';",
    "import type { Value } from '@acme/conditions/typed';",
    "import custom from '@acme/conditions/custom';",
    "import nested from '@acme/conditions/nested';",
    "import array from '@acme/conditions/array';",
    "import nullArray from '@acme/conditions/null-array';",
    "import missingArray from '@acme/conditions/missing-array';",
    "import escape from '@acme/conditions/escape';",
    "export { ordered, blocked, missing, typed, custom, nested, array, nullArray, missingArray, escape };",
    "export type { Value };",
  ].join("\n"));
  await write(root, "src/importer.cts", "const blocked = require('@acme/conditions/blocked'); export = blocked;\n");

  // These emitted files are intentionally ignored by inventory. They let the
  // test compare our source association with Node's real package resolver.
  await write(root, "dist/default.js", "export default 'default';\n");
  await write(root, "dist/import.js", "export default 'import';\n");
  await write(root, "dist/require.cjs", "module.exports = 'require';\n");
  await write(root, "dist/typed.js", "export default 'typed';\n");
  await write(root, "dist/browser.js", "export default 'browser';\n");
  await write(root, "dist/nested.js", "export default 'nested';\n");
  await write(root, "dist/array.js", "export default 'array';\n");
  await write(root, "probe-ordered.mjs", "import value from '@acme/conditions/ordered'; console.log(value);\n");
  await write(root, "probe-blocked.mjs", "import '@acme/conditions/blocked';\n");
  await write(root, "probe-missing.mjs", "import '@acme/conditions/missing';\n");
  await write(root, "probe-require.cjs", "console.log(require('@acme/conditions/blocked'));\n");
  await write(root, "probe-custom.mjs", "import value from '@acme/conditions/custom'; console.log(value);\n");
  await write(root, "probe-array.mjs", "import value from '@acme/conditions/array'; console.log(value);\n");
  await write(root, "probe-null-array.mjs", "import value from '@acme/conditions/null-array'; console.log(value);\n");
  await write(root, "probe-missing-array.mjs", "import '@acme/conditions/missing-array';\n");
  await write(root, "probe-escape.mjs", "import '@acme/conditions/escape';\n");

  const orderedProbe = await nodeProbe(root, "probe-ordered.mjs");
  assert.equal(orderedProbe.stdout.trim(), "default");
  await assert.rejects(
    nodeProbe(root, "probe-blocked.mjs"),
    (error) => error.stderr.includes("ERR_PACKAGE_PATH_NOT_EXPORTED"),
  );
  await assert.rejects(
    nodeProbe(root, "probe-missing.mjs"),
    (error) => error.stderr.includes("ERR_MODULE_NOT_FOUND"),
  );
  const requireProbe = await nodeProbe(root, "probe-require.cjs");
  assert.equal(requireProbe.stdout.trim(), "require");
  assert.equal((await nodeProbe(root, "probe-custom.mjs")).stdout.trim(), "default");
  assert.equal((await nodeProbe(root, "probe-custom.mjs", ["--conditions=browser"])).stdout.trim(), "browser");
  assert.equal((await nodeProbe(root, "probe-array.mjs")).stdout.trim(), "array");
  assert.equal((await nodeProbe(root, "probe-null-array.mjs")).stdout.trim(), "array");
  await assert.rejects(
    nodeProbe(root, "probe-missing-array.mjs"),
    (error) => error.stderr.includes("ERR_MODULE_NOT_FOUND"),
  );
  await assert.rejects(
    nodeProbe(root, "probe-escape.mjs"),
    (error) => error.stderr.includes("ERR_INVALID_PACKAGE_TARGET"),
  );

  const snapshot = await scanRepository(root);
  const importEdges = snapshot.edges.filter((edge) => edge.from === "src/importer.mts");
  const edge = (specifier, predicate = () => true) => importEdges.find((candidate) => (
    candidate.specifier === specifier && predicate(candidate)
  ));

  const ordered = edge("@acme/conditions/ordered");
  assert.equal(ordered.resolution, "internal");
  assert.equal(ordered.targetId, "file:src%2Fdefault.ts");
  assert.equal(ordered.association.exportTarget, "./dist/default.js");
  assert.deepEqual(ordered.association.exportConditions, ["default"]);

  const blocked = edge("@acme/conditions/blocked");
  assert.equal(blocked.resolution, "unresolved");
  assert.equal(blocked.reason, "subpath-blocked");
  assert.equal(blocked.association.exportTarget, null);
  assert.deepEqual(blocked.association.exportConditions, ["import"]);

  const missing = edge("@acme/conditions/missing");
  assert.equal(missing.resolution, "unresolved");
  assert.equal(missing.reason, "export-target-not-in-inventory");
  assert.equal(missing.association.exportTarget, "./dist/missing.js");
  assert.deepEqual(missing.association.exportConditions, ["import"]);

  const required = snapshot.edges.find((candidate) => (
    candidate.from === "src/importer.cts" && candidate.specifier === "@acme/conditions/blocked"
  ));
  assert.equal(required.resolution, "internal");
  assert.equal(required.targetId, "file:src%2Frequire.cts");
  assert.deepEqual(required.association.exportConditions, ["require"]);

  const typedValue = edge("@acme/conditions/typed", (candidate) => !candidate.typeOnly);
  const typedType = edge("@acme/conditions/typed", (candidate) => candidate.typeOnly);
  assert.equal(typedValue.targetId, "file:src%2Ftyped.ts");
  assert.deepEqual(typedValue.association.exportConditions, ["default"]);
  assert.equal(typedType.targetId, "file:src%2Ftyped.ts");
  assert.deepEqual(typedType.association.exportConditions, ["types"]);

  const custom = edge("@acme/conditions/custom");
  assert.equal(custom.targetId, "file:src%2Fbrowser.ts");
  assert.deepEqual(custom.association.exportConditions, ["browser"]);
  assert.ok(custom.association.activeConditions.includes("browser"));

  const nested = edge("@acme/conditions/nested");
  assert.equal(nested.targetId, "file:src%2Fnested.ts");
  assert.deepEqual(nested.association.exportConditions, ["node", "default"]);
  const array = edge("@acme/conditions/array");
  const nullArray = edge("@acme/conditions/null-array");
  assert.equal(array.targetId, "file:src%2Farray.ts");
  assert.equal(nullArray.targetId, "file:src%2Farray.ts");
  const missingArray = edge("@acme/conditions/missing-array");
  assert.equal(missingArray.reason, "export-target-not-in-inventory");
  assert.equal(missingArray.association.exportTarget, "./dist/missing-array.js");
  const escaped = edge("@acme/conditions/escape");
  assert.equal(escaped.reason, "export-target-outside-package");
  assert.equal(escaped.resolution, "unresolved");

  const conditionsPackage = snapshot.packages.find((candidate) => candidate.name === "@acme/conditions");
  assert.deepEqual(
    conditionsPackage.publicExports.find((candidate) => candidate.key === "./array").targetTree,
    ["../invalid.js", "./dist/array.js"],
  );

  const developmentSnapshot = await scanRepository(root, { conditions: ["development"] });
  const developmentNested = developmentSnapshot.edges.find((candidate) => (
    candidate.from === "src/importer.mts" && candidate.specifier === "@acme/conditions/nested"
  ));
  assert.equal(developmentNested.targetId, "file:src%2Fimport.ts");
  assert.deepEqual(developmentNested.association.exportConditions, ["node", "development"]);
  assert.notEqual(developmentSnapshot.revision, snapshot.revision);
});

test("reports a workspace protocol declaration whose target is absent", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-missing-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({ name: "fixture", private: true }));
  await write(root, "pnpm-workspace.yaml", "packages:\n  - apps/*\n  - packages/*\n");
  await write(root, "apps/api/package.json", JSON.stringify({
    name: "@acme/api",
    dependencies: { "@acme/missing": "workspace:*", react: "19.0.0" },
  }));
  await write(root, "apps/api/main.js", [
    "import missing from '@acme/missing';",
    "import React from 'react';",
    "export { missing, React };",
  ].join("\n"));

  const snapshot = await scanRepository(root);
  const edges = snapshot.edges.filter((edge) => edge.from === "apps/api/main.js");
  const missing = edges.find((edge) => edge.specifier === "@acme/missing");
  const external = edges.find((edge) => edge.specifier === "react");

  assert.equal(missing.resolution, "unresolved");
  assert.equal(missing.resolutionKind, "workspace-unresolved");
  assert.equal(missing.reason, "workspace-declaration-target-missing");
  assert.deepEqual(missing.workspaceDeclaration, {
    importerPackagePath: "apps/api",
    importerPackageName: "@acme/api",
    targetPackagePath: null,
    targetPackageName: "@acme/missing",
    targetWorkspaceDeclared: null,
    targetPresent: false,
    declared: true,
    field: "dependencies",
    specifier: "workspace:*",
    workspaceProtocol: true,
  });
  assert.equal(external.resolutionKind, "package-dependency");
  assert.equal(snapshot.coverage.unresolvedWorkspace, 1);
  assert.equal(snapshot.coverage.missingWorkspaceDeclarations, 1);
  assert.equal(snapshot.literalResolutionComplete, false);
  assert.equal(snapshot.dependencyResolutionComplete, false);
});

test("preserves every manifest role and does not hide an absent workspace target behind a development declaration", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-multi-role-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({ name: "fixture", private: true }));
  await write(root, "pnpm-workspace.yaml", "packages:\n  - apps/*\n  - packages/*\n");
  await write(root, "apps/web/package.json", JSON.stringify({
    name: "@acme/web",
    peerDependencies: { "@acme/widget": "workspace:*" },
    devDependencies: { "@acme/widget": "^2.0.0" },
  }));
  await write(root, "apps/web/main.js", "import { widget } from '@acme/widget'; export { widget };\n");

  const snapshot = await scanRepository(root);
  const web = snapshot.packages.find((candidate) => candidate.name === "@acme/web");
  assert.deepEqual(web.dependencyDeclarations.filter((item) => item.name === "@acme/widget"), [
    { name: "@acme/widget", field: "peerDependencies", specifier: "workspace:*", workspaceProtocol: true },
    { name: "@acme/widget", field: "devDependencies", specifier: "^2.0.0", workspaceProtocol: false },
  ]);
  const edge = snapshot.edges.find((candidate) => candidate.specifier === "@acme/widget");
  assert.equal(edge.resolution, "unresolved");
  assert.equal(edge.reason, "workspace-declaration-target-missing");
  assert.equal(edge.workspaceDeclaration.field, "peerDependencies");
  assert.deepEqual(edge.dependencyDeclarations.map(({ field, specifier, workspaceProtocol }) => (
    { field, specifier, workspaceProtocol }
  )), [
    { field: "peerDependencies", specifier: "workspace:*", workspaceProtocol: true },
    { field: "devDependencies", specifier: "^2.0.0", workspaceProtocol: false },
  ]);
  assert.equal(snapshot.coverage.missingWorkspaceDeclarations, 1);
});

test("computed-only references keep literal completeness but make dependency resolution partial", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-computed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({ name: "computed-fixture" }));
  await write(root, "main.js", "const name = './dependency.js'; const dependency = require(name); export { dependency };\n");
  await write(root, "dependency.js", "export const value = true;\n");

  const snapshot = await scanRepository(root);
  assert.equal(snapshot.coverage.computedReferences, 1);
  assert.equal(snapshot.coverage.unresolvedInternal, 0);
  assert.equal(snapshot.coverage.unresolvedConfig, 0);
  assert.equal(snapshot.literalResolutionComplete, true);
  assert.equal(snapshot.dependencyResolutionComplete, false);
});

test("partial parsing and bounded inventories invalidate literal completeness", async (t) => {
  const partialRoot = await mkdtemp(path.join(os.tmpdir(), "cthru-partial-"));
  const boundedRoot = await mkdtemp(path.join(os.tmpdir(), "cthru-bounded-"));
  t.after(() => Promise.all([
    rm(partialRoot, { recursive: true, force: true }),
    rm(boundedRoot, { recursive: true, force: true }),
  ]));

  await write(partialRoot, "package.json", JSON.stringify({ name: "partial-fixture" }));
  await write(partialRoot, "broken.ts", "export function broken(\n");
  const partial = await scanRepository(partialRoot);
  assert.equal(partial.coverage.partialParsedFiles, 1);
  assert.equal(partial.literalResolutionComplete, false);
  assert.equal(partial.dependencyResolutionComplete, false);

  await write(boundedRoot, "package.json", JSON.stringify({ name: "bounded-fixture" }));
  await write(boundedRoot, "one.js", "export const one = 1;\n");
  await write(boundedRoot, "two.js", "export const two = 2;\n");
  const bounded = await scanRepository(boundedRoot, { maxFiles: 1 });
  assert.equal(bounded.coverage.inventoryTruncated, true);
  assert.equal(bounded.literalResolutionComplete, false);
  assert.equal(bounded.dependencyResolutionComplete, false);
});
