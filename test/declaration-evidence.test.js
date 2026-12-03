import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createWorkspace } from '../src/server/workspace.js';
import { buildIndex } from '../src/web/items.js';

async function fixture(t, files) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'cthru-declaration-evidence-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  await mkdir(repo);
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(repo, name), content);
  const workspace = createWorkspace(path.join(base, 'analysis'));
  const state = await workspace.scan(repo);
  return { workspace, state, repo };
}

test('agent and browser agree on private method identities, class ownership and callable annotations', async t => {
  const { workspace, state } = await fixture(t, {
    'example#api.ts': [
      'class Reader { #load() { function nested() {} } }',
      'class Writer { #load() { function nested() {} } }',
      'export const count: (text: string) => number = value => value.length;',
      'type Converter = (n: number) => string;',
      'export const convert: Converter = n => String(n);',
      'export default class { onSave = (value: string): string => value; }',
    ].join('\n'),
    'package.json': JSON.stringify({ devDependencies: { typescript: '~6.0.0' } }),
  });
  assert.deepEqual(workspace.metadata().compiler, { scannerVersion: ts.version, subjectDeclaration: '~6.0.0' });
  const file = state.snapshot.files.find(f => f.path === 'example#api.ts');
  assert.equal(new Set(file.symbols.map(s => s.id)).size, file.symbols.length);
  const byName = new Map(file.symbols.map(s => [s.qualifiedName, s]));
  const browser = buildIndex(state.snapshot, state.agentAnalysis);
  for (const name of ['Reader.#load', 'Writer.#load', 'Reader.#load.nested', 'Writer.#load.nested', 'default.onSave']) {
    const symbol = byName.get(name);
    const context = await workspace.context({ kind: 'symbol', id: symbol.id });
    assert.equal(context.selection.symbol.qualifiedName, name);
    assert.equal(context.selection.symbol.startLine, browser.getAny(symbol.id).record.startLine);
  }
  const count = byName.get('count');
  assert.equal(count.returnType, 'number');
  assert.equal(count.parameters[0].name, 'value');
  assert.equal(count.parameters[0].type, 'string');
  assert.equal(byName.get('convert').returnType, null);
  const alias = await workspace.context({ kind: 'symbol', id: byName.get('convert').id });
  assert.equal(alias.files[0].symbols[0].declaredCallableType, 'Converter');
});

test('a parsed file above one MiB supplies bounded, hash-checked evidence', async t => {
  const source = '//' + 'a'.repeat(1024 * 1024) + '\nexport function ready() { return true; }';
  const { workspace, state, repo } = await fixture(t, { 'large.ts': source });
  const file = state.snapshot.files[0];
  assert.equal(file.analysisStatus, 'parsed');
  assert.equal(file.readable, true);
  assert.equal((await workspace.sourcePage(file.id, 2, 2)).text, source.split('\n')[1]);
  const first = await workspace.sourcePage(file.id, 1, 1);
  assert.ok(first.textBytes <= 32768);
  assert.ok(first.nextPosition.byteOffset > 0);
  await writeFile(path.join(repo, 'large.ts'), source.replace('ready', 'other'));
  await assert.rejects(workspace.sourcePage(file.id, 2, 2), /changed|refresh/i);
});
