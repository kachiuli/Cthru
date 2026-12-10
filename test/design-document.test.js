import assert from 'node:assert/strict';
import test from 'node:test';

import {
  captureBaseline,
  DesignDocumentError,
  MAX_DESIGN_BYTES,
  newDesign,
  reconcileDesign,
  validateDesign,
} from '../src/design/document.js';

const catalog = {
  repository: { name: 'shop', remote: 'github.com/example/shop', anchor: 'sha256:shop', localId: 'local:shop' },
  snapshotRevision: 'sha256:one',
  nodes: [
    { id: 'component:checkout', kind: 'component', name: 'Checkout', path: 'src/checkout', hash: 'sha256:checkout' },
    { id: 'component:storage', kind: 'component', name: 'Storage', path: 'src/storage', hash: 'sha256:storage' },
  ],
  refs: [
    { id: 'edge:submit', sourceId: 'component:checkout', targetId: 'component:storage', type: 'call', operation: 'submitOrder', bindings: ['submitOrder'] },
    { id: 'edge:receipt', sourceId: 'component:checkout', targetId: 'component:storage', type: 'call', operation: 'getReceipt', bindings: ['getReceipt'] },
  ],
};

test('unfinished portable designs round-trip without losing open endpoints, notes, or layout', () => {
  const design = newDesign(catalog, 'Order service draft');
  assert.equal(design.baseline.repository.localId, 'local:shop');
  design.intent.objective = 'Route order submission through an order service.';
  design.intent.preserve = 'Receipt retrieval remains direct.';
  design.modules.push({
    id: 'proposed:order-service', name: 'Order Service',
    responsibility: 'Accept and coordinate order submission.', notes: 'Storage contract remains open.',
  });
  design.changes.push({
    id: 'change:redirect-submit', kind: 'redirect', sourceId: 'component:checkout',
    targetId: 'proposed:order-service', refIds: ['edge:submit'], description: 'Redirect only submission.',
  }, {
    id: 'change:incomplete-storage-hop', kind: 'add', sourceId: 'proposed:order-service',
    targetId: null, refIds: [], type: 'call', description: 'Destination still under investigation.',
  });
  design.layout.positions['proposed:order-service'] = { x: 380, y: 140 };
  captureBaseline(design, catalog, ['edge:submit', 'edge:receipt']);

  const reopened = validateDesign(JSON.parse(JSON.stringify(design)));
  assert.equal(reopened.changes[1].targetId, null);
  assert.equal(reopened.modules[0].notes, 'Storage contract remains open.');
  assert.deepEqual(reopened.layout.positions['proposed:order-service'], { x: 380, y: 140 });
  assert.deepEqual(Object.keys(reopened.baseline.refs).sort(), ['edge:receipt', 'edge:submit']);
  assert.deepEqual(reopened.baseline.refs['edge:submit'].bindings, ['submitOrder']);
});

test('capture keeps selected imports distinct when they share endpoints', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['edge:submit']);
  assert.deepEqual(Object.keys(design.baseline.refs), ['edge:submit']);
  assert.deepEqual(design.baseline.refs['edge:submit'].bindings, ['submitOrder']);
  assert.ok(design.baseline.nodes['component:checkout']);
  assert.ok(design.baseline.nodes['component:storage']);
});

test('capturing more context preserves the original baseline and rejects a reused reference identity', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['edge:submit']);
  const original = structuredClone(design.baseline);
  const changedCatalog = {
    ...catalog,
    snapshotRevision: 'sha256:two',
    nodes: catalog.nodes.map(node => node.id === 'component:checkout'
      ? { ...node, hash: 'sha256:changed-checkout' }
      : node),
  };
  captureBaseline(design, changedCatalog, ['component:checkout']);
  assert.deepEqual(design.baseline, original);

  changedCatalog.refs = [{ ...catalog.refs[0], bindings: ['readReceipt'] }];
  assert.throws(
    () => captureBaseline(design, changedCatalog, ['edge:submit']),
    /different dependency details/
  );
  assert.deepEqual(design.baseline, original);
});

