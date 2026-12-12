import assert from 'node:assert/strict';
import { applyDesignGovernance, designGovernance } from '../src/web/design-governance.js';
import test from 'node:test';

import { approveReferenceBinding, newDesign, captureBaseline, validateDesign } from '../src/design/document.js';
import {
  bundleDesignEdges,
  designConnectionMatches,
  designContractDetails,
  designEditorModel,
  designEndpointOptions,
  designProjection,
  preflightDesignReferenceSelection,
  designReconciliationHtml,
  designReferenceInspector,
  designReportHtml,
  findInternalReferenceEdge,
  redirectChangesRoute,
} from '../src/web/design-editor.js';
import { defaultDesignPositions, renderDesignEdge, renderDesignNode } from '../src/web/design-canvas.js';
import { discardDraftModule, saveModulePlan } from '../src/web/design-module-actions.js';
import {
  compareDesignAlternatives,
  createProjectionGuard,
  insertModuleOnRoute,
} from '../src/web/design-workflow-actions.js';

const checkout = { id: 'module:checkout', name: 'Checkout', kind: 'component', fileIds: ['file:checkout'] };

test('inserting a module records two explicit legs while leaving unselected operations untouched', () => {
  const design = newDesign(catalog);
  insertModuleOnRoute(design, {
    module: { id: 'proposed:order-service', name: 'Order Service', responsibility: 'Submit orders.', notes: '' },
    position: { x: 10, y: 20 }, refIds: ['edge:submit'], sourceId: checkout.id, targetId: storage.id,
    operation: 'submitOrder',
  });
  assert.deepEqual(design.changes.map(change => [change.kind, change.refIds, change.sourceId, change.targetId]), [
    ['redirect', ['edge:submit'], undefined, 'proposed:order-service'],
    ['add', [], 'proposed:order-service', storage.id],
  ]);
  assert.equal(design.changes[1].type, 'unknown', 'the new leg does not invent an API or call mechanism');
  assert.equal(design.changes.some(change => change.refIds.includes('edge:receipt')), false);
  assert.doesNotThrow(() => validateDesign(JSON.parse(JSON.stringify(design))));
});

test('alternative comparison ignores layout and reports architectural records by name', () => {
  const left = newDesign(catalog, 'Direct storage');
  const right = structuredClone(left);
  right.name = 'Order service';
  right.layout.zoom = .7;
  assert.equal(compareDesignAlternatives(left, right).identical, true);
  right.modules.push({ id: 'proposed:order-service', name: 'Order Service', responsibility: '', notes: '' });
  right.changes.push({ id: 'change:orders', kind: 'add', refIds: [], sourceId: checkout.id,
    targetId: 'proposed:order-service', type: 'unknown' });
  const compared = compareDesignAlternatives(left, right);
  assert.deepEqual(compared.sections.map(section => [section.label, section.added.length]),
    [['modules', 1], ['architecture changes', 1]]);
});

test('alternative comparison rejects designs for a different repository', () => {
  const left = newDesign(catalog, 'Direct storage');
  const right = structuredClone(left);
  right.baseline.repository.remote = 'https://example.test/another/repository.git';
  left.baseline.repository.remote = 'https://example.test/checkout/repository.git';
  assert.throws(() => compareDesignAlternatives(left, right), /different repositories/);
});

test('alternative comparison includes manual bindings and governance intent', () => {
  const left = newDesign(catalog, 'Direct storage');
  const right = structuredClone(left);
  right.bindings['edge:submit'] = 'edge:renamed-submit';
  right.governance.ruleIds.push('architecture:checkout-boundary');
  right.governance.exceptions.push({
    ruleId: 'architecture:checkout-boundary', reason: 'Keep receipt retrieval direct during migration.',
  });
  assert.deepEqual(compareDesignAlternatives(left, right).sections.map(section => section.label), [
    'manual matches', 'governance rules', 'governance exceptions',
  ]);
});

test('a matched proposed boundary names its implementing path without merging uncertain modules', () => {
  const matchedCatalog = { ...catalog, nodes: [checkout, { ...storage, path: 'storage/storage.js' }] };
  const design = newDesign(matchedCatalog);
  design.modules.push({ id: 'proposed:storage', name: 'Storage service', path: 'storage/storage.js',
    responsibility: '', notes: '' });
  const projected = designProjection(design, matchedCatalog, 'proposed');
  const proposed = projected.nodes.find(node => node.id === 'proposed:storage');
  assert.equal(proposed.implementedId, storage.id);
  assert.equal(proposed.implementedPath, 'storage/storage.js');
  assert.match(renderDesignNode(proposed, { x: 0, y: 0 }, false), /Implemented in storage\/storage.js/);
  design.modules.push({ id: 'proposed:unknown', name: 'Unknown service', responsibility: '', notes: '' });
  assert.equal(designProjection(design, matchedCatalog, 'proposed').nodes
    .find(node => node.id === 'proposed:unknown').implementedPath, undefined);
});

test('operation labels select the exact route and selected routes visually isolate their wire', () => {
  const lanes = new Map();
  const html = renderDesignEdge({ id: 'route:receipt', sourceId: checkout.id, targetId: storage.id,
    operation: 'readReceipt', state: 'unchanged' }, {
    [checkout.id]: { x: 0, y: 0 }, [storage.id]: { x: 250, y: 0 },
  }, true, lanes);
  assert.match(html, /<text[^>]*data-design-select-edge="route:receipt"/);
  assert.match(html, /class="design-edge[^"]*selected/);
});

test('projection guard retains the last readable map and reports an update failure', () => {
  const guard = createProjectionGuard({ nodes: [] });
  const current = { nodes: [{ id: 'checkout' }] };
  assert.equal(guard.run(() => current).value, current);
  const failed = guard.run(() => { throw new Error('layout failed'); });
  assert.equal(failed.value, current);
  assert.match(failed.error.message, /layout failed/);
  assert.equal(guard.run(() => { throw new Error('retry failed'); }).value, current,
    'a failed Retry must not erase the last readable map');
});
test('deleting a draft module retains child modules and leaves its proposed connection open for repair', () => {
  const design = newDesign(catalog);
  design.modules.push({id:'proposed:parent',name:'Parent'}, {id:'proposed:old',name:'Old',parentId:'proposed:parent'},
    {id:'proposed:child',name:'Child',parentId:'proposed:old'});
  design.changes.push({id:'change:contracts',kind:'add',refIds:[],sourceId:'proposed:child',
    targetId:'proposed:old',description:'Receipt support'});
  design.acceptanceChecks.push({id:'acceptance:old',requirementId:'proposed:old',title:'Review the discarded draft',level:'required'});
  discardDraftModule(design,'proposed:old');
  const restored = validateDesign(JSON.parse(JSON.stringify(design)));
  assert.equal(restored.modules.find(m=>m.id==='proposed:child').parentId,'proposed:parent');
  assert.equal(restored.changes[0].targetId,null);
  assert.equal(restored.changes[0].description,'Receipt support');
  assert.equal(restored.acceptanceChecks.length,0);
});

test('a draft module with a responsibility change must be repaired before deletion', () => {
  const design = newDesign(catalog);
  design.modules.push({ id: 'proposed:service', name: 'Service' });
  design.changes.push({
    id: 'change:service-responsibility', kind: 'responsibility', refIds: [],
    sourceId: 'proposed:service', description: 'Own order submission.',
  });
  assert.throws(() => discardDraftModule(design, 'proposed:service'), /responsibility change/i);
  assert.equal(design.modules[0].id, 'proposed:service');
  assert.equal(design.changes[0].sourceId, 'proposed:service');
});

test('retargeting a combination retires only its unused generated destination', () => {
  const design = newDesign(catalog);
  const old = { id: 'proposed:old-platform', name: 'Old Platform' };
  design.modules.push(old);
  design.layout.positions[old.id] = { x: 10, y: 20 };
  design.changes.push({
    id: 'change:combine', kind: 'combine-modules', refIds: [],
    moduleIds: [checkout.id, storage.id], targetId: old.id, generatedTargetId: old.id,
  });
  const fresh = { id: 'proposed:new-platform', name: 'New Platform' };
  saveModulePlan(design, catalog, {
    ...design.changes[0], targetId: fresh.id,
  }, fresh, { x: 40, y: 60 });
  assert.deepEqual(design.modules.map(module => module.id), [fresh.id]);
  assert.equal(design.layout.positions[old.id], undefined);
  assert.equal(design.changes[0].generatedTargetId, fresh.id);
  assert.doesNotThrow(() => validateDesign(JSON.parse(JSON.stringify(design))));

  const reused = newDesign(catalog);
  reused.modules.push(old);
  reused.changes.push({
    id: 'change:combine', kind: 'combine-modules', refIds: [],
    moduleIds: [checkout.id, storage.id], targetId: old.id, generatedTargetId: old.id,
  }, {
    id: 'change:public-contract', kind: 'add', refIds: [],
    sourceId: old.id, targetId: storage.id, type: 'api',
  });
  saveModulePlan(reused, catalog, {
    ...reused.changes[0], targetId: fresh.id,
  }, fresh, { x: 40, y: 60 });
  assert.ok(reused.modules.some(module => module.id === old.id),
    'a former destination referenced by another change stays explicit');

  const evidenced = newDesign(catalog);
  evidenced.modules.push(old);
  evidenced.changes.push({
    id: 'change:combine', kind: 'combine-modules', refIds: [],
    moduleIds: [checkout.id, storage.id], targetId: old.id, generatedTargetId: old.id,
  });
  evidenced.acceptanceChecks.push({
    id: 'acceptance:old-platform', requirementId: old.id,
    title: 'Old platform behavior', level: 'required',
  });
  saveModulePlan(evidenced, catalog, {
    ...evidenced.changes[0], targetId: fresh.id,
  }, fresh, { x: 40, y: 60 });
  assert.ok(evidenced.modules.some(module => module.id === old.id),
    'a generated destination with linked evidence is not silently deleted');

  const legacy = newDesign(catalog);
  legacy.modules.push(old);
  legacy.changes.push({
    id: 'change:legacy-combine', kind: 'combine-modules', refIds: [],
    moduleIds: [checkout.id, storage.id], targetId: old.id,
  });
  saveModulePlan(legacy, catalog, {
    ...legacy.changes[0], targetId: fresh.id,
  }, fresh, { x: 40, y: 60 });
  assert.ok(legacy.modules.some(module => module.id === old.id),
    'an independently authored or legacy destination has no inferred ownership and stays');

  const kept = newDesign(catalog);
  kept.modules.push(old);
  kept.changes.push({
    id: 'change:generated-combine', kind: 'combine-modules', refIds: [],
    moduleIds: [checkout.id, storage.id], targetId: old.id, generatedTargetId: old.id,
  });
  saveModulePlan(kept, catalog, {
    ...kept.changes[0], targetId: fresh.id,
  }, fresh, { x: 40, y: 60 }, { keepFormerTarget: true });
  assert.ok(kept.modules.some(module => module.id === old.id),
    'the explicit keep choice preserves a generated former destination');
});

