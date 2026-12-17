import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { buildDesignCatalog, sliceDesignCatalog } from '../src/server/design-context.js';
import { expandCatalogBindings } from '../src/design/catalog-bindings.js';
import { captureBaseline, newDesign, reconcileDesign } from '../src/design/document.js';
import { verifyDesign } from '../src/design/verify.js';
import { designProjection } from '../src/web/design-projection.js';

const run = promisify(execFile);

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
    verificationRuns: [{
      id: 'verification:receipt', command: 'node check.mjs', status: 'failed',
      snapshotRevision: 'sha256:one',
      scope: { kind: 'repository', fileIds: [], ruleIds: [] },
      summary: 'Expected the saved order and received only its total.',
      counts: { total: 1, passed: 0, failed: 1, skipped: 0, todo: 0 },
      testCases: [{ id: 'case:receipt', title: 'receipt retrieval', status: 'failed',
        fileId: checkout.id, startLine: 8, endLine: 10 }],
      completedAt: '2026-12-11T20:15:00Z', importedAt: '2026-12-11T20:16:00Z',
    }],
  };

  const catalog = await buildDesignCatalog(state);
  assert.equal(catalog.repository.remote, 'github.com/example/shop');
  assert.match(catalog.repository.anchor, /^sha256:/);
  assert.equal(catalog.repository.anchorKind, 'package-layout');
  assert.match(catalog.repository.localId, /^sha256:/);
  assert.doesNotMatch(JSON.stringify(catalog.repository), /secret|cthru-design-context/);
  assert.ok(catalog.nodes.some(node => node.id === 'directory:src' && node.kind === 'directory'));
  assert.equal(catalog.nodes.find(node => node.id === checkout.id).responsibility, 'Coordinates checkout.');
  assert.equal(catalog.nodes.find(node => node.id === checkout.id).lineCount, 12);
  assert.deepEqual(catalog.refs.filter(ref => ref.sourceId === checkout.id).map(ref => [ref.id, ref.type, ref.bindings]), [
    ['edge:submit', 'runtime-import', [{ name: 'submitOrder', typeOnly: false }]],
    ['edge:receipt', 'runtime-import', [{ name: 'getReceipt', typeOnly: false }]],
    ['edge:model', 'type-import', [{ name: 'Receipt', typeOnly: true }]],
  ]);
  assert.equal(catalog.refs.find(ref => ref.id === 'relationship:save').type, 'call');
  assert.deepEqual(catalog.refs.find(ref => ref.id === 'relationship:save').evidence, [{fileId:checkout.id,startLine:1,endLine:4}]);
  assert.equal(catalog.rules[0].evaluation.findingCount, 1);
  assert.equal(catalog.rules[0].evaluation.violationCount, 1);
  assert.equal(catalog.rules[0].evaluation.unresolvedCount, 0);
  assert.deepEqual(catalog.rules[0].evaluation.includedFileIds, [checkout.id]);
  assert.deepEqual(catalog.executions[0].counts,
    { total: 1, passed: 0, failed: 1, skipped: 0, todo: 0 });
  assert.equal(catalog.executions[0].summary, 'Expected the saved order and received only its total.');
  assert.equal(catalog.executions[0].completedAt, '2026-12-11T20:15:00Z');

  const overview = sliceDesignCatalog(catalog, {
    nodeIds: [checkout.id],
    refIds: ['edge:submit'],
  });
  assert.equal(overview.partial, true);
  assert.deepEqual(overview.totals, { nodes: catalog.nodes.length, refs: catalog.refs.length });
  assert.ok(overview.nodes.some(node => node.id === checkout.id));
  assert.ok(overview.nodes.some(node => node.id === storage.id));
  assert.ok(!overview.nodes.some(node => node.kind === 'symbol'));
  assert.deepEqual(overview.refs.map(ref => ref.id), ['edge:submit']);

  const selectedFunction = sliceDesignCatalog(catalog, {
    nodeIds: ['symbol:checkout'],
    refIds: ['relationship:save'],
    exactNodes: true,
  });
  assert.ok(selectedFunction.nodes.some(node => node.id === 'symbol:checkout'));
  assert.ok(selectedFunction.nodes.length < catalog.nodes.length);
  assert.deepEqual(selectedFunction.refs.map(ref => ref.id), ['relationship:save']);
});

