import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanRepository } from "../src/analysis/scanner.js";

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

test("resolves pnpm public exports through per-package TypeScript output mappings", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-workspaces-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "pnpm-workspace.yaml", "packages:\n  - apps/*\n  - packages/*\n");
  await write(root, "package.json", JSON.stringify({ name: "fixture", private: true }));
  await write(root, "tsconfig.base.json", JSON.stringify({ compilerOptions: { strict: true, moduleResolution: "NodeNext" } }));
  await write(root, "packages/core/package.json", JSON.stringify({
    name: "@acme/core",
    exports: {
      ".": {
        types: "./dist/index.d.ts",
        import: "./dist/index.js",
        require: "./dist/index.cjs",
      },
      "./feature": {
        types: "./dist/feature.d.ts",
        default: "./dist/feature.js",
      },
      "./blocked": null,
    },
  }));
  await write(root, "packages/core/tsconfig.json", JSON.stringify({
    extends: "../../tsconfig.base.json",
    compilerOptions: { rootDir: "src", outDir: "dist" },
  }));
  await write(root, "packages/core/src/index.ts", "export const core = true;\n");
  await write(root, "packages/core/src/index.cts", "export const required = true;\n");
  await write(root, "packages/core/src/feature.ts", "export type Feature = string; export const feature = true;\n");

  await write(root, "fixtures/ghost/package.json", JSON.stringify({ name: "@acme/ghost" }));
  await write(root, "fixtures/ghost/index.ts", "export const ghost = true;\n");

  await write(root, "apps/api/package.json", JSON.stringify({
    name: "@acme/api",
    type: "module",
    dependencies: { "@acme/core": "workspace:*", react: "19.0.0" },
  }));
  await write(root, "apps/api/tsconfig.json", JSON.stringify({
    extends: "../../tsconfig.base.json",
    compilerOptions: { baseUrl: ".", paths: { "#api/*": ["src/*"] } },
  }));
  await write(root, "apps/api/src/local.ts", "export const local = true;\n");
  await write(root, "apps/api/src/main.ts", [
    "import { core } from '@acme/core';",
    "import { feature } from '@acme/core/feature';",
    "import type { Feature } from '@acme/core/feature';",
    "import { local } from '#api/local';",
    "import React from 'react';",
    "import denied from '@acme/core/private';",
    "import blocked from '@acme/core/blocked';",
    "import { ghost } from '@acme/ghost';",
    "const required = require('@acme/core');",
    "const packageName = '@acme/core';",
    "const computed = require(packageName);",
    "export { core, feature, local, React, denied, blocked, ghost, required, computed };",
    "export type { Feature };",
  ].join("\n"));

  await write(root, "scripts/helper.js", "export const helper = true;\n");
  await write(root, "scripts/plain.js", "import { helper } from './helper.js'; export { helper };\n");
  await write(root, "scripts/unknown.js", "import value from 'mystery-package'; export { value };\n");
  await write(root, "scripts/output.js", "export const feature = import('../packages/core/dist/feature.js');\n");
  await write(root, "apps/mobile/package.json", JSON.stringify({
    name: "@acme/mobile",
    dependencies: { react: "19.0.0" },
  }));
  await write(root, "apps/mobile/tsconfig.json", JSON.stringify({ extends: "expo/tsconfig.base" }));
  await write(root, "apps/mobile/src/main.ts", [
    "import React from 'react';",
    "import value from '#mobile/value';",
    "export { React, value };",
  ].join("\n"));

  const snapshot = await scanRepository(root);
  const edgesFrom = (file) => snapshot.edges.filter((edge) => edge.from === file);
  const apiEdges = edgesFrom("apps/api/src/main.ts");
  const edge = (specifier, predicate = () => true) => apiEdges.find((candidate) => (
    candidate.specifier === specifier && predicate(candidate)
  ));

  const featureValue = edge("@acme/core/feature", (candidate) => !candidate.typeOnly);
  assert.equal(featureValue.resolution, "internal");
  assert.equal(featureValue.resolutionKind, "source-output");
  assert.equal(featureValue.to, "packages/core/src/feature.ts");
  assert.deepEqual(featureValue.association, {
    kind: "rootDir-outDir",
    packagePath: "packages/core",
    packageName: "@acme/core",
    publicSubpath: "./feature",
    activeConditions: ["default", "node", "node-addons", "module-sync", "import"],
    exportTarget: "./dist/feature.js",
    exportConditions: ["default"],
    exportTargets: [
      { target: "./dist/feature.d.ts", conditions: ["types"] },
      { target: "./dist/feature.js", conditions: ["default"] },
    ],
    configPath: "packages/core/tsconfig.json",
    rootDir: "packages/core/src",
    outDir: "packages/core/dist",
    outputPath: "packages/core/dist/feature.js",
    sourcePath: "packages/core/src/feature.ts",
  });
  assert.equal(featureValue.workspaceDeclaration.declared, true);
  assert.equal(featureValue.workspaceDeclaration.workspaceProtocol, true);

  const featureType = edge("@acme/core/feature", (candidate) => candidate.typeOnly);
  assert.deepEqual(featureType.association.exportConditions, ["types"]);
  assert.equal(featureType.association.exportTarget, "./dist/feature.d.ts");

  const required = edge("@acme/core", (candidate) => candidate.kind === "require" && !candidate.computed);
  assert.deepEqual(required.association.exportConditions, ["require"]);
  assert.equal(required.to, "packages/core/src/index.cts");
  const imported = edge("@acme/core", (candidate) => candidate.kind === "import" && !candidate.typeOnly);
  assert.deepEqual(imported.association.exportConditions, ["import"]);
  assert.equal(imported.to, "packages/core/src/index.ts");

  assert.equal(edge("#api/local").resolutionKind, "tsconfig-path");
  assert.equal(edge("react").resolutionKind, "package-dependency");
  assert.equal(edge("@acme/core/private").reason, "subpath-not-exported");
  assert.equal(edge("@acme/core/blocked").reason, "subpath-blocked");
  assert.equal(edge("@acme/ghost").reason, "package-not-declared-by-pnpm-workspace");
  assert.equal(apiEdges.find((candidate) => candidate.computed).resolutionKind, "computed");

  const apiFile = snapshot.files.find((file) => file.path === "apps/api/src/main.ts");
  assert.equal(apiFile.configContext.path, "apps/api/tsconfig.json");
  assert.equal(apiFile.configContext.complete, true);
  assert.deepEqual(apiFile.configContext.inheritedConfigPaths, ["tsconfig.base.json"]);
  assert.equal(apiFile.dependenciesConfigComplete, true);

  const plainFile = snapshot.files.find((file) => file.path === "scripts/plain.js");
  assert.equal(plainFile.configContext.status, "missing");
  assert.equal(plainFile.dependenciesConfigComplete, true);
  assert.equal(edgesFrom(plainFile.path)[0].resolutionKind, "relative");

  const unknownFile = snapshot.files.find((file) => file.path === "scripts/unknown.js");
  assert.equal(unknownFile.dependenciesConfigComplete, false);
  assert.equal(edgesFrom(unknownFile.path)[0].resolutionKind, "missing-config");

  const outputEdge = edgesFrom("scripts/output.js")[0];
  assert.equal(outputEdge.resolutionKind, "source-output");
  assert.equal(outputEdge.to, "packages/core/src/feature.ts");
  assert.equal(outputEdge.association.configPath, "packages/core/tsconfig.json");

  const mobileFile = snapshot.files.find((file) => file.path === "apps/mobile/src/main.ts");
  const mobileEdges = edgesFrom(mobileFile.path);
  assert.equal(mobileFile.configContext.status, "invalid");
  assert.equal(mobileFile.dependenciesConfigComplete, false);
  assert.equal(mobileEdges.find((candidate) => candidate.specifier === "react").resolutionKind, "package-dependency");
  assert.equal(mobileEdges.find((candidate) => candidate.specifier === "#mobile/value").resolutionKind, "config-incomplete");
  assert.ok(snapshot.warnings.some((warning) => (
    warning.code === "config-extends-skipped" && warning.path === "apps/mobile/tsconfig.json"
  )));

  const corePackage = snapshot.packages.find((item) => item.name === "@acme/core");
  assert.equal(corePackage.workspaceDeclared, true);
  assert.equal(corePackage.publicExports.find((item) => item.key === "./feature").targets.length, 2);
  assert.equal(snapshot.coverage.unresolvedInternal, 3);
  assert.equal(snapshot.coverage.unresolvedWorkspace, 3);
  assert.equal(snapshot.coverage.unresolvedConfig, 2);
});

