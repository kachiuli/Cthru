import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { build } from "esbuild";
import ts from "typescript";
import { resolutionGap } from "../src/resolution-status.js";
import { scanRepository } from "../src/analysis/scanner.js";

const execFileAsync = promisify(execFile);

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

function compileTypeScript(root, { emit = true } = {}) {
  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(loaded.error, undefined, "fixture tsconfig should parse");
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {
    traceResolution: true,
    noEmit: !emit,
  }, configPath);
  const traces = [];
  const host = ts.createCompilerHost(parsed.options);
  host.trace = (message) => traces.push(message);
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const emitResult = emit ? program.emit() : { diagnostics: [] };
  const errors = [...ts.getPreEmitDiagnostics(program), ...emitResult.diagnostics]
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  assert.deepEqual(
    errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")),
    [],
    "fixture should compile without TypeScript errors",
  );
  return traces.join("\n");
}

test("derives NodeNext export conditions from emitted format and import syntax", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-node-conditions-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({
    name: "@fixture/node-conditions",
    type: "module",
    exports: {
      "./static": {
        import: "./dist/import.js",
        require: "./dist/require.cjs",
      },
      "./dynamic": {
        import: "./dist/import.js",
        require: "./dist/require.cjs",
      },
      "./extension": {
        import: "./dist/module.mjs",
        require: "./dist/module.cjs",
      },
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      target: "ES2022",
      rootDir: "src",
      outDir: "dist",
      esModuleInterop: true,
      strict: true,
    },
    include: ["src/**/*"],
  }));
  await write(root, "src/import.ts", "export default 'import';\n");
  await write(root, "src/require.cts", "export = 'require';\n");
  await write(root, "src/module.mts", "export default 'module';\n");
  await write(root, "src/module.cts", "export = 'common';\n");
  await write(root, "src/entry.cts", [
    "import staticValue from '@fixture/node-conditions/static';",
    "async function main() {",
    "  const dynamicValue = (await import('@fixture/node-conditions/dynamic')).default;",
    "  console.log(`${staticValue},${dynamicValue}`);",
    "}",
    "void main();",
  ].join("\n"));
  await write(root, "src/module-entry.ts", [
    "import value from '@fixture/node-conditions/static';",
    "export default value;",
  ].join("\n"));
  await write(root, "src/extension-entry.mts", [
    "import value from '@fixture/node-conditions/extension';",
    "export default value;",
  ].join("\n"));

  const trace = compileTypeScript(root);
  assert.match(trace, /Resolving in CJS mode with conditions 'require', 'types', 'node'/);
  assert.match(trace, /Matched 'exports' condition 'require'/);
  assert.match(trace, /Resolving in ESM mode with conditions 'import', 'types', 'node'/);
  assert.match(trace, /Matched 'exports' condition 'import'/);
  const execution = await execFileAsync(process.execPath, [path.join(root, "dist", "entry.cjs")], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(execution.stdout.trim(), "require,import");

  const snapshot = await scanRepository(root);
  const entryEdges = snapshot.edges.filter((edge) => edge.from === "src/entry.cts");
  const staticEdge = entryEdges.find((edge) => edge.specifier.endsWith("/static"));
  const dynamicEdge = entryEdges.find((edge) => edge.specifier.endsWith("/dynamic"));
  const moduleEdge = snapshot.edges.find((edge) => (
    edge.from === "src/module-entry.ts" && edge.specifier.endsWith("/static")
  ));

  assert.equal(staticEdge.kind, "import");
  assert.equal(staticEdge.targetId, "file:src%2Frequire.cts");
  assert.deepEqual(staticEdge.association.exportConditions, ["require"]);
  assert.deepEqual(staticEdge.conditionContext, {
    supported: true,
    complete: true,
    selectionCertain: true,
    moduleResolution: "nodenext",
    moduleResolutionSource: "tsconfig.json",
    moduleFormat: "commonjs",
    moduleFormatSource: "extension:.cts",
    referenceMode: "require",
    referenceModeSource: "static-import-emission",
    activeConditions: ["default", "node", "node-addons", "module-sync", "require"],
    compilerConditions: ["require", "types", "node"],
    runtimeConditions: ["default", "node", "node-addons", "module-sync", "require"],
    conditionSources: {
      default: "universal",
      node: "module-resolution",
      "node-addons": "node-runtime",
      "module-sync": "node-runtime",
      require: "static-import-emission",
    },
    customConditions: [],
    uncertaintyReason: null,
  });

  assert.equal(dynamicEdge.kind, "dynamic-import");
  assert.equal(dynamicEdge.targetId, "file:src%2Fimport.ts");
  assert.deepEqual(dynamicEdge.association.exportConditions, ["import"]);
  assert.equal(dynamicEdge.conditionContext.referenceMode, "import");
  assert.equal(dynamicEdge.conditionContext.referenceModeSource, "dynamic-import-preserved");

  assert.equal(moduleEdge.targetId, "file:src%2Fimport.ts");
  assert.equal(moduleEdge.conditionContext.moduleFormat, "module");
  assert.equal(moduleEdge.conditionContext.moduleFormatSource, "package-type:module");
  assert.equal(moduleEdge.conditionContext.referenceMode, "import");
  const extensionEdge = snapshot.edges.find((edge) => (
    edge.from === "src/extension-entry.mts" && edge.specifier.endsWith("/extension")
  ));
  assert.equal(extensionEdge.targetId, "file:src%2Fmodule.mts");
  assert.equal(extensionEdge.conditionContext.moduleFormat, "module");
  assert.equal(extensionEdge.conditionContext.moduleFormatSource, "extension:.mts");
});

