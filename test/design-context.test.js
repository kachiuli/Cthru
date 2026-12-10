import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildDesignCatalog } from '../src/server/design-context.js';

test('observed design catalog is portable and preserves distinct dependency provenance', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-context-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.git'), { recursive: true });
  await writeFile(path.join(root, '.git', 'config'), [
    '[remote "origin"]',
    '  url = https://user:secret@github.com/example/shop.git',
  ].join('\n'));
  const checkout = {
    id: 'file:src%2Fcheckout.ts', path: 'src/checkout.ts', hash: 'sha256:checkout',
    lineCount: 12,
    symbols: [{ id: 'symbol:checkout', name: 'checkout', qualifiedName: 'checkout', kind: 'function', signature: 'checkout()' }],
  };
  const storage = { id: 'file:src%2Fstorage.ts', path: 'src/storage.ts', hash: 'sha256:storage', symbols: [] };
  const edge = (id, binding, line, moduleLoad = 'runtime') => ({
    id, sourceId: checkout.id, targetId: storage.id, kind: 'import', specifier: './storage.js',
    line, moduleLoad, typeOnly: moduleLoad === 'erased', resolution: 'internal',
    bindings: [{ name: binding, typeOnly: moduleLoad === 'erased' }],
  });
  const state = {
    repositoryId: 'repository:absolute-path-id', stateRevision: 'state:one',
    snapshot: {
      root, name: 'shop', revision: 'sha256:one', coverage: { parsedFiles: 2 },
      files: [checkout, storage],
      packages: [{ id: 'package:.', name: 'shop', path: '.', manifestPath: 'package.json', fileIds: [checkout.id, storage.id] }],
      components: [{ id: 'component:src', name: 'Src', path: 'src', fileIds: [checkout.id, storage.id] }],
      edges: [edge('edge:submit', 'submitOrder', 2), edge('edge:receipt', 'getReceipt', 3), edge('edge:model', 'Receipt', 4, 'erased')],
    },
    agentAnalysis: {
      groups: [{ id: 'group:orders', title: 'Orders', fileIds: [checkout.id], stale: false }],
      roles: [{ nodeId: checkout.id, responsibility: 'Coordinates checkout.', stale: false }],
      relationships: [{ id: 'relationship:save', sourceId: 'symbol:checkout', targetId: storage.id, type: 'call', operation: 'saveOrder', basis: 'inferred', stale: false,
        evidence:[{fileId:checkout.id,startLine:1,endLine:4}] }],
    },
    rules: [{
      source: 'project', stale: false,
      rule: {
        id: 'orders-layer', title: 'Orders layer', requirement: 'Checkout uses approved storage.',
        categories: ['Codebase'], include: ['component:src'], exclude: [], rationale: 'Keep ownership clear.',
        check: { kind: 'forbid-import', targets: ['external:legacy-*'] },
      },
      evaluation: {
        status: 'violation-found', evaluatedRevision: 'sha256:one', included: [checkout.id], excluded: [storage.id],
        findings: [{ status: 'violation-found', fileId: checkout.id, edgeId: 'edge:submit', targetFileId: storage.id, message: 'Direct dependency.' }],
      },
    }],
  };

  const catalog = await buildDesignCatalog(state);
  assert.equal(catalog.repository.remote, 'github.com/example/shop');
  assert.match(catalog.repository.anchor, /^sha256:/);
  assert.doesNotMatch(JSON.stringify(catalog.repository), /secret|cthru-design-context/);
  assert.ok(catalog.nodes.some(node => node.id === 'directory:src' && node.kind === 'directory'));
  assert.equal(catalog.nodes.find(node => node.id === checkout.id).responsibility, 'Coordinates checkout.');
  assert.equal(catalog.nodes.find(node => node.id === checkout.id).lineCount, 12);
  assert.deepEqual(catalog.refs.filter(ref => ref.sourceId === checkout.id).map(ref => [ref.id, ref.type, ref.bindings]), [
    ['edge:submit', 'runtime-import', ['submitOrder']],
    ['edge:receipt', 'runtime-import', ['getReceipt']],
    ['edge:model', 'type-import', ['Receipt']],
  ]);
  assert.equal(catalog.refs.find(ref => ref.id === 'relationship:save').type, 'call');
  assert.deepEqual(catalog.refs.find(ref => ref.id === 'relationship:save').evidence, [{fileId:checkout.id,startLine:1,endLine:4}]);
  assert.equal(catalog.rules[0].evaluation.findingCount, 1);
  assert.equal(catalog.rules[0].evaluation.violationCount, 1);
  assert.equal(catalog.rules[0].evaluation.unresolvedCount, 0);
  assert.deepEqual(catalog.rules[0].evaluation.includedFileIds, [checkout.id]);
});

test('repository catalog omits untrusted git paths and still supplies a location-independent anchor', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-no-git-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.git'), 'gitdir: C:/untrusted/location\n');
  const catalog = await buildDesignCatalog({
    repositoryId: 'repository:path', stateRevision: 'state:one',
    snapshot: { root, name: 'portable', revision: 'sha256:one', files: [], packages: [], components: [], edges: [], coverage: {} },
    agentAnalysis: {}, rules: [],
  });
  assert.equal(catalog.repository.remote, undefined);
  assert.equal(catalog.repository.anchor, undefined);
});
