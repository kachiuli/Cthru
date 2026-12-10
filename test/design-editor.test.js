import assert from 'node:assert/strict';
import test from 'node:test';

import { newDesign, captureBaseline, validateDesign } from '../src/design/document.js';
import { bundleDesignEdges, designEditorModel, designProjection } from '../src/web/design-editor.js';

const checkout = { id: 'module:checkout', name: 'Checkout', kind: 'component', fileIds: ['file:checkout'] };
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
  assert.equal(bundle.operation, '2 operations');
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