test("uses Bundler custom browser conditions without assuming the Node environment", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-bundler-conditions-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({
    name: "@fixture/bundler-conditions",
    type: "module",
    exports: {
      "./platform": {
        node: "./dist/node.js",
        browser: "./dist/browser.js",
        default: "./dist/default.js",
      },
    },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "Bundler",
      target: "ES2022",
      rootDir: "src",
      outDir: "dist",
      customConditions: ["browser"],
      strict: true,
    },
    include: ["src/entry.ts", "src/common-entry.cts"],
  }));
  await write(root, "src/node.ts", "export default 'NODE_BRANCH';\n");
  await write(root, "src/browser.ts", "export default 'BROWSER_BRANCH';\n");
  await write(root, "src/default.ts", "export default 'DEFAULT_BRANCH';\n");
  await write(root, "src/entry.ts", [
    "import value from '@fixture/bundler-conditions/platform';",
    "console.log(value);",
  ].join("\n"));
  await write(root, "src/common-entry.cts", [
    "import value from '@fixture/bundler-conditions/platform';",
    "export = value;",
  ].join("\n"));
  await write(root, "dist/node.js", "export default 'NODE_BRANCH';\n");
  await write(root, "dist/browser.js", "export default 'BROWSER_BRANCH';\n");
  await write(root, "dist/default.js", "export default 'DEFAULT_BRANCH';\n");

  const trace = compileTypeScript(root, { emit: false });
  assert.match(trace, /Resolving in CJS mode with conditions 'import', 'types', 'browser'/);
  assert.match(trace, /Matched 'exports' condition 'browser'/);
  const bundled = await build({
    absWorkingDir: root,
    entryPoints: ["src/entry.ts"],
    bundle: true,
    platform: "browser",
    format: "esm",
    metafile: true,
    write: false,
    logLevel: "silent",
  });
  assert.ok(Object.keys(bundled.metafile.inputs).some((input) => input.replaceAll("\\", "/").endsWith("dist/browser.js")));
  assert.ok(!Object.keys(bundled.metafile.inputs).some((input) => input.replaceAll("\\", "/").endsWith("dist/node.js")));

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => (
    candidate.from === "src/entry.ts" && candidate.specifier.endsWith("/platform")
  ));
  assert.equal(edge.targetId, "file:src%2Fbrowser.ts");
  assert.deepEqual(edge.association.exportConditions, ["browser"]);
  assert.deepEqual(edge.association.activeConditions, ["default", "import", "browser"]);
  assert.deepEqual(edge.conditionContext, {
    supported: true,
    complete: true,
    selectionCertain: true,
    moduleResolution: "bundler",
    moduleResolutionSource: "tsconfig.json",
    moduleFormat: "module",
    moduleFormatSource: "module-resolution:bundler",
    referenceMode: "import",
    referenceModeSource: "bundler-preserves-import",
    activeConditions: ["default", "import", "browser"],
    compilerConditions: ["import", "types", "browser"],
    runtimeConditions: ["default", "import", "browser"],
    conditionSources: {
      default: "universal",
      import: "bundler-preserves-import",
      browser: "tsconfig-customConditions",
    },
    customConditions: ["browser"],
    uncertaintyReason: null,
  });
  const commonEdge = snapshot.edges.find((candidate) => (
    candidate.from === "src/common-entry.cts" && candidate.specifier.endsWith("/platform")
  ));
  assert.equal(commonEdge.targetId, "file:src%2Fbrowser.ts");
  assert.equal(commonEdge.conditionContext.moduleFormat, "commonjs");
  assert.equal(commonEdge.conditionContext.moduleFormatSource, "extension:.cts");
  assert.equal(commonEdge.conditionContext.referenceMode, "import");
  assert.equal(commonEdge.conditionContext.referenceModeSource, "bundler-preserves-import");
  assert.equal(snapshot.coverage.uncertainConditionalReferences, 0);
});

