import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readSource as readAnalysisSource, scanRepository } from '../src/analysis/scanner.js';
import { readSource, scan, workingTreeRevision } from '../src/scanner.js';
import { resolutionSummary } from '../src/resolution-status.js';

async function fixture(t, prefix = 'cthru-human-review-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function write(root, relative, value) {
  const target = path.join(root, ...relative.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, value);
}

test('nested manifests need workspace or explicit local-link evidence', async (t) => {
  const root = await fixture(t);
  await write(root, 'package.json', JSON.stringify({ name: 'root', dependencies: { foo: '^1.0.0' } }));
  await write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { moduleResolution: 'Bundler' } }));
  await write(root, 'src/app.ts', "import { value } from 'foo'; export { value };\n");
  await write(root, 'fixtures/foo/package.json', JSON.stringify({ name: 'foo', exports: './index.ts' }));
  await write(root, 'fixtures/foo/index.ts', 'export const value = 1;\n');
  const registry = await scanRepository(root);
  const registryEdge = registry.edges.find((edge) => edge.specifier === 'foo');
  assert.equal(registryEdge.resolution, 'external');
  assert.equal(registryEdge.externalKind, 'declared-package');
  assert.equal(registryEdge.targetId, null);

  await write(root, 'package.json', JSON.stringify({ name: 'root', dependencies: { foo: 'file:fixtures/foo' } }));
  const linked = await scanRepository(root);
  assert.equal(linked.edges.find((edge) => edge.specifier === 'foo').to, 'fixtures/foo/index.ts');
});

test('a workspace package named build remains inventory-visible', async (t) => {
  const root = await fixture(t);
  await write(root, 'package.json', JSON.stringify({ name: 'root', private: true }));
  await write(root, 'pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n");
  await write(root, 'packages/build/package.json', JSON.stringify({ name: '@fixture/build' }));
  await write(root, 'packages/build/src/index.ts', 'export const build = true;\n');
  const snapshot = await scanRepository(root);
  assert.ok(snapshot.files.some((file) => file.path === 'packages/build/src/index.ts'));
  assert.ok(snapshot.packages.some((pkg) => pkg.path === 'packages/build'));
});

test('requested source outranks earlier assets at the inventory cap', async (t) => {
  const root = await fixture(t);
  await write(root, 'a/one.bin', 'one');
  await write(root, 'a/two.bin', 'two');
  await write(root, 'z/app.ts', 'export const app = true;\n');
  const snapshot = await scanRepository(root, { maxFiles: 1, scope: ['z/**'] });
  assert.deepEqual(snapshot.files.map((file) => file.path), ['z/app.ts']);
  assert.equal(snapshot.coverage.inventoryTruncated, true);
  assert.equal(snapshot.coverage.parsedFiles, 1);
});

test('project configurations outrank later source when the inventory is capped', async (t) => {
  const root = await fixture(t);
  await write(root, 'a.bin', 'asset');
  await write(root, 'b/tsconfig.json', '{}');
  await write(root, 'c/tsconfig.json', '{}');
  await write(root, 'z/app.ts', 'export const app = true;\n');

  const snapshot = await scanRepository(root, { maxFiles: 2 });
  assert.deepEqual(snapshot.files.map((file) => file.path), [
    'b/tsconfig.json',
    'c/tsconfig.json',
  ]);
});

test('JSDoc imports and triple-slash path references are type-only dependencies', async (t) => {
  const root = await fixture(t);
  await write(root, 'package.json', JSON.stringify({ name: 'types', type: 'module' }));
  await write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { moduleResolution: 'Bundler', allowJs: true } }));
  await write(root, 'src/model.ts', 'export interface Model { id: string }\n');
  await write(root, 'src/shared.ts', 'export interface Shared { ok: true }\n');
  await write(root, 'src/app.js', '/** @param {import("./model.js").Model} model */\nexport function use(model) { return model.id; }\n');
  await write(root, 'src/tagged.js', [
    '/**',
    ' * @import { Model as ImportedModel } from "./model.js"',
    ' * @param {ImportedModel} model',
    ' */',
    'export function useTag(model) { return model.id; }',
  ].join('\n'));
  await write(root, 'src/ref.ts', '/// <reference path="./shared.ts" />\nexport type Value = Shared;\n');
  const snapshot = await scanRepository(root);
  for (const [from, specifier, target] of [
    ['src/app.js', './model.js', 'src/model.ts'],
    ['src/tagged.js', './model.js', 'src/model.ts'],
    ['src/ref.ts', './shared.ts', 'src/shared.ts'],
  ]) {
    const edge = snapshot.edges.find((candidate) => candidate.from === from && candidate.specifier === specifier);
    assert.equal(edge.to, target);
    assert.equal(edge.typeOnly, true);
    assert.equal(edge.moduleLoad, 'erased');
  }
  assert.equal(snapshot.edges.find(edge => edge.from === 'src/tagged.js').moduleLoadReason, 'jsdoc-import-tag');
});

