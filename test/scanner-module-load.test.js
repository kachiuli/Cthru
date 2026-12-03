import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { scanRepository } from "../src/analysis/scanner.js";
import { evaluateRule, parseRule } from "../src/server/rules.js";
import { resolutionSummary } from "../src/resolution-status.js";

const rule = parseRule(`
id: runtime-model-boundary
title: Do not load model modules at runtime
requirement: Consumers may reference model types but must not load model modules.
categories: [Static analysis]
scope:
  include: ["**/consumer.ts"]
rationale: Model declarations are compile-time contracts.
check:
  kind: forbid-import
  targets: ["**/model.ts"]
`);

function emitProgram(rootNames, compilerOptions) {
  const outputs = new Map();
  const host = ts.createCompilerHost(compilerOptions);
  const program = ts.createProgram(rootNames, compilerOptions, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")), []);
  const result = program.emit(undefined, (fileName, text) => outputs.set(path.basename(fileName), text));
  assert.equal(result.emitSkipped, false);
  return outputs;
}

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-module-load-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  for (const name of ["nonverbatim", "verbatim", "unknown", "commonjs"]) {
    await mkdir(path.join(root, name), { recursive: true });
    await writeFile(
      path.join(root, name, name === "commonjs" ? "model.cts" : "model.ts"),
      "export interface Model { id: string }\n",
    );
  }
  await writeFile(path.join(root, "nonverbatim", "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "Bundler",
      verbatimModuleSyntax: false,
    },
  }));
  await writeFile(
    path.join(root, "nonverbatim", "consumer.ts"),
    'import { Model } from "./model.js";\nexport const id = (value: Model) => value.id;\n',
  );
  await writeFile(
    path.join(root, "nonverbatim", "barrel.ts"),
    'export { Model } from "./model.js";\n',
  );
  await writeFile(path.join(root, "nonverbatim", "empty.ts"), 'import {} from "./model.js";\n');
  await writeFile(path.join(root, "verbatim", "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "Bundler",
      verbatimModuleSyntax: true,
    },
  }));
  await writeFile(
    path.join(root, "verbatim", "consumer.ts"),
    'import { type Model } from "./model.js";\nexport const id = (value: Model) => value.id;\n',
  );
  await writeFile(path.join(root, "verbatim", "empty.ts"), 'import {} from "./model.js";\n');
  await writeFile(
    path.join(root, "unknown", "consumer.ts"),
    'import { type Model } from "./model.js";\nexport const id = (value: Model) => value.id;\n',
  );
  await writeFile(path.join(root, "commonjs", "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      moduleResolution: "NodeNext",
      verbatimModuleSyntax: false,
    },
  }));
  await writeFile(
    path.join(root, "commonjs", "consumer.cts"),
    'import Models = require("./model.cjs");\nexport type Selected = Models.Model;\n',
  );
  await writeFile(
    path.join(root, "commonjs", "runtime.cts"),
    'import Models = require("./model.cjs");\nconsole.log(Models);\n',
  );
  return root;
}

