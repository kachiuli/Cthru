import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanRepository } from "../src/analysis/scanner.js";
import { queryWorkspace } from "../src/server/query.js";

async function fixture(t, files) {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-node-loader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [relativePath, source] of Object.entries(files)) {
    const absolutePath = path.join(root, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, source);
  }
  return scanRepository(root);
}

test("module-relative URL dynamic imports resolve without treating uncertain URLs as literals", async (t) => {
  const snapshot = await fixture(t, {
    "jobs.mjs": "export const run = true;\n",
    "main.mjs": [
      "await import('./jobs.mjs');",
      "await import(new URL('./jobs.mjs', import.meta.url).href);",
      "await import(new URL('./jobs.mjs', import.meta.url));",
      "function shadowed(URL) { return import(new URL('./jobs.mjs', import.meta.url).href); }",
      "await import(new URL(target, import.meta.url).href);",
      "await import(new URL('./jobs.mjs', baseUrl).href);",
    ].join("\n"),
  });

  const edges = snapshot.edges
    .filter((edge) => edge.from === "main.mjs" && edge.kind === "dynamic-import")
    .sort((left, right) => left.line - right.line);
  assert.deepEqual(edges.map((edge) => [
    edge.line,
    edge.to,
    edge.computed,
    edge.reason,
    edge.moduleLoadReason,
  ]), [
    [1, "jobs.mjs", false, null, "dynamic-import"],
    [2, "jobs.mjs", false, null, "dynamic-import-url"],
    [3, "jobs.mjs", false, null, "dynamic-import-url"],
    [4, null, true, "computed-specifier", "dynamic-import"],
    [5, null, true, "computed-specifier", "dynamic-import"],
    [6, null, true, "computed-specifier", "dynamic-import"],
  ]);
});

test("URL imports and loader bases never substitute a nearby module for a literal URL", async t => {
  const snapshot = await fixture(t, {
    "app.mjs": [
      "import { createRequire } from 'node:module';",
      "await import(new URL('./module.js', import.meta.url));",
      "await import(new URL('./folder', import.meta.url).href);",
      "const load = createRequire(new URL('./lib/', import.meta.url));",
      "load('./job.cjs');",
    ].join("\n"),
    "module.ts": "", "folder/index.js": "", "lib/job.cjs":"", "job.cjs":"",
  });
  for (const edge of snapshot.edges.filter(e => e.line > 1)) {
    assert.equal(edge.to,null,edge.specifier);
    assert.equal(edge.resolution,"unresolved");
    assert.equal(edge.association,null);
  }
  assert.equal(snapshot.coverage.unresolvedLiterals,3);
});

test("parentheses preserve URL provenance and converting a builtin name to a file URL needs review", async t => {
  const snapshot = await fixture(t, {
    "main.mjs": [
      "import { createRequire } from 'node:module';",
      "import { pathToFileURL } from 'node:url';",
      "const req = createRequire((import.meta.url));",
      "await import((new URL('./jobs.mjs', import.meta.url)));",
      "await import(pathToFileURL((req.resolve('./jobs.mjs'))).href);",
      "await import(pathToFileURL(req.resolve('node:fs')).href);",
    ].join("\n"),
    "jobs.mjs": "",
  });
  const imports = snapshot.edges.filter(e => e.kind === "dynamic-import").sort((a,b) => a.line-b.line);
  assert.deepEqual(imports.map(e => [e.to,e.resolution]), [
    ["jobs.mjs","internal"], ["jobs.mjs","internal"], [null,"unresolved"],
  ]);
});

