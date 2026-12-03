import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

import { scanRepository } from '../src/analysis/scanner.js';
import { evaluateRule, parseRule } from '../src/server/rules.js';

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split('/'));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

function resolveWithTypeScript(root, specifier, importer, options) {
  return ts.resolveModuleName(
    specifier,
    path.join(root, ...importer.split('/')),
    options,
    ts.sys,
  ).resolvedModule?.resolvedFileName;
}

test('legacy workspace entries keep runtime implementations separate from declarations', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-legacy-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, 'package.json', JSON.stringify({ name: 'fixture', private: true }));
  await write(root, 'packages/model/package.json', JSON.stringify({
    name: '@fixture/model',
    types: './src/index.d.ts',
    module: './src/index.mjs',
    main: './src/index.js',
  }));
  await write(root, 'packages/model/src/index.d.ts', 'export declare const value: number;\n');
  await write(root, 'packages/model/src/index.mjs', 'export const value = 2;\n');
  await write(root, 'packages/model/src/index.js', 'export const value = 1;\n');
  await write(root, 'apps/api/package.json', JSON.stringify({
    name: '@fixture/api',
    type: 'module',
    dependencies: { '@fixture/model': 'workspace:*' },
  }));
  await write(root, 'apps/api/tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', verbatimModuleSyntax: true },
  }));
  await write(root, 'apps/api/src/main.ts', [
    "import { value } from '@fixture/model';",
    "import type { value as Value } from '@fixture/model';",
    'export { value };',
    'export type ModelValue = typeof Value;',
  ].join('\n'));
  await write(root, 'apps/api/src/types-only.ts', "import { type value as ModelValue } from '@fixture/model'; export type Model = typeof ModelValue;\n");
  await write(root, 'apps/web/package.json', JSON.stringify({
    name: '@fixture/web',
    type: 'module',
    dependencies: { '@fixture/model': 'workspace:*' },
  }));
  await write(root, 'apps/web/tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' },
  }));
  await write(root, 'apps/web/src/main.ts', "import { value } from '@fixture/model'; export { value };\n");

  const snapshot = await scanRepository(root);
  const imports = snapshot.edges.filter((edge) => edge.from === 'apps/api/src/main.ts');
  const runtime = imports.find((edge) => !edge.typeOnly);
  const type = imports.find((edge) => edge.typeOnly);
  assert.equal(runtime.to, 'packages/model/src/index.js');
  assert.equal(runtime.association.entryField, 'main');
  assert.equal(type.to, 'packages/model/src/index.d.ts');
  assert.equal(type.association.entryField, 'types');
  const inlineTypes = snapshot.edges.filter((edge) => edge.from === 'apps/api/src/types-only.ts');
  assert.equal(inlineTypes.find((edge) => edge.typeOnly).to, 'packages/model/src/index.d.ts');
  assert.equal(inlineTypes.find((edge) => edge.synthetic).to, 'packages/model/src/index.js');
  assert.equal(inlineTypes.find((edge) => edge.synthetic).moduleLoad, 'runtime');
  const bundled = snapshot.edges.find((edge) => edge.from === 'apps/web/src/main.ts');
  assert.equal(bundled.to, 'packages/model/src/index.mjs');
  assert.equal(bundled.association.entryField, 'module');

  const rule = parseRule(`
id: api-model-boundary
title: Keep model runtime behind the service
requirement: API source must not load the model implementation directly.
rationale: Preserve the service boundary.
categories: [Static analysis]
scope:
  include: [apps/api/src/**]
check:
  kind: forbid-import
  targets: [packages/model/src/index.js]
`);
  const evaluation = evaluateRule(snapshot, rule);
  assert.equal(evaluation.status, 'violation-found');
  assert.equal(evaluation.findings[0].edgeId, runtime.id);
});