test('comment-shaped text outside JSDoc does not create type dependencies', async (t) => {
  const root = await fixture(t);
  await write(root, 'package.json', JSON.stringify({ name: 'types', type: 'module' }));
  await write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { moduleResolution: 'Bundler', allowJs: true } }));
  await write(root, 'src/model.ts', 'export interface Model { id: string }\n');
  await write(root, 'src/app.js', [
    '/** @type {import("./model.js").Model} */',
    'export let model;',
    'export const quoted = \'/** @type {import("./missing-string.js").Missing} */\';',
    'export const templated = `/** @type {import("./missing-template.js").Missing} */`;',
    'export const interpolated = `${model}/** @type {import("./missing-interpolation.js").Missing} */`;',
    '// /** @type {import("./missing-line-comment.js").Missing} */',
    'const glob = "src/**";',
    'export const load = () => import("./model.js");',
    'const other = "src/**/*";',
  ].join('\n'));
  await write(root, 'src/view.jsx', 'export const view = <div>/** import("./missing-jsx.js") */</div>;\n');

  const snapshot = await scanRepository(root);
  assert.deepEqual(snapshot.edges.map(edge => [edge.specifier, edge.moduleLoadReason]).sort(), [
    ['./model.js', 'dynamic-import'],
    ['./model.js', 'jsdoc-import-type'],
  ]);
  assert.equal(snapshot.literalResolutionComplete, true);
});

test('JSDoc prose does not become a dependency and source lines follow ECMAScript terminators', async (t) => {
  const root = await fixture(t);
  await write(root, 'src/app.js', '/** Example only: import("./ghost.js") */\n'
    + 'export function first() {}\r'
    + 'export function second() {}\u2028'
    + 'export function third() {}\u2029'
    + 'export function fourth() {}\r\n'
    + 'export function fifth() {}');
  const snapshot = await scanRepository(root);
  assert.equal(snapshot.edges.length, 0);
  const file = snapshot.files.find(candidate => candidate.path === 'src/app.js');
  assert.deepEqual(file.symbols.map(symbol => [symbol.name, symbol.line]), [
    ['first', 2], ['second', 3], ['third', 4], ['fourth', 5], ['fifth', 6],
  ]);
  const excerpt = await readAnalysisSource(snapshot, file.id, 3, 4);
  assert.equal(excerpt.totalLines, 6);
  assert.equal(excerpt.text, 'export function second() {}\nexport function third() {}');
});