test('validation rejects unknown fields, unsafe keys, malformed drafts, and oversized files', () => {
  const design = newDesign(catalog);
  assert.throws(() => validateDesign({ ...design, surprise: true }), DesignDocumentError);
  const unsafe = JSON.parse(JSON.stringify(design));
  unsafe.baseline.nodes = JSON.parse('{"__proto__":{"id":"__proto__","kind":"file","name":"bad"}}');
  assert.throws(() => validateDesign(unsafe), /unsafe/);
  const invalid = JSON.parse(JSON.stringify(design));
  invalid.modules.push({ id: 'module:wrong', name: 'Wrong prefix' });
  assert.throws(() => validateDesign(invalid), /must start with proposed:/);
  const absolute = JSON.parse(JSON.stringify(design));
  absolute.modules.push({ id: 'proposed:absolute', name: 'Absolute', path: 'C:\\secret\\module' });
  assert.throws(() => validateDesign(absolute), /repository-relative POSIX path/);
  const credentialed = JSON.parse(JSON.stringify(design));
  credentialed.baseline.repository.remote = 'https://user:secret@example.test/private/repo.git';
  assert.throws(() => validateDesign(credentialed), /credential-free repository remote/);
  const duplicateRule = JSON.parse(JSON.stringify(design));
  duplicateRule.governance.ruleIds = ['layers', 'layers'];
  assert.throws(() => validateDesign(duplicateRule), /duplicate IDs/);
  const huge = JSON.parse(JSON.stringify(design));
  huge.intent.notes = 'x'.repeat(MAX_DESIGN_BYTES);
  assert.throws(() => validateDesign(huge), /larger than 2 MiB/);
});

test('reconciliation is conservative across moved, ambiguous, missing, and changed references', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['component:checkout', 'edge:submit', 'edge:receipt']);
  const current = {
    repository: catalog.repository,
    snapshotRevision: 'sha256:two',
    nodes: [
      { id: 'component:moved-checkout', kind: 'component', name: 'Checkout', path: 'apps/checkout', hash: 'sha256:checkout' },
      { id: 'component:other-checkout', kind: 'component', name: 'Checkout', path: 'legacy/checkout', hash: 'sha256:other' },
      catalog.nodes[1],
    ],
    refs: [
      { id: 'edge:submit', sourceId: 'component:moved-checkout', targetId: 'component:storage',
        type: 'call', operation: 'getReceipt', bindings: ['getReceipt'] },
    ],
  };
  const result = reconcileDesign(design, current);
  assert.equal(result.compatible, true);
  assert.deepEqual(result.nodes['component:checkout'], {
    status: 'matched', id: 'component:moved-checkout', detail: 'Content identity matched at a new location.',
  });
  assert.equal(result.refs['edge:submit'].status, 'missing-reference');
  assert.deepEqual(result.refs['edge:receipt'], {
    status: 'matched', id: 'edge:submit', detail: 'Call operation “getReceipt” matched at a new record ID using its route and identifying evidence.',
  });
  assert.equal(result.snapshotChanged, true);

  const conflict = structuredClone(current);
  conflict.refs[0].operation = 'chargeCard';
  conflict.refs[0].bindings = ['chargeCard'];
  assert.equal(reconcileDesign(design, conflict).refs['edge:submit'].status, 'conflicting');

  design.baseline.nodes['component:checkout'].hash = undefined;
  const ambiguous = reconcileDesign(design, current);
  assert.equal(ambiguous.nodes['component:checkout'].status, 'requires-review');
});