test('Node ignores bundler-only entries and declaration files never certify runtime targets', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-runtime-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, 'package.json', JSON.stringify({ name: 'fixture', private: true }));
  await write(root, 'packages/module-only/package.json', JSON.stringify({
    name: '@fixture/module-only',
    types: './src/index.d.ts',
    module: './src/index.mjs',
  }));
  await write(root, 'packages/module-only/src/index.d.ts', 'export declare const value: number;\n');
  await write(root, 'packages/module-only/src/index.mjs', 'export const value = 1;\n');
  await write(root, 'packages/declaration-only/package.json', JSON.stringify({
    name: '@fixture/declaration-only',
    types: './src/index.d.ts',
    main: './src/index.js',
  }));
  await write(root, 'packages/declaration-only/src/index.d.ts', 'export declare const value: number;\n');
  await write(root, 'packages/variant/package.json', JSON.stringify({
    name: '@fixture/variant',
    main: './src/index.js',
  }));
  await write(root, 'packages/variant/src/index.native.ts', 'export const value = 2;\n');
  await write(root, 'apps/node/package.json', JSON.stringify({
    name: '@fixture/node', type: 'module', dependencies: {
      '@fixture/module-only': 'workspace:*',
      '@fixture/declaration-only': 'workspace:*',
      '@fixture/variant': 'workspace:*',
    },
  }));
  await write(root, 'apps/node/tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', moduleSuffixes: ['.native', ''] },
  }));
  await write(root, 'apps/node/main.ts', [
    "import { value as moduleValue } from '@fixture/module-only';",
    "import { value as declarationValue } from '@fixture/declaration-only';",
    "import { value as variantValue } from '@fixture/variant';",
    'export { moduleValue, declarationValue, variantValue };',
  ].join('\n'));
  await write(root, 'apps/web/package.json', JSON.stringify({
    name: '@fixture/web', type: 'module', dependencies: { '@fixture/module-only': 'workspace:*' },
  }));
  await write(root, 'apps/web/tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' },
  }));
  await write(root, 'apps/web/main.ts', "import { value } from '@fixture/module-only'; export { value };\n");

  const snapshot = await scanRepository(root);
  const nodeEdges = snapshot.edges.filter((edge) => edge.from === 'apps/node/main.ts');
  const moduleOnly = nodeEdges.find((edge) => edge.specifier === '@fixture/module-only');
  const declarationOnly = nodeEdges.find((edge) => edge.specifier === '@fixture/declaration-only');
  assert.equal(moduleOnly.resolution, 'unresolved');
  assert.equal(moduleOnly.reason, 'workspace-target-missing');
  assert.equal(declarationOnly.resolution, 'unresolved');
  assert.equal(declarationOnly.reason, 'workspace-target-missing');
  const variant = nodeEdges.find((edge) => edge.specifier === '@fixture/variant');
  assert.equal(variant.to, 'packages/variant/src/index.native.ts');
  assert.equal(variant.association.moduleSuffix, '.native');
  assert.equal(snapshot.edges.find((edge) => edge.from === 'apps/web/main.ts').to, 'packages/module-only/src/index.mjs');
});

test('legacy package outputs associate with source through rootDir and outDir', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-legacy-output-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, 'package.json', JSON.stringify({ name: 'fixture', private: true }));
  await write(root, 'packages/model/package.json', JSON.stringify({
    name: '@fixture/model',
    types: './dist/index.d.ts',
    main: './dist/index.js',
  }));
  await write(root, 'packages/model/tsconfig.json', JSON.stringify({
    compilerOptions: { rootDir: 'src', outDir: 'dist', module: 'NodeNext', moduleResolution: 'NodeNext' },
  }));
  await write(root, 'packages/model/src/index.ts', 'export const value = 1;\n');
  await write(root, 'apps/api/package.json', JSON.stringify({
    name: '@fixture/api', type: 'module', dependencies: { '@fixture/model': 'workspace:*' },
  }));
  await write(root, 'apps/api/tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext' },
  }));
  await write(root, 'apps/api/main.ts', "import { value } from '@fixture/model'; export { value };\n");

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => candidate.from === 'apps/api/main.ts');
  assert.equal(edge.to, 'packages/model/src/index.ts');
  assert.equal(edge.resolutionKind, 'source-output');
  assert.equal(edge.association.entryField, 'main');
  assert.equal(edge.association.declaredTarget, './dist/index.js');
  assert.equal(edge.association.outputPath, 'packages/model/dist/index.js');
});

test('rootDirs and Classic resolution follow TypeScript or report unknown targets honestly', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-config-resolution-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, 'package.json', JSON.stringify({ name: 'fixture' }));
  await write(root, 'tsconfig.json', JSON.stringify({
    compilerOptions: {
      module: 'ESNext',
      moduleResolution: 'Node',
      rootDirs: ['src', 'generated'],
    },
  }));
  await write(root, 'src/main.ts', "import { model } from './model.js'; export { model };\n");
  await write(root, 'generated/model.ts', "export const model = 'generated';\n");
  await write(root, 'classic/tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Classic' },
  }));
  await write(root, 'classic/main.ts', "import { value } from 'value'; import unknown from 'unknown-package'; export { value, unknown };\n");
  await write(root, 'classic/value.ts', 'export const value = 1;\n');

  const snapshot = await scanRepository(root);
  const rootDirsEdge = snapshot.edges.find((edge) => edge.from === 'src/main.ts');
  assert.equal(rootDirsEdge.to, 'generated/model.ts');
  assert.equal(rootDirsEdge.resolutionKind, 'typescript-config');
  assert.deepEqual(rootDirsEdge.association.rootDirs, ['src', 'generated']);
  assert.equal(
    path.normalize(resolveWithTypeScript(root, './model.js', 'src/main.ts', {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      rootDirs: [path.join(root, 'src'), path.join(root, 'generated')],
    })),
    path.join(root, 'generated', 'model.ts'),
  );

  const classicEdges = snapshot.edges.filter((edge) => edge.from === 'classic/main.ts');
  const value = classicEdges.find((edge) => edge.specifier === 'value');
  const unknown = classicEdges.find((edge) => edge.specifier === 'unknown-package');
  assert.equal(value.to, 'classic/value.ts');
  assert.equal(value.resolutionKind, 'typescript-config');
  assert.equal(
    path.normalize(resolveWithTypeScript(root, 'value', 'classic/main.ts', {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Classic,
    })),
    path.join(root, 'classic', 'value.ts'),
  );
  assert.equal(unknown.resolution, 'unresolved');
  assert.equal(unknown.resolutionKind, 'config-incomplete');
  assert.equal(unknown.reason, 'unsupported-module-resolution:classic');
  assert.equal(snapshot.literalResolutionComplete, false);
});
