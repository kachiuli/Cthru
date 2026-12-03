import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { scanRepository } from "../src/analysis/scanner.js";

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

function typeScriptTrace(root) {
  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(loaded.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {
    noEmit: true,
    traceResolution: true,
  }, configPath);
  const traces = [];
  const host = ts.createCompilerHost(parsed.options);
  host.trace = (message) => traces.push(message);
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const errors = ts.getPreEmitDiagnostics(program)
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  assert.deepEqual(errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")), []);
  return traces.join("\n");
}

test("applies importer moduleSuffixes before claiming a relative target", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-module-suffixes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({ name: "suffix-fixture", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      moduleSuffixes: [".native", ""],
    },
    include: ["src"],
  }));
  await write(root, "src/platform.native.ts", "export const platform = 'native';\n");
  await write(root, "src/platform.ts", "export const platform = 'default';\n");
  await write(root, "src/entry.ts", "import { platform } from './platform.js'; export { platform };\n");

  const trace = typeScriptTrace(root);
  assert.match(trace, /Module name '\.\/platform\.js' was successfully resolved to '.*platform\.native\.ts'/);

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => (
    candidate.from === "src/entry.ts" && candidate.specifier === "./platform.js"
  ));
  assert.equal(edge.targetId, "file:src%2Fplatform.native.ts");
  assert.equal(edge.resolutionKind, "relative");
  assert.deepEqual(edge.association, {
    kind: "module-suffix",
    configPath: "tsconfig.json",
    moduleSuffix: ".native",
    moduleSuffixes: [".native", ""],
    sourcePath: "src/platform.native.ts",
  });
});

test("resolves nearest package imports with exact, wildcard, and conditional targets", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-package-imports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({
    name: "imports-fixture",
    type: "module",
    imports: {
      "#exact": "./src/exact.js",
      "#feature/*": "./src/features/*.js",
      "#mode": {
        import: "./src/import.js",
        require: "./src/require.cjs",
      },
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      moduleSuffixes: [".native", ""],
      esModuleInterop: true,
    },
    include: ["src", "packages"],
  }));
  await write(root, "src/exact.native.ts", "export default 'root-exact-native';\n");
  await write(root, "src/exact.ts", "export default 'root-exact';\n");
  await write(root, "src/features/room.native.ts", "export default 'room-native';\n");
  await write(root, "src/import.native.ts", "export default 'import-native';\n");
  await write(root, "src/require.native.cts", "const value = 'require-native'; export = value;\n");
  await write(root, "src/entry.ts", [
    "import exact from '#exact';",
    "import room from '#feature/room';",
    "import mode from '#mode';",
    "export { exact, room, mode };",
  ].join("\n"));
  await write(root, "src/common.cts", [
    "import required from '#mode';",
    "export async function load() { return [required, (await import('#mode')).default]; }",
  ].join("\n"));
  await write(root, "packages/child/package.json", JSON.stringify({
    name: "child",
    type: "module",
    imports: { "#exact": "./src/child.js" },
  }));
  await write(root, "packages/child/src/child.native.ts", "export default 'child-native';\n");
  await write(root, "packages/child/src/entry.ts", "import value from '#exact'; export default value;\n");

  const trace = typeScriptTrace(root);
  assert.match(trace, /Using 'imports' subpath '#exact' with target '\.\/src\/exact\.js'/);
  assert.match(trace, /Module name '#exact' was successfully resolved to '.*src\/exact\.native\.ts'/);
  assert.match(trace, /Using 'imports' subpath '#feature\/\*' with target '\.\/src\/features\/room\.js'/);
  assert.match(trace, /Module name '#feature\/room' was successfully resolved to '.*features\/room\.native\.ts'/);
  assert.match(trace, /Module name '#exact' was successfully resolved to '.*packages\/child\/src\/child\.native\.ts'/);

  const snapshot = await scanRepository(root);
  const edge = (from, specifier, predicate = () => true) => snapshot.edges.find((candidate) => (
    candidate.from === from && candidate.specifier === specifier && predicate(candidate)
  ));
  const exact = edge("src/entry.ts", "#exact");
  const feature = edge("src/entry.ts", "#feature/room");
  const imported = edge("src/entry.ts", "#mode");
  const required = edge("src/common.cts", "#mode", (candidate) => candidate.kind === "import");
  const dynamic = edge("src/common.cts", "#mode", (candidate) => candidate.kind === "dynamic-import");
  const child = edge("packages/child/src/entry.ts", "#exact");

  assert.equal(exact.targetId, "file:src%2Fexact.native.ts");
  assert.equal(feature.targetId, "file:src%2Ffeatures%2Froom.native.ts");
  assert.equal(imported.targetId, "file:src%2Fimport.native.ts");
  assert.equal(required.targetId, "file:src%2Frequire.native.cts");
  assert.equal(dynamic.targetId, "file:src%2Fimport.native.ts");
  assert.equal(child.targetId, "file:packages%2Fchild%2Fsrc%2Fchild.native.ts");
  assert.equal(required.conditionContext.referenceMode, "require");
  assert.equal(dynamic.conditionContext.referenceMode, "import");
  assert.deepEqual(feature.association, {
    kind: "package-import",
    packagePath: ".",
    packageName: "imports-fixture",
    manifestPath: "package.json",
    importKey: "#feature/*",
    requestedSpecifier: "#feature/room",
    wildcard: "room",
    activeConditions: ["default", "node", "node-addons", "module-sync", "import"],
    importTarget: "./src/features/room.js",
    importConditions: [],
    importTargets: [{ target: "./src/features/*.js", conditions: [] }],
    configPath: "tsconfig.json",
    moduleSuffix: ".native",
    moduleSuffixes: [".native", ""],
    sourcePath: "src/features/room.native.ts",
  });
  assert.equal(child.association.packagePath, "packages/child");
  assert.equal(child.association.manifestPath, "packages/child/package.json");
});