test('reconciliation does not confuse a removed import with a distinct sibling that reused its ordinal', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['edge:submit', 'edge:receipt']);
  const currentReceipt = { ...catalog.refs[1], id: 'edge:submit' };
  const result = reconcileDesign(design, {
    ...catalog,
    snapshotRevision: 'sha256:two',
    refs: [currentReceipt],
  });
  assert.deepEqual(result.refs['edge:submit'], {
    status: 'missing-reference',
    detail: 'The original dependency reference is absent; its ID was reused by a distinct captured reference.',
  });
  assert.deepEqual(result.refs['edge:receipt'], {
    status: 'matched', id: 'edge:submit', detail: 'Call operation “getReceipt” matched at a new record ID using its route and identifying evidence.',
  });
});

test('repository mismatch is reported without discarding the editable design', () => {
  const design = newDesign(catalog);
  const result = reconcileDesign(design, {
    ...catalog,
    repository: { name: 'other', remote: 'github.com/example/other', anchor: 'sha256:other' },
  });
  assert.equal(result.compatible, false);
  assert.match(result.warnings[0], /remote differs/);
  assert.equal(reconcileDesign(design, {
    ...catalog,
    repository: { name: 'other', remote: 'github.com/example/other', anchor: 'sha256:other' },
  }, {confirmRepository:true}).compatible, false);
  assert.equal(design.name, 'Untitled architecture design');
});

test('same-name repositories without a remote or manifest anchor require review', () => {
  const design = newDesign({ repository: { name: 'fixture' }, snapshotRevision: 'sha256:one' });
  const result = reconcileDesign(design, {
    repository: { name: 'fixture' }, snapshotRevision: 'sha256:two', nodes: [], refs: [],
  });
  assert.equal(result.compatible, false);
  assert.match(result.repository.detail, /no portable identity/);
});

test('matching package layouts do not prove that different source repositories are compatible', () => {
  const anchor = 'sha256:' + 'a'.repeat(64);
  const design = newDesign({
    repository: { name: 'web-app', anchor, anchorKind: 'package-layout' },
    snapshotRevision: 'sha256:old',
  });
  design.baseline.nodes['file:src%2Fapp.js'] = {
    id: 'file:src%2Fapp.js', kind: 'file', name: 'app.js', path: 'src/app.js', hash: 'sha256:old-source',
  };
  const result = reconcileDesign(design, {
    repository: { name: 'web-app', anchor, anchorKind: 'package-layout' },
    snapshotRevision: 'sha256:new',
    nodes: [{
      id: 'file:src%2Fapp.js', kind: 'file', name: 'app.js', path: 'src/app.js', hash: 'sha256:unrelated-source',
    }],
    refs: [],
  });
  assert.equal(result.compatible, false);
  assert.match(result.repository.detail, /package layout.*cannot prove repository identity.*confirm/i);
});

test('an exact local checkout identity allows a changed bare checkout', () => {
  const anchor = 'sha256:' + 'b'.repeat(64);
  const design = newDesign({
    repository: { name: 'checkout', anchor, anchorKind: 'package-layout', localId:'local:checkout' },
    snapshotRevision: 'sha256:old',
  });
  const result = reconcileDesign(design, {
    repository: { name: 'checkout', anchor, anchorKind: 'package-layout', localId:'local:checkout' },
    snapshotRevision: 'sha256:new', refs: [], nodes: [],
  });
  assert.equal(result.compatible, true);
  assert.match(result.repository.detail, /exact local checkout/i);
});

test('a portable package-layout match can be explicitly confirmed for one comparison', () => {
  const anchor = 'sha256:' + 'c'.repeat(64);
  const design = newDesign({ repository:{name:'checkout',anchor,anchorKind:'package-layout'}, snapshotRevision:'old' });
  const current = {repository:{name:'checkout',anchor,anchorKind:'package-layout'},snapshotRevision:'new',nodes:[],refs:[]};
  assert.equal(reconcileDesign(design, current).compatible, false);
  assert.equal(reconcileDesign(design, current).repository.confirmable, true);
  const confirmed = reconcileDesign(design, current, {confirmRepository:true});
  assert.equal(confirmed.compatible, true);
  assert.equal(confirmed.repository.confirmed, true);
  assert.match(confirmed.repository.detail, /explicitly confirmed/i);
});