test('new combinations reject overlapping parent and child boundaries before mutation', () => {
  const app = { id: 'component:app', kind: 'component', name: 'Application',
    path: 'src', fileIds: ['file:checkout'] };
  const directory = { id: 'directory:checkout', kind: 'directory', name: 'Checkout directory',
    path: 'src/checkout', fileIds: ['file:checkout'] };
  const subject = { ...catalog, nodes: [...catalog.nodes, app, directory] };
  const design = newDesign(subject);
  const target = { id: 'proposed:combined', name: 'Combined' };
  assert.throws(() => saveModulePlan(design, subject, {
    id: 'change:overlap', kind: 'combine-modules', refIds: [],
    moduleIds: [app.id, directory.id], targetId: target.id,
  }, target, { x: 20, y: 20 }), /distinct peer modules/i);
  assert.equal(design.modules.length, 0);
  assert.equal(design.changes.length, 0);
});

test('an older overlapping combination keeps its cross-boundary dependencies visible', () => {
  const app = { id: 'component:app', kind: 'component', name: 'Application',
    path: 'src', fileIds: ['file:checkout'] };
  const directory = { id: 'directory:checkout', kind: 'directory', name: 'Checkout directory',
    path: 'src/checkout', fileIds: ['file:checkout'] };
  const source = { id: 'file:checkout', kind: 'file', name: 'checkout.ts',
    path: 'src/checkout/checkout.ts', fileId: 'file:checkout' };
  const target = { id: 'file:external', kind: 'file', name: 'external.ts',
    path: 'lib/external.ts', fileId: 'file:external' };
  const ref = { id: 'edge:cross-boundary', sourceId: source.id, targetId: target.id,
    type: 'runtime-import', kind: 'import' };
  const subject = { ...catalog, nodes: [...catalog.nodes, app, directory, source, target], refs: [ref] };
  const design = newDesign(subject);
  const combined = { id: 'proposed:combined', name: 'Combined' };
  design.modules.push(combined);
  captureBaseline(design, subject, [app.id, directory.id]);
  design.changes.push({
    id: 'change:legacy-overlap', kind: 'combine-modules', refIds: [],
    moduleIds: [app.id, directory.id], targetId: combined.id,
  });
  const projected = designProjection(design, subject, 'proposed');
  const edge = projected.edges.find(item => item.refIds.includes(ref.id));
  assert.ok(edge);
  assert.equal(edge.sourceId, combined.id);
  assert.equal(edge.targetId, target.id);
});
test('Design groups external entry points on the map and retains the exact import targets', () => {
  const root = { id: 'external:@scope/pkg', name: '@scope/pkg', kind: 'external' };
  const entries = ['browser', 'server'].map(name => ({
    id: root.id + '/' + name, name: root.name + '/' + name, kind: 'external',
  }));
  const refs = entries.map(node => ({ id: 'edge:' + node.name, sourceId: checkout.id, targetId: node.id,
    type: 'runtime-import', kind: 'import', specifier: node.name, basis: 'extracted' }));
  const subject = { ...catalog, nodes: [checkout, root, ...entries], refs };
  const map = designEditorModel(subject, newDesign(subject), 'current', {nodes:[checkout, root]});
  const connection = map.edges.find(edge => edge.sourceId === checkout.id && edge.targetId === root.id);
  assert.deepEqual(connection.refIds, refs.map(ref => ref.id));
  assert.deepEqual(connection.references.map(ref => ref.targetId), entries.map(node => node.id));
});
const storage = { id: 'module:storage', name: 'Storage', kind: 'component', fileIds: ['file:storage'] };
const submit = {
  id: 'edge:submit-order', sourceId: checkout.id, targetId: storage.id,
  type: 'api', operation: 'POST /orders', path: 'src/checkout.ts', line: 12,
};
const receipt = {
  id: 'edge:get-receipt', sourceId: checkout.id, targetId: storage.id,
  type: 'api', operation: 'GET /receipts/:id', path: 'src/checkout.ts', line: 24,
};
const catalog = {
  repository: { name: 'checkout-fixture', anchor: 'checkout-fixture' },
  snapshotRevision: 'sha256:before',
  stateRevision: 'state:before',
  nodes: [checkout, storage],
  refs: [submit, receipt],
  rules: [],
};

test('reference selection preflight reserves room for the change form before opening it', () => {
  const roomy = newDesign(catalog, 'Roomy design');
  assert.doesNotThrow(() => preflightDesignReferenceSelection(roomy, catalog, [submit.id], { parallel: true }));

  const crowded = newDesign(catalog, 'Crowded design');
  crowded.modules = Array.from({ length: 80 }, (_, index) => ({
    id: `proposed:reserved-space-${index}`,
    name: `Reserved space ${index}`,
    responsibility: 'x'.repeat(20_000),
    notes: '',
  }));
  assert.doesNotThrow(() => validateDesign(crowded), 'the current portable design still fits');
  assert.doesNotThrow(
    () => preflightDesignReferenceSelection(crowded, catalog, [submit.id],
      { parallel: true, change: { kind: 'redirect' } }),
    'a valid pending record is not rejected by an arbitrary reserve',
  );
  for (const kind of ['redirect', 'remove', 'preserve', 'insert-module'])
    assert.doesNotThrow(() => preflightDesignReferenceSelection(roomy, catalog, [submit.id],
      { parallel: kind !== 'preserve', change: { kind } }), `${kind} can open with a partial record`);
  const almostFull = structuredClone(crowded);
  for (const module of almostFull.modules) module.notes = 'x'.repeat(6_105);
  assert.doesNotThrow(() => validateDesign(almostFull), 'the design itself remains valid near the exact limit');
  assert.throws(() => preflightDesignReferenceSelection(almostFull, catalog, [submit.id],
    { parallel: true, change: { kind: 'redirect' } }), /larger than 2 MiB/i,
  'the exact baseline and pending record are rejected before the form');
  assert.equal(crowded.baseline.refs[submit.id], undefined,
    'preflight never mutates the open design');
});

test('endpoint choices distinguish duplicate names with the shortest useful path', () => {
  const nodes = [
    { id: 'file:root-scanner', kind: 'file', name: 'scanner.js', path: 'src/scanner.js' },
    { id: 'file:analysis-scanner', kind: 'file', name: 'scanner.js', path: 'src/analysis/scanner.js' },
    { id: checkout.id, kind: 'component', name: 'Checkout', path: 'apps/checkout' },
    { id: 'symbol:run', kind: 'symbol', symbolKind: 'function', name: 'run', filePath: 'src/scanner.js' },
  ];
  const html = designEndpointOptions(nodes);
  assert.match(html, /scanner\.js · File · src\/scanner\.js/);
  assert.match(html, /scanner\.js · File · analysis\/scanner\.js/);
  assert.match(html, /Checkout · Component/);
  assert.match(html, /run · Function/);
});

test('New modules cannot occupy the space saved for an existing service', () => {
  const moved = { x: 24, y: 58 };
  const layout = defaultDesignPositions([{id:'worker'}, {id:'orders'}], { orders: moved });
  assert.deepEqual(layout.orders, moved);
  assert.ok(layout.worker.x >= moved.x + 178 || layout.worker.y >= moved.y + 74);
});