test('design catalog exposes each binding in a shared import as a selectable reference', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-bindings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkout = { id: 'file:checkout.js', path: 'checkout.js', hash: 'sha256:checkout', symbols: [] };
  const storage = { id: 'file:storage.js', path: 'storage.js', hash: 'sha256:storage', symbols: [] };
  const edge = {
    id: 'edge:shared-import', sourceId: checkout.id, targetId: storage.id,
    kind: 'import', specifier: './storage.js', line: 1, moduleLoad: 'runtime',
    typeOnly: false, resolution: 'internal', bindings: [
      { name: 'submitOrder', imported: 'submitOrder', local: 'submitOrder', typeOnly: false },
      { name: 'readReceipt', imported: 'readReceipt', local: 'readReceipt', typeOnly: false },
    ],
  };
  const state = {
    repositoryId: 'repository:fixture', stateRevision: 'state:one',
    snapshot: {
      root, name: 'checkout', revision: 'sha256:one', coverage: { parsedFiles: 2 },
      files: [checkout, storage], packages: [], components: [], edges: [edge],
    },
    rules: [], agentAnalysis: { groups: [], roles: [], relationships: [] },
  };
  const catalog = await buildDesignCatalog(state);
  const aggregate = catalog.refs.find(ref => ref.id === edge.id);
  assert.equal(aggregate.aggregateOnly, true,
    'the statement identity remains available to reopen older saved designs');
  const references = catalog.refs.filter(ref => ref.sourceId === checkout.id && !ref.aggregateOnly);
  assert.equal(references.length, 2);
  assert.deepEqual(references.map(ref => ref.bindings[0].imported).sort(), ['readReceipt', 'submitOrder']);
  assert.ok(references.every(ref => ref.id.startsWith(edge.id + ':binding:')));
  assert.equal(new Set(references.map(ref => ref.id)).size, 2);

  const slice = sliceDesignCatalog(catalog, { nodeIds: [], refIds: [edge.id], exactNodes: true });
  const statements = await buildDesignCatalog(state, { statements: true });
  const compact = sliceDesignCatalog(statements, { refIds: [edge.id], exactNodes: true });
  assert.equal(compact.refs.length, 1);
  assert.deepEqual(expandCatalogBindings(compact), slice);
  assert.deepEqual(expandCatalogBindings(sliceDesignCatalog(statements, {
    refIds: [references[0].id], exactNodes: true,
  })).refs, slice.refs, 'a saved binding brings along its statement and siblings for reconciliation');
  assert.deepEqual(slice.refs.filter(ref => !ref.aggregateOnly).map(ref => ref.id).sort(), references.map(ref => ref.id).sort(),
    'loading a structural map edge expands every individually selectable member');

  const legacy = captureBaseline(newDesign(catalog, 'Legacy shared import'), catalog, [edge.id]);
  legacy.changes.push({ id: 'change:keep-shared-import', kind: 'preserve', refIds: [edge.id] });
  assert.equal(reconcileDesign(legacy, catalog).refs[edge.id].status, 'matched',
    'a preexisting statement-level design remains usable after member selection is introduced');
  assert.equal(verifyDesign(legacy, catalog).results.find(item => item.id === 'change:keep-shared-import').status,
    'implemented');
  const legacyRemoval = structuredClone(legacy);
  legacyRemoval.changes = [{ id: 'change:remove-shared-import', kind: 'remove', refIds: [edge.id] }];
  assert.equal(designProjection(legacyRemoval, catalog, 'proposed').edges.length, 0,
    'a legacy whole-statement removal hides every derived binding without duplicate routes');
});

test('design catalog keeps child process and worker entry points distinct from runtime imports', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-node-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = { id: 'file:start.mjs', path: 'start.mjs', hash: 'sha256:start', symbols: [] };
  const task = { id: 'file:task.mjs', path: 'task.mjs', hash: 'sha256:task', symbols: [] };
  const edge = kind => ({
    id: `edge:${kind}`, sourceId: start.id, targetId: task.id, kind,
    specifier: './task.mjs', line: kind === 'process' ? 3 : 4,
    moduleLoad: 'runtime', moduleLoadReason: 'node-entry-url', typeOnly: false,
    resolution: 'internal', bindings: [],
  });
  const catalog = await buildDesignCatalog({
    repositoryId: 'repository:fixture', stateRevision: 'state:one',
    snapshot: {
      root, name: 'node-entry', revision: 'sha256:one', coverage: { parsedFiles: 2 },
      files: [start, task], packages: [], components: [], edges: [edge('process'), edge('worker')],
    },
    rules: [], agentAnalysis: { groups: [], roles: [], relationships: [] },
  });

  assert.deepEqual(catalog.refs.map(ref => [ref.id, ref.type, ref.kind]), [
    ['edge:process', 'process', 'process'],
    ['edge:worker', 'worker', 'worker'],
  ]);
  const design = captureBaseline(newDesign(catalog, 'Node entry points'), catalog,
    ['edge:process', 'edge:worker']);
  assert.deepEqual(Object.values(design.baseline.refs).map(ref => ref.type), ['process', 'worker']);

  const proposed = captureBaseline(newDesign(catalog, 'Entry point conformance'), catalog,
    [start.id, task.id]);
  proposed.modules = [];
  proposed.changes = [{
    id: 'change:entry', kind: 'add', refIds: [], sourceId: start.id, targetId: task.id,
    type: 'runtime-import',
  }];
  assert.equal(verifyDesign(proposed, catalog).results[0].status, 'outstanding',
    'an entry point is not proof that a static runtime import exists');
  proposed.changes[0].type = 'process';
  assert.equal(verifyDesign(proposed, catalog).results[0].status, 'implemented');
  proposed.changes[0].type = 'worker';
  assert.equal(verifyDesign(proposed, catalog).results[0].status, 'implemented');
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

test('repository catalog reads the portable remote from a real Git worktree', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-worktree-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const primary = path.join(temporary, 'primary');
  const checkout = path.join(temporary, 'checkout');
  await mkdir(primary);
  await run('git', ['init', '--initial-branch=main'], { cwd: primary });
  await run('git', ['config', 'user.email', 'cthru@example.test'], { cwd: primary });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: primary });
  await run('git', ['remote', 'add', 'origin', 'https://user:secret@github.com/example/portable.git'], { cwd: primary });
  await writeFile(path.join(primary, 'package.json'), '{"name":"portable","private":true}\n');
  await run('git', ['add', 'package.json'], { cwd: primary });
  await run('git', ['commit', '-m', 'fixture'], { cwd: primary });
  await run('git', ['worktree', 'add', '-b', 'review', checkout], { cwd: primary });

  const catalog = await buildDesignCatalog({
    repositoryId: 'repository:worktree', stateRevision: 'state:one',
    snapshot: {
      root: checkout, name: 'portable', revision: 'sha256:one', files: [], components: [], edges: [], coverage: {},
      packages: [{id:'package:.', name:'portable', path:'.', manifestPath:'package.json', fileIds:[]}],
    },
    agentAnalysis: {}, rules: [],
  });
  assert.equal(catalog.repository.remote, 'github.com/example/portable');
  assert.equal(catalog.repository.anchorKind, 'package-layout');
  assert.match(catalog.repository.localId, /^sha256:/);
  assert.doesNotMatch(JSON.stringify(catalog.repository), /secret|cthru-design-worktree/);
});

