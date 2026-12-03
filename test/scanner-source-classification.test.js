import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readSource, scan } from "../src/scanner.js";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-source-classification-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "source-classification" }));
  return root;
}

test("does not treat calls to a lexically bound assertion named require as module loads", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "src", "dependency.cjs"), "module.exports = 1;\n");
  await writeFile(path.join(root, "src", "main.ts"), [
    "let deferred: boolean;",
    "require(1 === 1);",
    "const require = (condition: boolean): void => { if (!condition) throw Error(); };",
    "function nested(require: (value: boolean) => void) { require(true); }",
    "function delegated({ require }: { require: (value: boolean) => void }) { require(true); }",
    "try { deferred = true; } catch { deferred = false; }",
  ].join("\n"));
  await writeFile(path.join(root, "src", "common.cjs"), [
    "const dependency = require('./dependency.cjs');",
    "module.exports = dependency;",
  ].join("\n"));
  await writeFile(path.join(root, "src", "scoped.cjs"), [
    "const dependency = require('./dependency.cjs');",
    "{ const require = condition => { if (!condition) throw Error(); }; require(true); }",
    "module.exports = dependency;",
  ].join("\n"));
  await writeFile(path.join(root, "src", "loader.mjs"), [
    "import { createRequire as makeRequire } from 'node:module';",
    "import * as nodeModule from 'node:module';",
    "const require = makeRequire(import.meta.url);",
    "export const dependency = require('./dependency.cjs');",
    "export function genuine() { const require = makeRequire(import.meta.url); return require('./dependency.cjs'); }",
    "export function namespace() { const require = nodeModule.createRequire(import.meta.url); return require('./dependency.cjs'); }",
    "export function fake(makeRequire) { const require = makeRequire(); return require('assertion'); }",
  ].join("\n"));
  await writeFile(path.join(root, "src", "catch.cjs"), [
    "const dependency = require('./dependency.cjs');",
    "try { throw { require: value => value }; } catch ({ require }) { require(true); }",
    "module.exports = dependency;",
  ].join("\n"));
  await writeFile(path.join(root, "src", "type-loader.ts"), [
    "import type { createRequire } from 'node:module';",
    "const require = createRequire(import.meta.url);",
    "export const value = require(moduleName);",
  ].join("\n"));
  await writeFile(path.join(root, "src", "types.ts"), "export type require = unknown;\n");
  await writeFile(path.join(root, "src", "type-only-require.ts"), [
    "import type { require } from './types.js';",
    "export const dependency = require('./dependency.cjs');",
  ].join("\n"));

  const snapshot = await scan(root);
  assert.equal(snapshot.edges.filter((edge) => edge.from === "src/main.ts").length, 0);
  assert.equal(snapshot.edges.find((edge) => edge.from === "src/common.cjs")?.to, "src/dependency.cjs");
  assert.equal(snapshot.edges.filter((edge) => edge.from === "src/scoped.cjs").length, 1);
  assert.equal(snapshot.edges.filter((edge) => edge.from === "src/catch.cjs").length, 1);
  assert.equal(snapshot.edges.filter((edge) => edge.from === "src/loader.mjs" && edge.kind === "require").length, 3);
  assert.equal(snapshot.edges.filter((edge) => edge.from === "src/type-loader.ts" && edge.kind === "require").length, 0);
  assert.equal(
    snapshot.edges.find((edge) => edge.from === "src/type-only-require.ts" && edge.kind === "require")?.to,
    "src/dependency.cjs",
  );
  assert.equal(
    snapshot.edges.find((edge) => edge.from === "src/loader.mjs" && edge.kind === "require")?.to,
    "src/dependency.cjs",
  );
  assert.equal(snapshot.coverage.computedReferences, 0);
});

test("parses and serves valid UTF-8 TypeScript containing NUL data while rejecting binary bytes", async (t) => {
  const root = await fixture(t);
  const source = "export const separator = `day\u0000owner`;\n";
  const bomSource = "\ufeffexport function withBom(): boolean { return true; }\n";
  await writeFile(path.join(root, "src", "separator.ts"), source);
  await writeFile(path.join(root, "src", "bom.ts"), bomSource);
  await writeFile(path.join(root, "src", "binary.ts"), Buffer.alloc(2_048));
  await writeFile(path.join(root, "src", "invalid.ts"), Buffer.from([0xff, 0xfe, 0xfd]));

  const snapshot = await scan(root);
  assert.equal(snapshot.files.find((file) => file.path === "src/separator.ts")?.analysisStatus, "parsed");
  assert.equal(await readSource(snapshot, "src/separator.ts"), source);
  const bom = snapshot.files.find((file) => file.path === "src/bom.ts");
  assert.equal(bom?.symbols.find((symbol) => symbol.name === "withBom")?.line, 1);
  assert.equal(await readSource(snapshot, "src/bom.ts"), bomSource);
  for (const filename of ["src/binary.ts", "src/invalid.ts"]) {
    const file = snapshot.files.find((candidate) => candidate.path === filename);
    assert.equal(file?.analysisStatus, "skipped-error");
    assert.ok(snapshot.warnings.some((warning) => warning.path === filename && warning.code === "binary-source"));
    await assert.rejects(() => readSource(snapshot, filename), /binary/i);
  }
});