test('opposing design relationships use separate visual lanes', () => {
  const positions = { [checkout.id]: { x: 35, y: 58 }, [storage.id]: { x: 293, y: 58 } };
  const lanes = new Map();
  const forward = renderDesignEdge({ id: 'forward', sourceId: checkout.id, targetId: storage.id,
    operation: 'submitOrder', state: 'unchanged' }, positions, false, lanes);
  const reverse = renderDesignEdge({ id: 'reverse', sourceId: storage.id, targetId: checkout.id,
    operation: 'readReceipt', state: 'unchanged' }, positions, false, lanes);
  const labelY = Number(forward.match(/<text x="[^"]+" y="([^"]+)/)[1]);
  assert.ok(labelY > positions[checkout.id].y + 74, 'narrow route labels clear both adjacent nodes');
  assert.notEqual(forward.match(/<text x="([^"]+)" y="([^"]+)/)?.[0],
    reverse.match(/<text x="([^"]+)" y="([^"]+)/)?.[0]);
});

test('overlapping routes across different node pairs receive separate rails and readable selected labels', () => {
  const nodes = {
    checkout: { x: 35, y: 58 }, check: { x: 293, y: 58 }, storage: { x: 551, y: 58 },
  };
  const lanes = new Map();
  const routes = [
    { id: 'check-checkout', sourceId: 'check', targetId: 'checkout', operation: 'checks checkout', state: 'unchanged' },
    { id: 'check-storage', sourceId: 'check', targetId: 'storage', operation: 'checks storage', state: 'unchanged' },
    { id: 'checkout-storage', sourceId: 'checkout', targetId: 'storage',
      operation: '2 imports · submitOrder, readReceipt with preserved direct retrieval', state: 'unchanged' },
  ].map((edge, index) => renderDesignEdge(edge, nodes, index === 2, lanes));
  const paths = routes.map(html => html.match(/<path d="([^"]+)/)?.[1]);
  assert.equal(new Set(paths).size, 3);
  assert.match(routes[2], /<tspan/);
  assert.match(routes[2], /submitOrder/);
  assert.match(routes[2], /readReceipt/);
});

test('contract and verification citations expose readable source links', () => {
  const source = {
    id: 'file:checkout', kind: 'file', name: 'checkout.ts', path: 'src/checkout.ts', fileId: 'file:checkout',
  };
  const target = {
    id: 'file:storage', kind: 'file', name: 'storage.ts', path: 'src/storage.ts', fileId: 'file:storage',
  };
  const citedCatalog = {
    ...catalog,
    nodes: [source, target],
    refs: [{ ...submit, sourceId: source.id, targetId: target.id, description: 'Submits the order.',
      evidence: [{ fileId: source.id, startLine: 12, endLine: 14 },
        { fileId: target.id, startLine: 30, endLine: 35 }] }],
  };
  const design = newDesign(citedCatalog, 'Evidence links');
  const contract = designContractDetails(citedCatalog.refs[0], citedCatalog);
  assert.match(contract, /data-design-source="file:checkout"/);
  assert.match(contract, /src\/checkout\.ts:12–14/);
  const portablePaths = designContractDetails({ evidence: [
    { fileId: 'file:src%2Fspace%20%E2%9C%93.ts', startLine: 2, endLine: 2 },
    { fileId: 'file:src%2Fbad%E0%A4%A.ts', startLine: 3, endLine: 3 },
  ] }, citedCatalog);
  assert.match(portablePaths, /src\/space ✓\.ts:2/);
  assert.match(portablePaths, /src\/bad%E0%A4%A\.ts:3/);

  const report = designReportHtml({
    summary: { total: 1, implemented: 1, percent: 100 },
    evidenceVerdict: { status: 'verified' },
    results: [{ id: 'change:submit', kind: 'change', status: 'implemented', method: 'deterministic',
      reason: 'The requested dependency exists.', evidence: { referenceIds: [submit.id] } }],
    agentResults: [{ id: 'assessment:submit', kind: 'assessment', summary: 'Contract checked',
      text: 'The response remains compatible.', evidence: [{ fileId: source.id, startLine: 20, endLine: 22 }] }],
    warnings: [], executions: [{ id: 'verification:checkout', command: 'node check.mjs', status: 'passed',
      scope: { kind: 'files', label: 'Checkout receipt checks' }, completedAt: '2026-12-11T20:00:00Z',
      testCases: [{ id: 'case:receipt', title: 'receipt retrieval', status: 'passed' }] },
    { id: 'verification:checkout-old', command: 'node check-old.mjs', status: 'passed', stale: true,
      scope: { kind: 'repository', label: 'Earlier repository run' }, completedAt: '2026-12-10T20:00:00Z',
      testCases: [] }],
    acceptanceChecks: [{ id: 'acceptance:receipt', requirementId: 'change:submit',
      title: 'Receipt behavior remains unchanged', level: 'required', status: 'implemented',
      executionId: 'verification:checkout', testCaseId: 'case:receipt',
      reason: 'Named test case passed.' }], reconciliation: { compatible: true },
  }, design, citedCatalog);
  assert.match(report, /POST \/orders · API request · line 12 · checkout\.ts → storage\.ts/);
  assert.match(report, /Dependency verification/);
  assert.match(report, /data-design-reference-result="change:submit"/);
  assert.match(report, /The requested dependency exists/);
  assert.match(report, /src\/checkout\.ts:20–22/);
  assert.match(report, /data-design-source="file:storage" data-line="30" data-end="35"/);
  assert.match(report, /src\/checkout\.ts:12–14/);
  assert.equal((report.match(/data-design-source="file:checkout"/g) ?? []).length, 2);
  assert.match(report, /Evidence verdict · Verified/);
  assert.match(report, /Receipt behavior remains unchanged/);
  assert.match(report, /Evidence should prove/);
  assert.match(report, /value="behavior">A named behavior/);
  assert.match(report, /value="command">This command succeeds/);
  assert.match(report, /receipt retrieval · Passed/);
  assert.match(report, /<optgroup label="Current evidence">/);
  assert.match(report, /Checkout receipt checks/);
  assert.match(report, /<optgroup label="History · older evidence">/);
  assert.match(report, /Earlier repository run/);

  design.baseline.refs[submit.id] = citedCatalog.refs[0];
  const missingCurrent = designReportHtml({
    summary: { total: 1, implemented: 1, percent: 100 },
    results: [{ id: 'change:submit', kind: 'change', status: 'implemented',
      reason: 'The dependency matched.', evidence: { referenceIds: [submit.id] } }],
    agentResults: [], warnings: [], executions: [], reconciliation: { compatible: true },
  }, design, { ...citedCatalog, refs: [] });
  assert.doesNotMatch(missingCurrent, /data-design-source="file:checkout"/,
    'a saved baseline line is not presented as current verification evidence');
  assert.match(missingCurrent, /Current dependency evidence is not loaded/);
});

test('connection search reaches operations and bindings inside a multi-reference bundle', () => {
  const archive = {
    id: 'edge:archive-order', sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders/:id/archive', bindings: [{ imported: 'archiveOrder' }],
  };
  const expanded = { ...catalog, refs: [...catalog.refs, archive] };
  const design = newDesign(expanded, 'Search bundle');
  const bundle = {
    id: 'bundle:checkout-storage', sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: '3 API operations', refIds: expanded.refs.map(ref => ref.id),
  };
  assert.equal(designConnectionMatches(bundle, expanded, design, 'archiveOrder'), true);
  assert.equal(designConnectionMatches(bundle, expanded, design, 'GET /receipts'), true);
  assert.equal(designConnectionMatches(bundle, expanded, design, 'unrelated operation'), false);
});

test('connection search finds both sides and type status of a structured alias', () => {
  const aliased = {
    id: 'edge:alias', sourceId: checkout.id, targetId: storage.id, type: 'type-import',
    bindings: [{ imported: 'OriginalOrder', local: 'FriendlyOrder', typeOnly: true, explicitTypeOnly: true }],
  };
  const expanded = { ...catalog, refs: [aliased] };
  const design = newDesign(expanded, 'Structured aliases');
  const bundle = { ...aliased, refIds: [aliased.id], operation: 'OriginalOrder as FriendlyOrder' };
  assert.equal(designConnectionMatches(bundle, expanded, design, 'OriginalOrder'), true);
  assert.equal(designConnectionMatches(bundle, expanded, design, 'FriendlyOrder'), true);
  assert.equal(designConnectionMatches(bundle, expanded, design, 'explicit type'), true);
});

test('approval and reconciliation distinguish same-route imports by local alias', () => {
  const base = {
    sourceId: checkout.id, targetId: storage.id, type: 'runtime-import', kind: 'import',
    specifier: '../storage/storage.js', line: 4,
  };
  const primary = { ...base, id: 'edge:receipt-primary',
    bindings: [{ imported: 'readReceipt', local: 'readPrimary' }] };
  const fallback = { ...base, id: 'edge:receipt-fallback',
    bindings: [{ imported: 'readReceipt', local: 'readFallback' }] };
  const aliases = { ...catalog, refs: [primary, fallback] };
  const choices = designReconciliationHtml({
    reconciliation: {
      nodes: {},
      refs: { [primary.id]: { status: 'ambiguous', detail: 'Choose the current import.' } },
    },
    results: [],
  }, aliases, { edges: [{ refIds: [primary.id, fallback.id] }] });
  assert.match(choices, /readReceipt as readPrimary · Runtime import/);
  assert.match(choices, /readReceipt as readFallback · Runtime import/);

  const design = newDesign(aliases, 'Approved alias');
  captureBaseline(design, aliases, [primary.id]);
  const change = { id: 'change:approved-alias', kind: 'remove', refIds: [primary.id] };
  design.changes.push(change);
  approveReferenceBinding(design, primary.id, fallback);
  const inspector = designReferenceInspector({
    state: 'removed', sourceId: checkout.id, targetId: storage.id,
    operation: 'readReceipt', type: 'runtime-import', refIds: [primary.id], changes: [],
  }, aliases, design);
  assert.match(inspector, /readReceipt as readFallback · Runtime import/);
  assert.match(inspector, /name="design-ref" value="edge:receipt-primary"/,
    'editing an approved proposal retains its original design reference key');
  assert.doesNotMatch(inspector, /name="design-ref" value="edge:receipt-fallback"/);
  const report = designReportHtml({
    summary: { total: 1, implemented: 0, percent: 0 },
    results: [{ id: change.id, kind: 'change', status: 'outstanding', reason: 'Still present.' }],
    agentResults: [], warnings: [], executions: [], reconciliation: { compatible: true },
  }, design, aliases);
  assert.match(report, /readReceipt as readFallback · Runtime import/,
    'an approved current reference is displayed instead of the historical baseline alias');
  assert.equal(design.baseline.refs[primary.id].bindings[0].local, 'readPrimary',
    'approval keeps the original baseline for history');
});

test('a proposed import alias change is not hidden by the same imported export', () => {
  const service = { id: 'module:service', name: 'Receipt Service', kind: 'component', fileIds: ['file:service'] };
  const primary = {
    id: 'edge:receipt-primary', sourceId: checkout.id, targetId: storage.id,
    type: 'runtime-import', kind: 'import', specifier: '../storage/storage.js',
    bindings: [{ imported: 'readReceipt', local: 'readPrimary' }],
  };
  const before = { ...catalog, refs: [primary] };
  const design = newDesign(before, 'Keep primary receipt alias');
  design.modules.push({ id: 'proposed:receipt-service', name: 'Receipt Service', path: 'services/receipt' });
  design.bindings['proposed:receipt-service'] = service.id;
  design.changes.push({
    id: 'change:redirect-primary', kind: 'redirect', refIds: [primary.id], targetId: 'proposed:receipt-service',
  });
  captureBaseline(design, before, [primary.id]);
  const current = {
    ...catalog,
    nodes: [...catalog.nodes, service],
    refs: [{ ...primary, id: 'edge:receipt-fallback', targetId: service.id,
      bindings: [{ imported: 'readReceipt', local: 'readFallback' }] }],
  };
  const proposed = designProjection(design, current, 'proposed');
  assert.ok(proposed.edges.some(edge => edge.state === 'redirected' && edge.id.includes('change:redirect-primary')),
    'the differently aliased observed import does not satisfy the requested primary alias');
});

function orderServiceDesign() {
  const design = newDesign(catalog, 'Order service');
  design.modules.push({
    id: 'proposed:order-service', name: 'Order Service', path: 'src/order-service',
    responsibility: 'Accept and persist order submissions.',
  });
  design.layout.positions['proposed:order-service'] = { x: 340, y: 40 };
  design.changes.push({
    id: 'change:redirect-submit', kind: 'redirect', refIds: [submit.id],
    targetId: 'proposed:order-service', type: 'api', operation: 'POST /orders',
    description: 'Route order submission through Order Service.', inputs: 'Order request',
    outputs: 'Order receipt', errors: 'Validation or persistence error',
    constraints: 'Keep authentication checks.', preserve: 'Receipt retrieval remains direct.',
  });
  captureBaseline(design, catalog, [submit.id, receipt.id]);
  return validateDesign(design);
}

test('selectively redirects one member of an aggregated dependency', () => {
  const design = orderServiceDesign();
  const proposed = designProjection(design, catalog, 'proposed');
  assert.equal(proposed.edges.some(edge => edge.id === submit.id), false);
  assert.equal(proposed.edges.find(edge => edge.id === receipt.id).targetId, storage.id);
  const redirected = proposed.edges.find(edge => edge.state === 'redirected');
  assert.equal(redirected.sourceId, checkout.id);
  assert.equal(redirected.targetId, 'proposed:order-service');
  assert.deepEqual(redirected.refIds, [submit.id]);

  const current = designProjection(design, catalog, 'current');
  assert.deepEqual(current.edges.map(edge => edge.id).sort(), [receipt.id, submit.id]);
  assert.equal(current.nodes.some(node => node.id === 'proposed:order-service'), false);

  const changes = designProjection(design, catalog, 'changes');
  assert.deepEqual(changes.edges.map(edge => edge.state).sort(), ['redirected', 'removed']);
});

test('the dependency plan shows conflicts without changing the other operation', () => {
  const design = orderServiceDesign();
  const bundle = { state: 'unchanged', type: 'api', sourceId: checkout.id, targetId: storage.id,
    refIds: [submit.id, receipt.id] };
  const html = designReferenceInspector(bundle, catalog, design);
  assert.match(html, /data-plan-id="edge:get-receipt"/);
  assert.match(html, /name="design-ref" value="edge:get-receipt"/);
  assert.match(html, /data-plan-command="redirect"/);
  assert.match(html, /data-plan-command="preserve"/);
  assert.equal(html.match(/type="checkbox"/g)?.length, 2, 'One selector per operation');
  assert.equal(html.match(/data-reference-search=/g)?.length, 2);
  assert.doesNotMatch(html, /design-reference-details/);
  assert.match(html, /design-change-state redirected/);
  design.changes.push({ id: 'change:keep-order', kind: 'preserve', refIds: [submit.id] });
  const conflict = designReferenceInspector(bundle, catalog, design);
  assert.equal(conflict.match(/Conflicting decisions/g)?.length, 1);
  assert.match(conflict, /data-plan-id="edge:get-receipt"/);
});

test('dependency verification links redirect results without duplicated reference evidence', () => {
  const design = orderServiceDesign();
  const report = {
    summary: { total: 1, implemented: 0, percent: 0 },
    results: [{
      id: 'change:redirect-submit', kind: 'redirect', status: 'outstanding',
      reason: 'The selected dependency has not been redirected.',
      details: [{ refId: submit.id, originalIds: [submit.id], expectedIds: [] }],
    }],
    agentResults: [], warnings: [], executions: [], reconciliation: { compatible: true, refs: {} },
  };
  const html = designReportHtml(report, design, catalog);
  assert.match(html, /Dependency verification/);
  assert.match(html, /POST \/orders/);
  assert.match(html, /Checkout → Order Service/);
  assert.match(html, /The selected dependency has not been redirected/);
  assert.match(html, /data-design-reference-result="change:redirect-submit"/);
  const inspector = designReferenceInspector({
    state: 'unchanged', type: 'api', sourceId: checkout.id, targetId: storage.id,
    refIds: [submit.id], changes: [],
  }, catalog, design, null, report);
  assert.match(inspector, /Checkout → Order Service/);
  assert.match(inspector, /The selected dependency has not been redirected/);
});

test('conflicting redirect verification exposes every current route instead of choosing the first', () => {
  const design = orderServiceDesign();
  const service = { id: 'module:order-service', name: 'Order Service', kind: 'component',
    fileIds: ['file:order-service'] };
  design.bindings['proposed:order-service'] = service.id;
  const redirected = {
    ...submit, id: 'edge:redirected-order', targetId: service.id, line: 31,
    operation: 'POST /orders through service',
  };
  const current = { ...catalog, nodes: [...catalog.nodes, service], refs: [submit, receipt, redirected] };
  const report = {
    summary: { total: 1, implemented: 0, conflicting: 1, percent: 0 },
    results: [{
      id: 'change:redirect-submit', kind: 'redirect', status: 'conflicting',
      reason: 'The original and redirected dependencies both remain.',
      details: [{ refId: submit.id, originalIds: [submit.id], expectedIds: [redirected.id] }],
    }],
    agentResults: [], warnings: [], executions: [], reconciliation: { compatible: true, refs: {} },
  };
  const html = designReportHtml(report, design, current);
  assert.match(html, /2 current routes/);
  assert.match(html, /POST \/orders · API request · line 12/);
  assert.match(html, /POST \/orders through service · API request · line 31/);
  assert.match(html, /The original and redirected dependencies both remain/);
});

test('a conflicting reused dependency identity is not presented as current source evidence', () => {
  const design = orderServiceDesign();
  const report = {
    summary: { total: 1, implemented: 0, percent: 0 },
    results: [{ id: 'change:redirect-submit', kind: 'redirect', status: 'requires-review',
      reason: 'The dependency identity was reused.' }],
    agentResults: [], warnings: [], executions: [],
    reconciliation: { compatible: true, refs: {
      [submit.id]: { status: 'conflicting', detail: 'The ID now describes another operation.' },
    } },
  };
  const html = designReportHtml(report, design, catalog);
  assert.match(html, /Not present in the current scan/);
  assert.match(html, /Baseline only · no current source evidence/);
});

test('retiring a module hides its boundary but keeps every affected connection reviewable', () => {
  const design = newDesign(catalog, 'Retire storage boundary');
  captureBaseline(design, catalog, [storage.id]);
  design.changes.push({
    id: 'change:retire-storage', kind: 'retire-module', nodeId: storage.id,
    refIds: [], description: 'Storage should no longer be an independent module boundary.',
  });

  const current = designProjection(design, catalog, 'current');
  assert.ok(current.nodes.some(node => node.id === storage.id));
  assert.deepEqual(current.edges.map(edge => edge.id).sort(), [receipt.id, submit.id]);

  const proposed = designProjection(design, catalog, 'proposed');
  assert.equal(proposed.nodes.some(node => node.id === storage.id), false);
  const anchor = proposed.nodes.find(node => node.state === 'retirement-impact');
  assert.ok(anchor, 'incident connections receive a non-module impact anchor');
  assert.equal(proposed.edges.length, 2);
  assert.ok(proposed.edges.every(edge => edge.state === 'affected' && edge.targetId === anchor.id));
  assert.deepEqual(proposed.edges.flatMap(edge => edge.refIds).sort(), [receipt.id, submit.id]);

  const changes = designProjection(design, catalog, 'changes');
  assert.equal(changes.nodes.find(node => node.id === storage.id).state, 'retired');
  assert.ok(changes.edges.every(edge => edge.state === 'affected'));
  const anchorHtml = renderDesignNode(anchor, { x: 0, y: 0 }, false);
  assert.match(anchorHtml, /Connections need a new boundary/);
  assert.doesNotMatch(anchorHtml, /data-design-port/,
    'the impact anchor explains unresolved routes but is not a proposed module endpoint');
  assert.match(renderDesignEdge(proposed.edges[0], {
    [checkout.id]: { x: 0, y: 0 }, [anchor.id]: { x: 260, y: 0 },
  }, false, new Map()), /Needs route/);
});

test('combining module boundaries reanchors references without inventing or duplicating them', () => {
  const gateway = { id: 'module:gateway', name: 'Gateway', kind: 'component', fileIds: ['file:gateway'] };
  const storeToGateway = {
    id: 'edge:store-gateway', sourceId: storage.id, targetId: gateway.id,
    type: 'event', operation: 'Order stored',
  };
  const gatewayToStore = {
    id: 'edge:gateway-store', sourceId: gateway.id, targetId: storage.id,
    type: 'api', operation: 'Read order',
  };
  const combinedCatalog = {
    ...catalog, nodes: [...catalog.nodes, gateway], refs: [...catalog.refs, storeToGateway, gatewayToStore],
  };
  const design = newDesign(combinedCatalog, 'Combine checkout and storage');
  captureBaseline(design, combinedCatalog, [checkout.id, storage.id]);
  design.changes.push({
    id: 'change:combine-checkout-storage', kind: 'combine-modules',
    moduleIds: [checkout.id, storage.id], targetId: checkout.id, refIds: [],
    description: 'Treat Checkout as the surviving module boundary.',
  });

  const proposed = designProjection(design, combinedCatalog, 'proposed');
  assert.equal(proposed.nodes.some(node => node.id === storage.id), false);
  assert.equal(proposed.nodes.find(node => node.id === checkout.id).state, 'combine-target');
  assert.equal(proposed.edges.find(edge => edge.id === storeToGateway.id).sourceId, checkout.id);
  assert.equal(proposed.edges.find(edge => edge.id === gatewayToStore.id).targetId, checkout.id);
  assert.ok(proposed.edges.filter(edge => [submit.id, receipt.id].includes(edge.id))
    .every(edge => edge.sourceId === checkout.id && edge.targetId === checkout.id));
  assert.equal(new Set(proposed.edges.flatMap(edge => edge.refIds)).size, combinedCatalog.refs.length,
    'each observed reference retains one identity after the boundary projection');

  const changes = designProjection(design, combinedCatalog, 'changes');
  assert.equal(changes.nodes.find(node => node.id === storage.id).state, 'absorbed');
  assert.equal(changes.nodes.find(node => node.id === checkout.id).state, 'combine-target');
  assert.equal(changes.edges.filter(edge => edge.state === 'affected').length, combinedCatalog.refs.length);

  const collapsed = designEditorModel(combinedCatalog, design, 'proposed', { nodes: [checkout] });
  assert.ok(collapsed.nodes.some(node => node.id === gateway.id),
    'an affected outside endpoint remains visible as context when the parent area is collapsed');
  assert.deepEqual(collapsed.internalEdges.flatMap(edge => edge.refIds).sort(), [receipt.id, submit.id]);
  const projectedIds = collapsed.allEdges.flatMap(edge => edge.refIds);
  assert.equal(projectedIds.length, new Set(projectedIds).size);
  assert.ok(collapsed.allEdges.every(edge => edge.changes.some(change => change.id === 'change:combine-checkout-storage')));
  assert.ok(collapsed.allEdges.some(edge => edge.originalTargetId === storage.id),
    'the affected bundle retains the observed endpoint for explanation and verification');
});

test('component retirement and combination project file-level imports without restoring hidden boundaries', () => {
  const checkoutFile = { id: 'file:checkout', name: 'checkout.js', kind: 'file', path: 'checkout/checkout.js', fileId: 'file:checkout' };
  const storageFile = { id: 'file:storage', name: 'storage.js', kind: 'file', path: 'storage/storage.js', fileId: 'file:storage' };
  const storageHelper = { id: 'file:storage-helper', name: 'helper.js', kind: 'file', path: 'storage/helper.js', fileId: 'file:storage-helper' };
  const checkoutArea = { ...checkout, fileIds: [checkoutFile.id] };
  const storageArea = { ...storage, fileIds: [storageFile.id, storageHelper.id] };
  const fileSubmit = { ...submit, id: 'edge:file-submit', sourceId: checkoutFile.id, targetId: storageFile.id };
  const internalStore = {
    id: 'edge:storage-internal', sourceId: storageFile.id, targetId: storageHelper.id,
    type: 'runtime-import', kind: 'import', operation: 'writeRecord',
  };
  const fileCatalog = {
    ...catalog,
    nodes: [checkoutArea, storageArea, checkoutFile, storageFile, storageHelper],
    refs: [fileSubmit, internalStore],
  };

  const retiring = newDesign(fileCatalog, 'Retire storage component');
  captureBaseline(retiring, fileCatalog, [storageArea.id]);
  retiring.changes.push({ id: 'change:retire-storage-files', kind: 'retire-module',
    nodeId: storageArea.id, refIds: [] });
  const base = { nodes: [checkoutArea, storageArea] };
  const current = designEditorModel(fileCatalog, retiring, 'current', base);
  assert.ok(current.nodes.some(node => node.id === storageArea.id));
  const proposed = designEditorModel(fileCatalog, retiring, 'proposed', base);
  assert.equal(proposed.nodes.some(node => node.id === storageArea.id), false,
    'the collapsed base cannot reintroduce the retired component');
  const impact = proposed.nodes.find(node => node.state === 'retirement-impact');
  assert.ok(impact);
  assert.ok(proposed.edges.some(edge => edge.sourceId === checkoutArea.id && edge.targetId === impact.id));
  assert.deepEqual(impact.internalReferenceIds, [internalStore.id]);
  assert.equal(findInternalReferenceEdge(proposed, impact.id, [internalStore.id]).refIds[0], internalStore.id);
  const changed = designEditorModel(fileCatalog, retiring, 'changes', base);
  assert.equal(changed.nodes.find(node => node.id === storageArea.id).state, 'retired');

  const combining = newDesign(fileCatalog, 'Combine storage into checkout');
  captureBaseline(combining, fileCatalog, [checkoutArea.id, storageArea.id]);
  combining.changes.push({ id: 'change:combine-file-areas', kind: 'combine-modules',
    moduleIds: [checkoutArea.id, storageArea.id], targetId: checkoutArea.id, refIds: [] });
  const combined = designEditorModel(fileCatalog, combining, 'proposed', base);
  assert.equal(combined.nodes.some(node => node.id === storageArea.id), false);
  assert.equal(combined.nodes.find(node => node.id === checkoutArea.id).state, 'combine-target');
  assert.deepEqual(combined.internalEdges.flatMap(edge => edge.refIds).sort(), [fileSubmit.id, internalStore.id]);
  assert.equal(new Set(combined.allEdges.flatMap(edge => edge.refIds)).size, 2);
  const combinedChanges = designEditorModel(fileCatalog, combining, 'changes', base);
  assert.equal(combinedChanges.nodes.find(node => node.id === storageArea.id).state, 'absorbed');
});

test('a proposed module can be the surviving combination boundary', () => {
  const design = newDesign(catalog, 'Combine into order platform');
  const platform = { id: 'proposed:order-platform', name: 'Order Platform', path: 'services/order-platform' };
  design.modules.push(platform);
  captureBaseline(design, catalog, [checkout.id, storage.id]);
  design.changes.push({ id: 'change:combine-into-platform', kind: 'combine-modules',
    moduleIds: [checkout.id, storage.id, platform.id], targetId: platform.id, refIds: [] });
  const model = designEditorModel(catalog, design, 'proposed', { nodes: [checkout, storage] });
  assert.equal(model.nodes.some(node => node.id === checkout.id || node.id === storage.id), false);
  assert.equal(model.nodes.find(node => node.id === platform.id).state, 'combine-target');
  assert.deepEqual(model.internalEdges.flatMap(edge => edge.refIds).sort(), [receipt.id, submit.id]);
});

test('bundles visible edges while preserving every underlying reference', () => {
  const projection = designProjection(newDesign(catalog), catalog, 'current');
  const [bundle] = bundleDesignEdges(projection.edges);
  assert.deepEqual(bundle.refIds.sort(), [receipt.id, submit.id]);
  assert.equal(bundle.operation, '2 API requests');
});

test('import bundles count source references separately from imported members', () => {
  const [bundle] = bundleDesignEdges([
    { id: 'edge:one', sourceId: checkout.id, targetId: storage.id, type: 'runtime-import', state: 'unchanged',
      refIds: ['edge:one'], original: { id: 'edge:one', type: 'runtime-import', bindings: ['a', 'b', 'c'] } },
    { id: 'edge:two', sourceId: checkout.id, targetId: storage.id, type: 'runtime-import', state: 'unchanged',
      refIds: ['edge:two'], original: { id: 'edge:two', type: 'runtime-import', bindings: ['d', 'e'] } },
  ]);
  assert.equal(bundle.operation, '2 imports · 5 members');
  assert.equal(bundle.refIds.length, 2);
});

test('keeps static and dynamic imports separately editable', () => {
  const bundles = bundleDesignEdges([
    { id: 'edge:static', sourceId: checkout.id, targetId: storage.id, type: 'runtime-import', state: 'unchanged',
      kind: 'import', refIds: ['edge:static'], original: { id: 'edge:static', kind: 'import', type: 'runtime-import' } },
    { id: 'edge:dynamic', sourceId: checkout.id, targetId: storage.id, type: 'runtime-import', state: 'unchanged',
      kind: 'dynamic-import', refIds: ['edge:dynamic'], original: { id: 'edge:dynamic', kind: 'dynamic-import', type: 'runtime-import' } },
  ]);
  assert.equal(bundles.length, 2);
  assert.deepEqual(bundles.map(item => item.refIds[0]).sort(), ['edge:dynamic', 'edge:static']);
});

test('summarizes imports within an area on its node and leaves them available in the connection browser', () => {
  const internalCatalog = {
    ...catalog,
    nodes: [
      { ...checkout, fileIds: ['file:checkout', 'file:checkout-helper'] },
      storage,
      { id: 'file:checkout', name: 'checkout.ts', kind: 'file', fileId: 'file:checkout' },
      { id: 'file:checkout-helper', name: 'helper.ts', kind: 'file', fileId: 'file:checkout-helper' },
    ],
    refs: [{
      id: 'edge:internal-helper', sourceId: 'file:checkout', targetId: 'file:checkout-helper',
      type: 'runtime-import', kind: 'import', bindings: ['helper'],
    }],
  };
  const model = designEditorModel(internalCatalog, newDesign(internalCatalog), 'current', {
    nodes: [{ ...checkout, fileIds: ['file:checkout', 'file:checkout-helper'] }, storage],
  });
  assert.equal(model.edges.length, 0, 'internal references are not drawn as a self-loop');
  assert.equal(model.internalEdges.length, 1);
  assert.equal(model.allEdges.length, 1, 'the Browse connections list retains the reference');
  assert.equal(model.nodes.find(node => node.id === checkout.id).internalReferenceCount, 1);
  assert.deepEqual(model.nodes.find(node => node.id === checkout.id).internalReferenceIds, ['edge:internal-helper']);
});

test('finds an internal reference after progressive drill-down loads its child route', () => {
  const refIds = ['edge:internal-helper'];
  const summary = {
    nodes: [{ id: checkout.id, internalReferenceCount: 1, internalReferenceIds: refIds }],
    edges: [], allEdges: [],
  };
  assert.equal(findInternalReferenceEdge(summary, checkout.id), null);
  const expanded = {
    nodes: [],
    allEdges: [{ id: 'bundle:child-route', sourceId: 'file:checkout', targetId: 'file:helper', refIds }],
  };
  assert.equal(findInternalReferenceEdge(expanded, checkout.id, refIds)?.id, 'bundle:child-route');
});

test('recovers internal reference identities from the catalog after returning to a collapsed parent', () => {
  const area = { ...checkout, fileIds: ['file:checkout', 'file:helper'] };
  const source = { id: 'file:checkout', kind: 'file', fileId: 'file:checkout', name: 'checkout.ts' };
  const target = { id: 'file:helper', kind: 'file', fileId: 'file:helper', name: 'helper.ts' };
  const ref = { id: 'edge:helper', sourceId: source.id, targetId: target.id, type: 'runtime-import' };
  const subject = { ...catalog, nodes: [area, source, target], refs: [ref] };
  const expanded = { nodes: [], allEdges: [{ id: 'bundle:helper', refIds: [ref.id] }] };
  assert.equal(findInternalReferenceEdge(expanded, area.id, [], subject)?.id, 'bundle:helper');
});

test('offers an explicit binding when a proposed module path has ambiguous current matches', () => {
  const candidates = [
    { id: 'component:service-a', kind: 'component', name: 'Order Service A', path: 'src/order-service' },
    { id: 'directory:service-b', kind: 'directory', name: 'Order Service B', path: 'src/order-service' },
  ];
  const html = designReconciliationHtml({
    reconciliation: { nodes: {}, refs: {} },
    results: [{
      id: 'proposed:order-service', kind: 'module', status: 'requires-review',
      node: { status: 'ambiguous', candidates: candidates.map(node => node.id) },
      reason: 'The proposed module has more than one current match.',
    }],
  }, { ...catalog, nodes: [...catalog.nodes, ...candidates] }, { edges: [] });
  assert.match(html, /data-design-binding="proposed:order-service"/);
  assert.match(html, /Several current architecture nodes share this proposed path/);
  assert.match(html, /Order Service A · Component · src\/order-service/);
  assert.match(html, /Order Service B · Directory · src\/order-service/);
  assert.match(html, /2 identified candidates are shown first/);
  assert.match(html, /data-design-reconciliation-page="previous"/);
  assert.match(html, /data-design-reconciliation-page="next"/);
});

test('large catalogs stay bounded to the projected hierarchy and explicit search', () => {
  const manyNodes = Array.from({ length: 500 }, (_, index) => ({
    id: 'file:' + index, name: 'file-' + index, kind: 'file',
  }));
  const large = { ...catalog, nodes: [...catalog.nodes, ...manyNodes] };
  const design = orderServiceDesign();
  const base = { nodes: [checkout, storage] };
  const normal = designEditorModel(large, design, 'proposed', base);
  assert.deepEqual(normal.nodes.map(node => node.id), [
    checkout.id, storage.id, 'proposed:order-service',
  ]);
  assert.ok(normal.hiddenNodes > 400);

  const found = designEditorModel(large, design, 'proposed', base, 'file-49');
  assert.ok(found.nodes.length <= 31);
  assert.ok(found.nodes.some(node => node.id === 'proposed:order-service'),
    'an authored module stays reachable while the observed map is filtered');
  assert.ok(found.nodes.filter(node => node.id !== 'proposed:order-service')
    .every(node => node.name.includes('file-49')));
  assert.deepEqual(found.search, {
    query: 'file-49', total: 11, matches: 11, neighbors: 0, neighborTotal: 0, incomplete: false,
  });
});

test('filtered file endpoints keep their direct connection instead of projecting to a hidden parent', () => {
  const app = { id: 'component:app', name: 'Application', kind: 'component', fileIds: ['file:a', 'file:b'] };
  const a = { id: 'file:a', name: 'search-a.ts', path: 'src/search-a.ts', kind: 'file', fileId: 'file:a' };
  const b = { id: 'file:b', name: 'search-b.ts', path: 'src/search-b.ts', kind: 'file', fileId: 'file:b' };
  const edge = { id: 'edge:a-b', sourceId: a.id, targetId: b.id, type: 'runtime-import', kind: 'import' };
  const subject = { ...catalog, nodes: [app, a, b], refs: [edge] };
  const result = designEditorModel(subject, newDesign(subject), 'current', { nodes: [app] }, 'search-');
  assert.ok(result.nodes.some(node => node.id === a.id));
  assert.ok(result.nodes.some(node => node.id === b.id));
  assert.ok(result.edges.some(item => item.sourceId === a.id && item.targetId === b.id));
});

test('later repository search pages become visible when their loaded limit grows', () => {
  const nodes = Array.from({ length: 70 }, (_, index) => ({
    id: 'file:match-' + index, name: 'search-result-' + index, kind: 'file',
  }));
  const subject = { ...catalog, nodes, refs: [] };
  const first = designEditorModel(subject, newDesign(subject), 'current', { nodes: [] }, 'search-result-', '', 30);
  const second = designEditorModel(subject, newDesign(subject), 'current', { nodes: [] }, 'search-result-', '', 60);
  assert.equal(first.nodes.length, 30);
  assert.equal(second.nodes.length, 60);
  assert.equal(second.nodes.some(node => node.id === 'file:match-59'), true);
  assert.equal(second.nodes.some(node => node.id === 'file:match-60'), false);
  assert.equal(second.search.incomplete, true);
});

test('search reports the connected neighbors actually shown after canvas limits', () => {
  const matches = Array.from({ length: 60 }, (_, index) => ({
    id: 'file:match-node-' + index, name: 'searched-module-' + index, kind: 'file',
  }));
  const neighbors = Array.from({ length: 50 }, (_, index) => ({
    id: 'file:neighbor-' + index, name: 'context-' + index, kind: 'file',
  }));
  const refs = neighbors.map((neighbor, index) => ({ id: 'edge:search-' + index,
    sourceId: matches[index].id, targetId: neighbor.id, type: 'runtime-import' }));
  const subject = { ...catalog, nodes: [...matches, ...neighbors], refs };
  const result = designEditorModel(subject, newDesign(subject), 'current', { nodes: [] },
    'searched-module-', '', 60);
  assert.equal(result.nodes.length, 80);
  assert.equal(result.search.matches, 60);
  assert.equal(result.search.neighbors, 20);
  assert.equal(result.search.neighborTotal, 50);
});

test('duplicate module names expose their paths in the design canvas model', () => {
  const nodes = [
    { id: 'file:root', name: 'scanner.js', path: 'src/scanner.js', kind: 'file' },
    { id: 'file:analysis', name: 'scanner.js', path: 'src/analysis/scanner.js', kind: 'file' },
  ];
  const subject = { ...catalog, nodes, refs: [] };
  const result = designEditorModel(subject, newDesign(subject), 'current', { nodes }, 'scanner.js');
  assert.deepEqual(result.nodes.map(node => node.displayPath).sort(),
    ['src/analysis/scanner.js', 'src/scanner.js']);
});

test('reconciles changed reference identities without hiding an unrelated reused ID', () => {
  const design = orderServiceDesign();
  design.bindings['proposed:order-service'] = 'module:order-service';
  const current = {
    ...catalog,
    snapshotRevision: 'sha256:after',
    nodes: [...catalog.nodes, {
      id: 'module:order-service', name: 'Order Service', kind: 'component', fileIds: ['file:order-service'],
    }],
    refs: [
      {
        // The scanner reused the old ordinal ID for the untouched receipt operation.
        id: submit.id, sourceId: checkout.id, targetId: storage.id,
        type: 'api', operation: receipt.operation, path: receipt.path, line: receipt.line,
      },
      {
        id: 'edge:implemented-submit', sourceId: checkout.id, targetId: 'module:order-service',
        type: 'api', operation: submit.operation, path: submit.path, line: submit.line,
      },
    ],
  };

  const proposed = designProjection(design, current, 'proposed');
  assert.equal(proposed.edges.some(edge => edge.operation === receipt.operation), true,
    'the untouched receipt route stays visible');
  assert.equal(proposed.edges.filter(edge => edge.operation === submit.operation).length, 1,
    'the already implemented desired route is not doubled');

  const differences = designProjection(design, current, 'changes');
  const removed = differences.edges.find(edge => edge.state === 'removed');
  assert.equal(removed.operation, submit.operation,
    'the removal still describes the portable saved baseline, not the reused current ID');
});

test('keeps a proposed semantic relationship when the observed route has a different intent', () => {
  const semanticCatalog = {
    ...catalog,
    refs: [{
      id: 'relationship:read-receipt', sourceId: checkout.id, targetId: storage.id,
      type: 'api', description: 'Reads an existing receipt.',
      inputs: ['Receipt id'], outputs: ['Receipt'], basis: 'documented',
      evidence: [{ fileId: 'file:checkout', startLine: 24, endLine: 25 }],
    }],
  };
  const design = newDesign(semanticCatalog, 'Submit orders');
  design.changes.push({
    id: 'change:submit-order', kind: 'add', sourceId: checkout.id, targetId: storage.id,
    refIds: [], type: 'api', description: 'Submits a new order.',
    inputs: 'Order request', outputs: 'Order confirmation',
  });

  const projected = designProjection(design, semanticCatalog, 'proposed');
  assert.ok(projected.edges.some(edge => edge.id === 'change:submit-order' && edge.state === 'added'),
    'same endpoints and relationship type do not erase a different requested contract');
});

test('keeps a named semantic proposal when its requested contract differs', () => {
  const observed = {
    ...catalog,
    refs: [{
      id: 'relationship:submit-order', sourceId: checkout.id, targetId: storage.id,
      type: 'api', operation: 'POST /orders', description: 'Submits an order.',
      inputs: ['Legacy order'], outputs: ['Legacy id'], basis: 'documented',
    }],
  };
  const design = newDesign(observed, 'Submit typed orders');
  design.changes.push({
    id: 'change:typed-submit', kind: 'add', sourceId: checkout.id, targetId: storage.id,
    refIds: [], type: 'api', operation: 'POST /orders', description: 'Submits an order.',
    inputs: 'Order request', outputs: 'Order confirmation', errors: 'Validation error',
  });

  const projected = designProjection(design, observed, 'proposed');
  assert.ok(projected.edges.some(edge => edge.id === 'change:typed-submit' && edge.state === 'added'),
    'a matching operation name does not conceal a different requested contract');
});

test('recognizes a structural addition by an imported binding when the raw operation is its specifier', () => {
  const observed = {
    ...catalog,
    refs: [{
      id: 'edge:checkout-storage', sourceId: checkout.id, targetId: storage.id,
      type: 'runtime-import', operation: '../storage.js', specifier: '../storage.js',
      bindingNames: ['submitOrder'], moduleLoad: 'runtime',
    }],
  };
  const design = newDesign(observed, 'Use submitOrder');
  design.changes.push({
    id: 'change:submit-binding', kind: 'add', sourceId: checkout.id, targetId: storage.id,
    refIds: [], type: 'runtime-import', operation: 'submitOrder',
  });

  const projected = designProjection(design, observed, 'proposed');
  assert.equal(projected.edges.some(edge => edge.id === 'change:submit-binding'), false,
    'the displayed binding identifies the already observed structural import');

  design.changes[0].description = 'Encrypt the order before submission.';
  const withPurpose = designProjection(design, observed, 'proposed');
  const pendingPurpose = withPurpose.edges.find(edge => edge.id === 'change:submit-binding');
  assert.ok(pendingPurpose,
    'an existing route does not conceal a new purpose that lacks supporting evidence');
  assert.deepEqual(pendingPurpose.observedRefIds, ['edge:checkout-storage']);
  assert.match(designReferenceInspector(pendingPurpose, observed, design), /Observed route.*purpose or contract still pending/);
});

test('a redirect matches its new file route without retaining the old import specifier', () => {
  const original = {
    ...catalog,
    refs: [{
      id: 'edge:direct-submit', sourceId: checkout.id, targetId: storage.id,
      type: 'runtime-import', operation: '../storage.js', specifier: '../storage.js',
      bindingNames: ['submitOrder'], moduleLoad: 'runtime',
    }],
  };
  const design = newDesign(original, 'Route orders through a service');
  design.modules.push({ id: 'proposed:order-service', name: 'Order Service', path: 'services/order-service.js' });
  design.bindings['proposed:order-service'] = 'module:order-service';
  design.changes.push({
    id: 'change:redirect-submit', kind: 'redirect', refIds: ['edge:direct-submit'],
    targetId: 'proposed:order-service', type: 'runtime-import',
  });
  captureBaseline(design, original, ['edge:direct-submit']);
  const implemented = {
    ...original,
    snapshotRevision: 'sha256:implemented',
    nodes: [...original.nodes, { id: 'module:order-service', name: 'Order Service', kind: 'component' }],
    refs: [{
      id: 'edge:service-submit', sourceId: checkout.id, targetId: 'module:order-service',
      type: 'runtime-import', operation: '../services/order-service.js', specifier: '../services/order-service.js',
      bindingNames: ['submitOrder'], moduleLoad: 'runtime',
    }],
  };

  const projected = designProjection(design, implemented, 'proposed');
  assert.equal(projected.edges.some(edge => edge.state === 'redirected'), false,
    'the implemented route is not duplicated merely because its specifier changed');
});

test('does not treat stale evidence as an implemented design relationship', () => {
  const staleCatalog = {
    ...catalog,
    refs: [{
      id: 'relationship:stale-submit', sourceId: checkout.id, targetId: storage.id,
      type: 'api', operation: 'POST /orders', description: 'Submits a new order.',
      stale: true, basis: 'inferred',
    }],
  };
  const design = newDesign(staleCatalog, 'Submit orders');
  design.changes.push({
    id: 'change:submit-order', kind: 'add', sourceId: checkout.id, targetId: storage.id,
    refIds: [], type: 'api', operation: 'POST /orders', description: 'Submits a new order.',
  });

  const projected = designProjection(design, staleCatalog, 'proposed');
  assert.ok(projected.edges.some(edge => edge.id === 'change:submit-order' && edge.state === 'added'),
    'stale evidence cannot silently certify a proposal as already implemented');
});

test('bounds a dense canvas while keeping proposed connections selectable', () => {
  const targets = Array.from({ length: 60 }, (_, index) => ({
    id: 'module:target-' + index, name: 'Target ' + index, kind: 'component', fileIds: ['file:target-' + index],
  }));
  const denseCatalog = {
    ...catalog,
    nodes: [checkout, storage, ...targets],
    refs: targets.map((target, index) => ({
      id: 'edge:dense-' + index, sourceId: checkout.id, targetId: target.id,
      type: 'api', operation: 'GET /target/' + index,
    })),
  };
  const design = newDesign(denseCatalog);
  design.modules.push({ id: 'proposed:gateway', name: 'Gateway' });
  design.changes.push({
    id: 'change:gateway', kind: 'add', sourceId: checkout.id, targetId: 'proposed:gateway',
    refIds: [], type: 'api', description: 'Introduce the gateway.',
  });
  const result = designEditorModel(denseCatalog, design, 'proposed', {
    nodes: [checkout, storage, ...targets],
  });
  assert.equal(result.edges.length, 45);
  assert.equal(result.hiddenEdges, 16);
  assert.equal(result.edges[0].state, 'added');
  assert.equal(result.allEdges.length, 61);
});

test('connection reference selection is deliberate for large bundles and survives explicit choices', () => {
  const refs = Array.from({ length: 7 }, (_, index) => ({
    id: 'edge:bulk-' + index, sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders/' + index,
  }));
  const subject = { ...catalog, refs };
  const item = {
    id: 'bundle:bulk', state: 'unchanged', sourceId: checkout.id, targetId: storage.id,
    type: 'api', refIds: refs.map(ref => ref.id), changes: [],
  };
  const none = designReferenceInspector(item, subject, newDesign(subject));
  assert.match(none, /0 of 7 selected/);
  assert.equal((none.match(/name="design-ref"[^>]* checked/g) ?? []).length, 0);
  assert.match(none, /data-design-action="redirect" disabled/);
  assert.match(none, /Select all/);

  const chosen = designReferenceInspector(item, subject, newDesign(subject), new Set([refs[3].id]));
  assert.match(chosen, /1 of 7 selected/);
  assert.equal((chosen.match(/name="design-ref"[^>]* checked/g) ?? []).length, 1);
  assert.match(chosen, /Use visible matches only/);
  assert.match(chosen, /Dependency plan/);
  assert.match(chosen, /Current route/);
  assert.match(chosen, /Proposed route/);
});

test('large connection pages render a bounded set while preserving off-page choices', () => {
  const refs = Array.from({ length: 95 }, (_, index) => ({
    id: 'edge:paged-' + index, sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders/' + String(index).padStart(2, '0'),
    sourcePath: 'src/checkout.js',
  }));
  const subject = { ...catalog, refs };
  const item = {
    id: 'bundle:paged', state: 'unchanged', sourceId: checkout.id, targetId: storage.id,
    type: 'api', refIds: refs.map(ref => ref.id), changes: [],
  };
  const selected = new Set([refs[0].id, refs[94].id]);
  const page = designReferenceInspector(item, subject, newDesign(subject), selected, null,
    { page: 2, query: '' });
  assert.equal((page.match(/data-reference-search=/g) ?? []).length, 15);
  assert.match(page, /81–95 of 95 matching · 95 total/);
  assert.match(page, /2 of 95 selected/);
  assert.match(page, /1 source file · 95 source statements/);
  assert.match(page, /Add this file · 95 editable occurrences/);
  assert.equal((page.match(/data-design-reference-group-kind="statement"/g) ?? []).length, 15,
    'only statements represented on the 15-row page get controls');
  assert.match(page, /edge:paged-94[^>]* checked/);
  assert.doesNotMatch(page, /edge:paged-0"[^>]* checked/,
    'an off-page selection stays in state without being rendered');

  const filtered = designReferenceInspector(item, subject, newDesign(subject), selected, null,
    { query: 'orders/94', page: 0 });
  assert.equal((filtered.match(/data-reference-search=/g) ?? []).length, 1);
  assert.match(filtered, /1–1 of 1 matching · 95 total/);
});

test('redirect route validation rejects sentinel and explicit versions of the original route', () => {
  const item = { sourceId: checkout.id, targetId: storage.id };
  const refs = [{ sourceId: checkout.id, targetId: storage.id }];
  assert.equal(redirectChangesRoute(item, refs, '__keep__', '__keep__'), false);
  assert.equal(redirectChangesRoute(item, refs, checkout.id, storage.id), false);
  assert.equal(redirectChangesRoute(null, refs, checkout.id, storage.id), false,
    'editing a redirect cannot persist the original dependency as a conflict');
  assert.equal(redirectChangesRoute(item, refs, checkout.id, 'proposed:service'), true);
});

test('module search keeps one-hop dependency context visible', () => {
  const subject = { ...catalog, refs: [submit] };
  const result = designEditorModel(subject, newDesign(subject), 'current', { nodes: [checkout, storage] }, 'storage');
  assert.deepEqual(new Set(result.nodes.map(node => node.id)), new Set([checkout.id, storage.id]));
  assert.ok(result.edges.some(edge => edge.sourceId === checkout.id && edge.targetId === storage.id));
});

test('reconciliation offers loaded symbols and references outside the current canvas', () => {
  const symbol = { id: 'symbol:replacement', kind: 'symbol', name: 'replacement', fileId: 'file:replacement' };
  const hiddenRef = { id: 'edge:hidden-current', sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /hidden' };
  const html = designReconciliationHtml({
    reconciliation: {
      nodes: { 'symbol:old': { status: 'missing', detail: 'Choose the replacement symbol.' } },
      refs: { 'edge:old': { status: 'missing', detail: 'Choose the replacement dependency.' } },
    },
    results: [],
  }, { ...catalog, nodes: [...catalog.nodes, symbol], refs: [hiddenRef] }, { edges: [] });
  assert.match(html, /value="symbol:replacement"/);
  assert.match(html, /value="edge:hidden-current"/);
  assert.match(html, /data-design-reconciliation-search="symbol:old"/);
  assert.match(html, /placeholder="Search the repository for a replacement"/);
});

test('verification report separates structural progress from failed behavior evidence', () => {
  const design = newDesign(catalog, 'Receipt-safe checkout');
  design.acceptanceChecks.push({ id: 'acceptance:receipt', requirementId: 'intent:preserve',
    title: 'Receipt retrieval remains direct', level: 'required' });
  const html = designReportHtml({
    summary: { total: 1, implemented: 1, percent: 100 },
    evidenceVerdict: { status: 'conflicting' },
    results: [{ id: 'intent:preserve', kind: 'intent', status: 'implemented', reason: 'The route is direct.',
      requirementFingerprint: 'sha256:receipt' }],
    acceptanceChecks: [{ ...design.acceptanceChecks[0], status: 'conflicting', reason: 'The receipt test failed.' }],
    agentResults: [], warnings: [], executions: [], reconciliation: { compatible: true },
  }, design, catalog);
  assert.match(html, /Verification blocked/);
  assert.match(html, /Evidence verdict · Conflicting/);
  assert.match(html, /Structural progress · 100%/);
  assert.match(html, /Required behavior checks · 0 of 1 passed/);
  assert.doesNotMatch(html, /1 of 1 requirements verified/);
  assert.match(html, /Replace evidence/);
  assert.match(html, /data-requirement-fingerprint="sha256:receipt"/);
});

test('the leading failure pairs a failed case with its intact direct import and reported details', () => {
  const directImport = {
    ...receipt,
    id: 'edge:receipt-import',
    type: 'runtime-import',
    kind: 'import',
    operation: 'readReceipt',
  };
  const current = { ...catalog, refs: [directImport] };
  const design = newDesign(current, 'Receipt-safe checkout');
  design.changes.push({
    id: 'change:keep-receipt', kind: 'preserve', refIds: [directImport.id],
  });
  const testCase = {
    id: 'case:receipt', title: 'receipt lookup', status: 'failed',
    fileId: 'file:check.mjs', startLine: 6, endLine: 6,
    expected: 'The saved order object.', observed: 'Only the numeric total.',
    assertion: 'assert.deepEqual(receipt, savedOrder)',
  };
  const execution = {
    id: 'verification:receipt', status: 'failed', command: 'node check.mjs',
    summary: 'The receipt assertion failed.', testCases: [testCase],
  };
  const html = designReportHtml({
    summary: { total: 1, implemented: 1, percent: 100 },
    evidenceVerdict: { status: 'conflicting' },
    results: [{
      id: 'change:keep-receipt', kind: 'preserve', status: 'implemented',
      reason: 'Every selected dependency that must remain is still present.',
    }],
    acceptanceChecks: [{
      id: 'acceptance:receipt', requirementId: 'change:keep-receipt',
      title: 'Receipt lookup still works', level: 'required', status: 'conflicting',
      reason: 'The named case failed.', testCase, execution,
    }],
    agentResults: [], warnings: [], executions: [execution],
    reconciliation: { compatible: true },
  }, design, current);

  assert.match(html, /<strong>Receipt lookup failed\. The direct import is intact\.<\/strong>/);
  assert.match(html, /Latest evidence[\s\S]*The receipt assertion failed/);
  assert.match(html, /Expected outcome[\s\S]*The saved order object/);
  assert.match(html, /Observed outcome[\s\S]*Only the numeric total/);
  assert.match(html, /Reported assertion[\s\S]*assert\.deepEqual\(receipt, savedOrder\)/);
  assert.match(html, /Rerun[\s\S]*node check\.mjs/);
  assert.match(html, /data-design-source="file:check\.mjs" data-line="6" data-end="6"/);
});

test('a structural match without a required behavior check says behavior remains untested', () => {
  const html = designReportHtml({
    summary: { total: 1, implemented: 1, percent: 100 },
    evidenceVerdict: { status: 'verified' },
    results: [{ id: 'change:route', kind: 'change', status: 'implemented', reason: 'The route exists.' }],
    acceptanceChecks: [], agentResults: [], warnings: [], executions: [], reconciliation: { compatible: true },
  }, newDesign(catalog, 'Structure only'), catalog);
  assert.match(html, /Structure matched · behavior untested/);
  assert.match(html, /Behavior untested · no required behavior check is linked/);
  assert.match(html, /Structural matching does not establish runtime behavior/);
});

test('changed linked policy is adjacent to the evidence verdict and uses a review checkpoint', () => {
  const html = designReportHtml({
    summary: { total: 1, implemented: 1, percent: 100 },
    evidenceVerdict: { status: 'requires-review' },
    results: [], acceptanceChecks: [], agentResults: [], warnings: [], executions: [],
    governance: { rules: [{ id: 'architecture', linkStatus: 'changed', status: 'requires-review',
      reason: 'The linked rule definition changed.' }] },
    reconciliation: { compatible: true },
  }, newDesign(catalog, 'Policy review'), catalog);
  assert.match(html, /Linked policy changed · review required/);
  assert.match(html, /Record review checkpoint/);
  assert.doesNotMatch(html, /Record verification checkpoint/);
});


test('saving unrelated edits leaves a changed Poteto link open for explicit review', () => {
  const doc = {governance:{ruleIds:[], exceptions:[]}, changes:[]};
  const rule = {id:'storage', fingerprint:'before', title:'Storage', categories:['Codebase'],
    evaluation:{includedFileIds:['file:checkout%2Fa.ts']}};
  const catalog = {rules:[rule]};
  let accepted = false;
  const form = {querySelectorAll: q => q.includes('ruleId') || (q.includes('acceptRule') && accepted)
    ? [{value:'storage'}] : []};
  applyDesignGovernance(doc,form,catalog);
  rule.evaluation.includedFileIds.push('file:checkout%2Fb.ts');
  rule.fingerprint = 'after';
  applyDesignGovernance(doc,form,catalog);
  assert.equal(doc.governance.ruleFingerprints.storage, 'before');
  assert.match(designGovernance(doc,catalog), /Added · checkout\/b.ts/);
  accepted = true;
  applyDesignGovernance(doc,form,catalog);
  assert.equal(doc.governance.ruleFingerprints.storage, 'after');
  assert.doesNotMatch(designGovernance(doc,catalog), /Linked rule changed/);
});

test('an older linked Poteto rule needs explicit review before its fingerprint is accepted', () => {
  const doc = {governance:{ruleIds:['storage'], exceptions:[]}, changes:[]};
  const rule = {id:'storage', fingerprint:'current', title:'Storage', requirement:'Keep storage private.',
    categories:['Codebase'], evaluation:{includedFileIds:['file:checkout%2Fa.ts']}};
  const catalog = {rules:[rule]};
  let accepted = false;
  const form = {querySelectorAll: q => q.includes('ruleId') || (q.includes('acceptRule') && accepted)
    ? [{value:'storage'}] : []};
  assert.match(designGovernance(doc,catalog), /older link does not record which rule version/i);
  assert.doesNotMatch(designGovernance({governance:{ruleIds:[],exceptions:[]}},catalog),
    /older link does not record/, 'an available rule is not an older link until the design links it');
  applyDesignGovernance(doc,form,catalog);
  assert.equal(doc.governance.ruleFingerprints, undefined,
    'saving another governance field must not silently certify an older link');
  accepted = true;
  applyDesignGovernance(doc,form,catalog);
  assert.equal(doc.governance.ruleFingerprints.storage, 'current');
  assert.doesNotMatch(designGovernance(doc,catalog), /Linked rule needs review/);
});