test('semantic relationships without an operation do not match a different contract on the same route', () => {
  const saved = {
    id: 'relationship:submit', sourceId: 'component:checkout', targetId: 'component:storage', type: 'api',
    description: 'Submits an order.', inputs: ['Order'], outputs: ['Confirmation'],
    evidence: [{fileId:'file:checkout',startLine:4,endLine:7}],
  };
  const relationshipCatalog = {
    ...catalog,
    refs: [saved],
  };
  const design = newDesign(relationshipCatalog);
  captureBaseline(design, relationshipCatalog, [saved.id]);
  const result = reconcileDesign(design, {
    ...relationshipCatalog,
    snapshotRevision: 'sha256:two',
    refs: [{
      id: 'relationship:receipt', sourceId: saved.sourceId, targetId: saved.targetId, type: 'api',
      description: 'Reads a receipt.', inputs: ['Receipt id'], outputs: ['Receipt'],
      evidence: [{fileId:'file:checkout',startLine:9,endLine:12}],
    }],
  });
  assert.equal(result.refs[saved.id].status, 'requires-review');
  assert.match(result.refs[saved.id].detail, /same Checkout.*Storage route|same route/i);

  const refreshed = reconcileDesign(design, {
    ...relationshipCatalog,
    snapshotRevision: 'sha256:three',
    refs: [{ ...saved, id:'relationship:refreshed-submit' }],
  });
  assert.equal(refreshed.refs[saved.id].status, 'matched');
  assert.match(refreshed.refs[saved.id].detail, /Submits an order.*identifying evidence/i);
});

test('a bare repository is compatible at its exact source fingerprint', () => {
  const design = newDesign({ repository: { name: 'fixture' }, snapshotRevision: 'sha256:one' });
  const result = reconcileDesign(design, {
    repository: { name: 'renamed-checkout' }, snapshotRevision: 'sha256:one', nodes: [], refs: [],
  });
  assert.equal(result.compatible, true);
  assert.match(result.repository.detail, /Exact repository snapshot/);
});

test('manual bindings resolve missing node and dependency identities', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['component:checkout', 'edge:submit']);
  design.bindings['component:checkout'] = 'component:new-checkout';
  design.bindings['edge:submit'] = 'edge:new-submit';
  const result = reconcileDesign(design, {
    repository: catalog.repository, snapshotRevision: 'sha256:two',
    nodes: [
      { id: 'component:new-checkout', kind: 'component', name: 'New checkout', path: 'apps/new-checkout' },
      catalog.nodes[1],
    ],
    refs: [{ id: 'edge:new-submit', sourceId: 'component:new-checkout', targetId: 'component:storage', type: 'call', operation: 'createOrder' }],
  });
  assert.deepEqual(result.nodes['component:checkout'], {
    status: 'matched', id: 'component:new-checkout', detail: 'Matched by saved manual binding.',
  });
  assert.deepEqual(result.refs['edge:submit'], {
    status: 'matched', id: 'edge:new-submit', detail: 'Matched by saved manual binding.',
  });
});

test('agent assessments require an outcome, requirement and exact source citation', () => {
  const design = newDesign(catalog);
  design.agentResults.push({
    id: 'assessment:responsibility', kind: 'assessment', outcome: 'inconclusive',
    requirementId: 'change:responsibility',
    text: 'The structural scan cannot establish responsibility transfer.', designRevision: 1,
    snapshotRevision: 'sha256:one', createdAt: new Date().toISOString(),
    evidence: [{ fileId: 'file:checkout.ts', startLine: 1, endLine: 8 }],
  });
  assert.equal(validateDesign(design).agentResults[0].outcome, 'inconclusive');
  design.agentResults[0].kind = 'prompt';
  assert.throws(() => validateDesign(design), /only valid for an assessment/);

  design.agentResults[0].kind = 'assessment';
  design.agentResults[0].evidence = [];
  assert.throws(() => validateDesign(design), /source citation/);
});