test("applies moduleSuffixes to paths, baseUrl, and package export targets", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-suffixed-targets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({
    name: "suffixed-fixture",
    type: "module",
    exports: { "./self": "./src/self.js" },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      baseUrl: ".",
      paths: { "@alias": ["src/alias.js"] },
      moduleSuffixes: [".native", ""],
    },
    include: ["src", "base.native.ts", "base.ts"],
  }));
  await write(root, "src/alias.native.ts", "export default 'alias-native';\n");
  await write(root, "src/alias.ts", "export default 'alias';\n");
  await write(root, "src/self.native.ts", "export default 'self-native';\n");
  await write(root, "src/self.ts", "export default 'self';\n");
  await write(root, "base.native.ts", "export default 'base-native';\n");
  await write(root, "base.ts", "export default 'base';\n");
  await write(root, "src/entry.ts", [
    "import alias from '@alias';",
    "import base from 'base.js';",
    "import self from 'suffixed-fixture/self';",
    "export { alias, base, self };",
  ].join("\n"));

  const trace = typeScriptTrace(root);
  assert.match(trace, /Module name '@alias' was successfully resolved to '.*src\/alias\.native\.ts'/);
  assert.match(trace, /Module name 'base\.js' was successfully resolved to '.*base\.native\.ts'/);
  assert.match(trace, /Module name 'suffixed-fixture\/self' was successfully resolved to '.*src\/self\.native\.ts'/);

  const snapshot = await scanRepository(root);
  const edge = (specifier) => snapshot.edges.find((candidate) => (
    candidate.from === "src/entry.ts" && candidate.specifier === specifier
  ));
  assert.equal(edge("@alias").targetId, "file:src%2Falias.native.ts");
  assert.equal(edge("base.js").targetId, "file:base.native.ts");
  assert.equal(edge("suffixed-fixture/self").targetId, "file:src%2Fself.native.ts");
  assert.equal(edge("@alias").association.moduleSuffix, ".native");
  assert.equal(edge("base.js").association.moduleSuffix, ".native");
  assert.equal(edge("suffixed-fixture/self").association.moduleSuffix, ".native");
});

test("reports unsupported and unresolved package imports without treating them as external", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-package-import-errors-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({
    name: "import-errors",
    type: "module",
    imports: {
      "#blocked": null,
      "#missing": "./src/missing.js",
      "#outside": "./../outside.js",
      "#external": "external-package",
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" },
    include: ["src"],
  }));
  await write(root, "src/entry.ts", [
    "import '#blocked';",
    "import '#missing';",
    "import '#outside';",
    "import '#external';",
    "import '#undefined';",
  ].join("\n"));

  const snapshot = await scanRepository(root);
  const edge = (specifier) => snapshot.edges.find((candidate) => candidate.specifier === specifier);
  assert.equal(edge("#blocked").reason, "package-import-blocked");
  assert.equal(edge("#missing").reason, "package-import-target-missing");
  assert.equal(edge("#outside").reason, "package-import-target-outside-package");
  assert.equal(edge("#external").reason, "package-import-external-target-unsupported");
  assert.equal(edge("#undefined").reason, "package-import-not-defined");
  for (const specifier of ["#blocked", "#missing", "#outside", "#external", "#undefined"]) {
    assert.equal(edge(specifier).resolution, "unresolved");
    assert.equal(edge(specifier).resolutionKind, "package-import-unresolved");
  }
  assert.equal(snapshot.literalResolutionComplete, false);
});