test("matches TypeScript module loads while retaining type-binding evidence", async (t) => {
  const root = await fixture(t);
  const programOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
  };
  const nonverbatimEmit = emitProgram(
    [path.join(root, "nonverbatim", "model.ts"), path.join(root, "nonverbatim", "consumer.ts")],
    { ...programOptions, verbatimModuleSyntax: false },
  );
  const verbatimEmit = emitProgram(
    [path.join(root, "verbatim", "model.ts"), path.join(root, "verbatim", "consumer.ts")],
    { ...programOptions, verbatimModuleSyntax: true },
  );
  assert.doesNotMatch(nonverbatimEmit.get("consumer.js"), /from ["']\.\/model\.js["']/);
  assert.match(verbatimEmit.get("consumer.js"), /import \{\} from ["']\.\/model\.js["']/);
  const barrelEmit = emitProgram(
    [path.join(root, "nonverbatim", "model.ts"), path.join(root, "nonverbatim", "barrel.ts")],
    {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: false,
    },
  );
  assert.doesNotMatch(barrelEmit.get("barrel.js"), /from ["']\.\/model\.js["']/);
  const commonJsEmit = emitProgram(
    [
      path.join(root, "commonjs", "model.cts"),
      path.join(root, "commonjs", "consumer.cts"),
      path.join(root, "commonjs", "runtime.cts"),
    ],
    {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: false,
    },
  );
  assert.doesNotMatch(commonJsEmit.get("consumer.cjs"), /require\(["']\.\/model\.cjs["']\)/);
  assert.match(commonJsEmit.get("runtime.cjs"), /require\(["']\.\/model\.cjs["']\)/);

  const snapshot = await scanRepository(root);
  const from = (path) => snapshot.edges.filter((edge) => edge.from === path && edge.specifier === "./model.js");
  const nonverbatim = from("nonverbatim/consumer.ts");
  assert.equal(nonverbatim.length, 1);
  assert.equal(nonverbatim[0].moduleLoad, "erased");
  assert.equal(nonverbatim[0].moduleLoadReason, "nonverbatim-import-elided");
  assert.deepEqual(nonverbatim[0].bindings, [
    { name: "Model", typeOnly: false, explicitTypeOnly: false },
  ]);

  const verbatim = from("verbatim/consumer.ts");
  assert.equal(verbatim.length, 2);
  assert.ok(verbatim.some((edge) => edge.typeOnly && edge.moduleLoad === "erased"
    && edge.bindings[0]?.explicitTypeOnly === true));
  assert.ok(verbatim.some((edge) => !edge.typeOnly && edge.moduleLoad === "runtime"
    && edge.moduleLoadReason === "verbatim-inline-type-side-effect" && edge.bindings.length === 0));

  const erasedImportEquals = snapshot.edges.find((edge) => edge.from === "commonjs/consumer.cts");
  const runtimeImportEquals = snapshot.edges.find((edge) => edge.from === "commonjs/runtime.cts");
  assert.equal(erasedImportEquals.moduleLoad, "erased");
  assert.equal(erasedImportEquals.moduleLoadReason, "nonverbatim-import-elided");
  assert.equal(runtimeImportEquals.moduleLoad, "runtime");
  assert.equal(runtimeImportEquals.moduleLoadReason, "value-reference-preserved");

  const namedReexport = snapshot.edges.find((edge) => edge.from === "nonverbatim/barrel.ts");
  assert.equal(namedReexport.moduleLoad, "uncertain");
  assert.equal(namedReexport.moduleLoadReason, "named-reexport-symbol-kind-unknown");
  assert.equal(snapshot.edges.find((edge) => edge.from === "nonverbatim/empty.ts").moduleLoad, "erased");
  assert.equal(snapshot.edges.find((edge) => edge.from === "verbatim/empty.ts").moduleLoad, "runtime");

  const evaluation = evaluateRule(snapshot, rule);
  assert.equal(evaluation.status, "violation-found");
  assert.deepEqual(
    evaluation.findings.filter((finding) => finding.status === "violation-found").map((finding) => finding.sourcePath),
    ["verbatim/consumer.ts"],
  );
});

test("reports an unresolved runtime load when inline type emit settings are unknown", async (t) => {
  const root = await fixture(t);
  const snapshot = await scanRepository(root);
  const uncertain = snapshot.edges.filter(
    (edge) => edge.from === "unknown/consumer.ts" && edge.specifier === "./model.js",
  );
  assert.ok(uncertain.some((edge) => edge.typeOnly && edge.moduleLoad === "erased"));
  assert.ok(uncertain.some((edge) => !edge.typeOnly && edge.moduleLoad === "uncertain"));
  assert.ok(snapshot.coverage.uncertainModuleLoads >= 1);
  assert.equal(snapshot.literalResolutionComplete, true);
  assert.equal(snapshot.dependencyResolutionComplete, false);
  assert.match(resolutionSummary(snapshot), /uncertain runtime module-load behavior/);

  const onlyUnknown = {
    ...snapshot,
    files: snapshot.files.filter((file) => file.path.startsWith("unknown/")),
    edges: uncertain,
  };
  const evaluation = evaluateRule(onlyUnknown, rule);
  assert.equal(evaluation.status, "unresolved");
  assert.match(evaluation.findings[0].message, /runtime module load.*could not be determined/i);
});