test("marks conditional selection uncertain when importer compiler behavior is unavailable", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-uncertain-conditions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({
    name: "@fixture/uncertain-conditions",
    exports: {
      ".": {
        import: "./import.js",
        require: "./require.cjs",
      },
      "./fixed": "./fixed.ts",
      "./typed": {
        types: "./typed.d.ts",
        default: "./runtime.js",
      },
    },
  }));
  await write(root, "import.ts", "export default 'import';\n");
  await write(root, "require.cts", "export = 'require';\n");
  await write(root, "fixed.ts", "export default 'fixed';\n");
  await write(root, "typed.d.ts", "export interface Shape { value: string }\n");
  await write(root, "runtime.ts", "export default 'runtime';\n");
  await write(root, "entry.ts", [
    "import value from '@fixture/uncertain-conditions';",
    "import fixed from '@fixture/uncertain-conditions/fixed';",
    "import runtime from '@fixture/uncertain-conditions/typed';",
    "import type { Shape } from '@fixture/uncertain-conditions/typed';",
    "export { value as default, fixed, runtime };",
    "export type { Shape };",
  ].join("\n"));

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => (
    candidate.from === "entry.ts" && candidate.specifier === "@fixture/uncertain-conditions"
  ));
  assert.equal(edge.conditionContext.supported, true);
  assert.equal(edge.conditionContext.complete, false);
  assert.equal(edge.conditionContext.uncertaintyReason, "no-importer-config");
  assert.equal(snapshot.coverage.uncertainConditionalReferences, 1);
  assert.equal(snapshot.literalResolutionComplete, false);
  assert.equal(snapshot.dependencyResolutionComplete, false);
  const fixed = snapshot.edges.find((candidate) => candidate.specifier.endsWith("/fixed"));
  assert.equal(fixed.targetId, "file:fixed.ts");
  assert.equal(Object.hasOwn(fixed, "conditionContext"), false);
  const runtime = snapshot.edges.find((candidate) => (
    candidate.specifier.endsWith("/typed") && !candidate.typeOnly
  ));
  const typed = snapshot.edges.find((candidate) => (
    candidate.specifier.endsWith("/typed") && candidate.typeOnly
  ));
  assert.equal(runtime.targetId, "file:runtime.ts");
  assert.deepEqual(runtime.association.exportConditions, ["default"]);
  assert.equal(runtime.conditionContext.selectionCertain, true);
  assert.equal(typed.targetId, "file:typed.d.ts");
  assert.deepEqual(typed.association.exportConditions, ["types"]);
  assert.equal(typed.conditionContext.selectionCertain, true);
  assert.ok(typed.conditionContext.compilerConditions.includes("types"));
  assert.ok(!typed.conditionContext.runtimeConditions.includes("types"));
});

test("uses TypeScript's implicit module resolution instead of the scanner default", async (t) => {
  const roots = [];
  t.after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));
  for (const [module, expectedResolution] of [["CommonJS", "node10"], ["ESNext", "classic"]]) {
    const root = await mkdtemp(path.join(os.tmpdir(), `cthru-implicit-${module.toLowerCase()}-`));
    roots.push(root);
    await write(root, "package.json", JSON.stringify({
      name: `@fixture/implicit-${module.toLowerCase()}`,
      imports: { "#local": { import: "./import.ts", require: "./require.cts" } },
      exports: { ".": { import: "./import.ts", require: "./require.cts" } },
    }));
    await write(root, "tsconfig.json", JSON.stringify({
      compilerOptions: { module, target: "ES2022" },
      include: ["entry.ts", "import.ts", "require.cts"],
    }));
    await write(root, "import.ts", "export default 'import';\n");
    await write(root, "require.cts", "export = 'require';\n");
    await write(root, "entry.ts", `import value from '@fixture/implicit-${module.toLowerCase()}'; import '#local'; export default value;\n`);

    const snapshot = await scanRepository(root);
    const edge = snapshot.edges.find(candidate => candidate.specifier.startsWith("@fixture/implicit-"));
    assert.equal(edge.resolutionKind, "conditional-unresolved");
    assert.equal(edge.targetId, null);
    assert.equal(snapshot.coverage.unresolvedWorkspace, 1, "only the package export is a workspace gap");
    const local = snapshot.edges.find(candidate => candidate.specifier === "#local");
    assert.equal(resolutionGap(local), "config", "uncertain package-local imports need compiler context");
    assert.equal(edge.conditionContext.moduleResolution, expectedResolution);
    assert.equal(edge.conditionContext.moduleResolutionSource, "typescript-default:tsconfig.json");
    assert.equal(edge.conditionContext.supported, false);
    assert.equal(edge.conditionContext.selectionCertain, false);
  }
});