test('a nested analyzed subject does not inherit the enclosing repository remote or local identity', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-nested-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await run('git', ['init', '--initial-branch=main'], { cwd: root });
  await run('git', ['remote', 'add', 'origin', 'https://github.com/example/outer.git'], { cwd: root });
  const subject = path.join(root, 'examples', 'subject');
  await mkdir(subject, { recursive: true });
  await writeFile(path.join(subject, 'package.json'), '{"name":"subject","private":true}\n');
  const state = subjectRoot => ({
    repositoryId: 'repository:fixture', stateRevision: 'state:one', agentAnalysis: {}, rules: [],
    snapshot: {
      root: subjectRoot, name:'subject', revision:'sha256:one', files:[], components:[], edges:[], coverage:{},
      packages:[{id:'package:.',name:'subject',path:'.',manifestPath:'package.json',fileIds:[]}],
    },
  });
  const outer = await buildDesignCatalog(state(root));
  const nested = await buildDesignCatalog(state(subject));
  assert.equal(outer.repository.remote, 'github.com/example/outer');
  assert.equal(nested.repository.remote, undefined);
  assert.notEqual(nested.repository.localId, outer.repository.localId);
});

test('governance fingerprints change when the concrete resolved rule scope changes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-rule-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstFile = { id: 'file:src%2Fa.ts', path: 'src/a.ts', hash: 'sha256:a', symbols: [] };
  const secondFile = { id: 'file:src%2Fb.ts', path: 'src/b.ts', hash: 'sha256:b', symbols: [] };
  const rule = {
    id: 'rule:source', title: 'Source ownership', requirement: 'Source files stay in their owning module.',
    categories: ['Codebase'], include: ['src/**'], exclude: [], rationale: 'Keep ownership explicit.',
  };
  const state = (files, included, revision) => ({
    repositoryId: 'repository:fixture', stateRevision: `state:${revision}`,
    snapshot: {
      root, name: 'scope', revision: `sha256:${revision}`, coverage: { parsedFiles: files.length },
      files, packages: [], components: [], edges: [],
    },
    agentAnalysis: { groups: [], roles: [], relationships: [] },
    rules: [{
      source: 'project', stale: false, rule,
      evaluation: { status: 'no-violation-found', evaluatedRevision: `sha256:${revision}`, included, excluded: [], findings: [] },
    }],
  });

  const first = await buildDesignCatalog(state([firstFile], [firstFile.id], 'one'));
  const changedContent = await buildDesignCatalog(state([{ ...firstFile, hash: 'sha256:new-a' }], [firstFile.id], 'two'));
  const changedScope = await buildDesignCatalog(state([firstFile, secondFile], [firstFile.id, secondFile.id], 'three'));

  assert.equal(first.rules[0].fingerprint, changedContent.rules[0].fingerprint,
    'ordinary file content changes do not invalidate the rule definition and membership');
  assert.notEqual(first.rules[0].fingerprint, changedScope.rules[0].fingerprint,
    'newly governed files invalidate verification linked to the earlier resolved scope');
  assert.equal(changedScope.reproducibility.ruleFingerprints[rule.id], changedScope.rules[0].fingerprint,
    'portable design metadata and the visible rule catalog use the same governance fingerprint');

  const repositoryDesign = captureBaseline(newDesign(first, 'Repository membership'), first, ['repository']);
  assert.equal(reconcileDesign(repositoryDesign, changedContent).nodes.repository.status, 'matched',
    'source content alone does not look like repository membership drift');
  assert.equal(reconcileDesign(repositoryDesign, changedScope).nodes.repository.status, 'requires-review',
    'repository-level requirements notice newly inventoried members');
});