test("nearest one-level TypeScript config takes precedence over the repository config", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-config-depth-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({ name: "config-depth" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { baseUrl: ".", paths: { "#value": ["src/value.ts"] } },
  }));
  await write(root, "src/value.ts", "export const value = 'root';\n");
  await write(root, "main.ts", "import { value } from '#value'; export { value };\n");
  await write(root, "tools/tsconfig.json", JSON.stringify({
    compilerOptions: { baseUrl: ".", paths: { "#value": ["src/value.ts"] } },
  }));
  await write(root, "tools/src/value.ts", "export const value = 'tools';\n");
  await write(root, "tools/main.ts", "import { value } from '#value'; export { value };\n");

  const snapshot = await scanRepository(root);
  const rootEdge = snapshot.edges.find((edge) => edge.from === "main.ts");
  const toolsEdge = snapshot.edges.find((edge) => edge.from === "tools/main.ts");
  assert.equal(rootEdge.to, "src/value.ts");
  assert.equal(rootEdge.configContext.path, "tsconfig.json");
  assert.equal(toolsEdge.to, "tools/src/value.ts");
  assert.equal(toolsEdge.configContext.path, "tools/tsconfig.json");
});

test("npm workspaces do not turn out-of-workspace packages into internal dependencies", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-npm-workspaces-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({
    name: "npm-workspace-root",
    type: "module",
    workspaces: ["packages/*"],
    dependencies: { internal: "1.0.0", shared: "^2.0.0" },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { module: "ESNext", moduleResolution: "Bundler" },
    include: ["src", "packages"],
  }));
  await write(root, "src/main.ts", [
    "import { internal } from 'internal';",
    "import { shared } from 'shared';",
    "export { internal, shared };",
  ].join("\n"));
  await write(root, "packages/internal/package.json", JSON.stringify({
    name: "internal",
    type: "module",
    exports: "./src/index.ts",
  }));
  await write(root, "packages/internal/src/index.ts", "export const internal = true;\n");
  await write(root, "examples/fake/package.json", JSON.stringify({
    name: "shared",
    type: "module",
    exports: "./src/index.ts",
  }));
  await write(root, "examples/fake/src/index.ts", "export const shared = 'fixture';\n");

  const snapshot = await scanRepository(root);
  const edge = (specifier) => snapshot.edges.find((candidate) => candidate.specifier === specifier);
  assert.equal(edge("internal").to, "packages/internal/src/index.ts");
  assert.equal(edge("internal").resolutionKind, "workspace-export");
  assert.equal(edge("shared").targetId, null);
  assert.equal(edge("shared").status, "external");
  assert.equal(edge("shared").resolutionKind, "package-dependency");
  assert.equal(snapshot.packages.find((pkg) => pkg.name === "shared").workspaceDeclared, false);
  assert.equal(snapshot.literalResolutionComplete, true);
});