test('external provenance, source access, overloads and route handlers stay explicit', async (t) => {
  const root = await fixture(t);
  await write(root, 'package.json', JSON.stringify({ name: 'fixture', dependencies: { stripe: '^1.0.0' } }));
  await write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { moduleResolution: 'Bundler' } }));
  await write(root, 'src/secrets/manager.ts', [
    "import fs from 'node:fs';",
    "import Stripe from 'stripe';",
    "import virtual from 'not-declared';",
    'export function parse(value: string): string;',
    'export function parse(value: number): string;',
    'export function parse(value: string | number) { return String(value); }',
    "router.get('/orders', (request, response) => response.send('ok'));",
    'export { fs, Stripe, virtual };',
  ].join('\n'));
  await write(root, '.env.example', 'TOKEN=replace-me\n');
  await write(root, '.env.local', 'TOKEN=private\n');
  const snapshot = await scanRepository(root);
  assert.equal(snapshot.edges.find((edge) => edge.specifier === 'node:fs').externalKind, 'runtime-builtin');
  assert.equal(snapshot.edges.find((edge) => edge.specifier === 'stripe').externalKind, 'declared-package');
  assert.equal(snapshot.edges.find((edge) => edge.specifier === 'not-declared').externalKind, 'undeclared-or-virtual');
  const file = snapshot.files.find((candidate) => candidate.path === 'src/secrets/manager.ts');
  const parse = file.symbols.filter((symbol) => symbol.name === 'parse');
  assert.equal(parse.length, 1);
  assert.equal(parse[0].overloads.length, 2);
  assert.equal(parse[0].aliases.length, 2);
  assert.ok(file.symbols.some((symbol) => symbol.kind === 'handler' && symbol.name === 'get /orders handler'));
  assert.equal(file.readable, false);
  await assert.rejects(readSource(snapshot, file.path), /blocked/);
  const previous = process.env.CTHRU_REVIEW_SOURCE;
  try {
    process.env.CTHRU_REVIEW_SOURCE = path.join(snapshot.root,file.path);
    const allowed = await scanRepository(root);
    assert.equal(allowed.files.find(f=>f.id===file.id).readable, true);
    assert.match(await readSource(allowed, file.path), /function parse/);
    process.env.CTHRU_REVIEW_SOURCE = path.dirname(process.env.CTHRU_REVIEW_SOURCE);
    await assert.rejects(readSource(allowed, file.path), /blocked/);
  } finally {
    if (previous === undefined) delete process.env.CTHRU_REVIEW_SOURCE;
    else process.env.CTHRU_REVIEW_SOURCE = previous;
  }
  await assert.rejects(readSource(snapshot, '.env.example'), /blocked/);
  await assert.rejects(readSource(snapshot, '.env.local'), /blocked|limited/i);
});

test('source and inventory revisions separate relevant text from unrelated assets', async (t) => {
  const root = await fixture(t);
  await write(root, 'src/app.ts', 'export const app = 1;\n');
  await write(root, 'asset.bin', 'first');
  const first = await scanRepository(root);
  assert.equal(await workingTreeRevision(root), first.revision);
  await write(root, 'asset.bin', 'second');
  const assetChanged = await scanRepository(root);
  assert.equal(assetChanged.revision, first.revision);
  assert.equal(await workingTreeRevision(root), first.revision);
  assert.notEqual(assetChanged.inventoryRevision, first.inventoryRevision);
  await write(root, 'src/app.ts', 'export const app = 2;\n');
  const sourceChanged = await scanRepository(root);
  assert.notEqual(sourceChanged.revision, first.revision);
  assert.equal(await workingTreeRevision(root), sourceChanged.revision);
});

test('live revision checks retain readable configuration and rule inputs', async (t) => {
  const root = await fixture(t);
  await write(root, 'src/app.ts', 'export const app = 1;\n');
  await write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } }));
  await write(root, '.cthru/rules/boundary.yaml', 'id: boundary\n');
  const first = await scanRepository(root);
  assert.equal(await workingTreeRevision(root), first.revision);
  await write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { strict: false } }));
  assert.notEqual(await workingTreeRevision(root), first.revision);
  const second = await scanRepository(root);
  await write(root, '.cthru/rules/boundary.yaml', 'id: boundary\ntitle: Changed\n');
  assert.notEqual(await workingTreeRevision(root), second.revision);
});

test('coverage recommends a budget and configuration-reference gaps are in the headline', async (t) => {
  const root = await fixture(t);
  await write(root, 'tsconfig.json', JSON.stringify({ files: [], references: [{ path: './missing.json' }] }));
  await write(root, 'src/a.ts', `export const value = '${'x'.repeat(1200)}';\n`);
  const snapshot = await scanRepository(root, { maxTotalAnalyzedBytes: 100 });
  assert.ok(snapshot.coverage.eligibleAnalyzedBytes > 100);
  assert.ok(snapshot.coverage.additionalBudgetBytes > 0);
  assert.ok(snapshot.coverage.recommendedBudgetMiB >= 1);
  assert.match(resolutionSummary(snapshot), /incomplete|configuration/i);
});