test("immutable createRequire aliases resolve from their declared base", async (t) => {
  const snapshot = await fixture(t, {
    "app.mjs": [
      "import { createRequire } from 'node:module';",
      "const require = createRequire(new URL('./lib/index.cjs', import.meta.url));",
      "const req = createRequire(import.meta.url);",
      "const unknown = createRequire(baseUrl);",
      "let mutable = createRequire(import.meta.url);",
      "export const first = require('./one.cjs');",
      "export const second = req('./two.cjs');",
      "export const uncertain = unknown('./one.cjs');",
      "export const maybe = mutable('./two.cjs');",
      "function local(req) { return req('./shadow.cjs'); }",
      "{ const require = local; require('./shadow.cjs'); }",
    ].join("\n"),
    "one.cjs": "module.exports = 'root';\n",
    "two.cjs": "module.exports = 'two';\n",
    "shadow.cjs": "module.exports = 'shadow';\n",
    "lib/index.cjs": "",
    "lib/one.cjs": "module.exports = 'sub';\n",
  });

  const edges = snapshot.edges
    .filter((edge) => edge.from === "app.mjs" && edge.kind === "require")
    .sort((left, right) => left.line - right.line);
  assert.deepEqual(edges.map((edge) => [
    edge.line,
    edge.specifier,
    edge.to,
    edge.reason,
    edge.moduleLoadReason,
    edge.resolutionBase ?? null,
  ]), [
    [6, "./one.cjs", "lib/one.cjs", null, "create-require-call", "lib/index.cjs"],
    [7, "./two.cjs", "two.cjs", null, "create-require-call", "app.mjs"],
    [8, "./one.cjs", null, "create-require-base-unavailable", "create-require-call", null],
    [9, "./two.cjs", null, "create-require-binding-mutable", "create-require-call", null],
  ]);
  const state = {snapshot, stateRevision:"one", agentAnalysis:{groups:[],roles:[],relationships:[],assessments:[]}, rules:[]};
  const query = queryWorkspace(state,{collection:"edges"});
  const first = query.items.find(e => e.line === 6);
  assert.equal(first.resolutionBase,"lib/index.cjs");
  assert.equal(first.resolutionMode,"require");
});

test("dynamic imports through createRequire.resolve retain the require base and conditions", async (t) => {
  const snapshot = await fixture(t, {
    "package.json": JSON.stringify({
      name: "loader-fixture",
      type: "module",
      imports: {
        "#job": {
          import: "./import-job.mjs",
          require: "./require-job.cjs",
        },
      },
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", allowJs: true },
      include: ["**/*"],
    }),
    "loader.mjs": [
      "import { createRequire } from 'node:module';",
      "import { pathToFileURL as toURL } from 'node:url';",
      "const req = createRequire(import.meta.url);",
      "const libReq = createRequire(new URL('./lib/index.cjs', import.meta.url));",
      "const unknown = createRequire(baseUrl);",
      "export const wrapped = await import(toURL(req.resolve('./jobs.mjs')).href);",
      "export const direct = await import(req.resolve('./jobs.mjs'));",
      "export const conditional = await import(toURL(libReq.resolve('#job')).href);",
      "function shadowed(req) { return import(toURL(req.resolve('./jobs.mjs')).href); }",
      "await import(toURL(req.resolve(target)).href);",
      "await import(toURL(unknown.resolve('./jobs.mjs')).href);",
      "function local(toURL) { return import(toURL(req.resolve('./jobs.mjs')).href); }",
    ].join("\n"),
    "jobs.mjs": "export const run = true;\n",
    "import-job.mjs": "export const mode = 'import';\n",
    "require-job.cjs": "module.exports = { mode: 'require' };\n",
    "lib/index.cjs": "",
  });

  const edges = snapshot.edges
    .filter((edge) => edge.from === "loader.mjs" && edge.kind === "dynamic-import")
    .sort((left, right) => left.line - right.line);
  assert.deepEqual(edges.map((edge) => [
    edge.line,
    edge.specifier,
    edge.to,
    edge.computed,
    edge.reason,
    edge.moduleLoadReason,
    edge.resolutionBase ?? null,
    edge.resolutionMode ?? null,
  ]), [
    [6, "./jobs.mjs", "jobs.mjs", false, null, "dynamic-import-create-require-resolve", "loader.mjs", "require"],
    [7, "./jobs.mjs", "jobs.mjs", false, null, "dynamic-import-create-require-resolve", "loader.mjs", "require"],
    [8, "#job", "require-job.cjs", false, null, "dynamic-import-create-require-resolve", "lib/index.cjs", "require"],
    [9, "toURL(req.resolve('./jobs.mjs')).href", null, true, "computed-specifier", "dynamic-import", null, null],
    [10, "toURL(req.resolve(target)).href", null, true, "computed-specifier", "dynamic-import-create-require-resolve", "loader.mjs", "require"],
    [11, "./jobs.mjs", null, false, "create-require-base-unavailable", "dynamic-import-create-require-resolve", null, "require"],
    [12, "toURL(req.resolve('./jobs.mjs')).href", null, true, "computed-specifier", "dynamic-import", null, null],
  ]);
  assert.equal(edges[2].conditionContext.referenceMode, "require");
  assert.ok(edges[2].conditionContext.activeConditions.includes("require"));
  assert.ok(!edges[2].conditionContext.activeConditions.includes("import"));
  const refreshed = await scanRepository(snapshot.root, { previousSnapshot: snapshot });
  assert.deepEqual(refreshed.edges, snapshot.edges);
});
