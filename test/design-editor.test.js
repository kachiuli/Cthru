import assert from 'node:assert/strict';
import test from 'node:test';

import { approveReferenceBinding, newDesign, captureBaseline, validateDesign } from '../src/design/document.js';
import {
  bundleDesignEdges,
  designConnectionMatches,
  designContractDetails,
  designEditorModel,
  designEndpointOptions,
  designProjection,
  designReconciliationHtml,
  designReferenceInspector,
  designReportHtml,
  findInternalReferenceEdge,
} from '../src/web/design-editor.js';

const checkout = { id: 'module:checkout', name: 'Checkout', kind: 'component', fileIds: ['file:checkout'] };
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
    results: [{ id: 'change:submit', kind: 'change', status: 'implemented', method: 'deterministic',
      reason: 'The requested dependency exists.', evidence: { referenceIds: [submit.id] } }],
    agentResults: [{ id: 'assessment:submit', kind: 'assessment', summary: 'Contract checked',
      text: 'The response remains compatible.', evidence: [{ fileId: source.id, startLine: 20, endLine: 22 }] }],
    warnings: [], executions: [], reconciliation: { compatible: true },
  }, design, citedCatalog);
  assert.match(report, /POST \/orders · API request · line 12 · checkout\.ts → storage\.ts/);
  assert.match(report, /src\/checkout\.ts:20–22/);
  assert.match(report, /data-design-source="file:storage" data-line="30" data-end="35"/);
  assert.match(report, /src\/checkout\.ts:12–14/);
  assert.equal((report.match(/data-design-source="file:checkout"/g) ?? []).length, 2);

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
  assert.ok(found.nodes.length <= 30);
  assert.ok(found.nodes.every(node => node.name.includes('file-49')));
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
