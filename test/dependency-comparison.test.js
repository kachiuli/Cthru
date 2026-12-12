import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dependencyComparisonRows,
  renderDependencyComparison,
} from '../src/web/dependency-comparison.js';

const receipt = {
  id: 'edge:receipt', sourceId: 'module:checkout', targetId: 'module:storage',
  type: 'api', operation: 'GET /receipts/:id', path: 'src/checkout.js', line: 9,
};
const order = {
  id: 'edge:order', sourceId: 'module:checkout', targetId: 'module:storage',
  type: 'api', operation: 'POST /orders', path: 'src/checkout.js', line: 4,
};
const names = id => ({
  'module:checkout': 'Checkout', 'module:storage': 'Storage',
  'proposed:order-service': 'Order Service',
})[id] ?? id;

test('one comparison model preserves an operation while redirecting its neighbor', () => {
  const design = {
    bindings: {},
    changes: [
      { id: 'preserve:receipt', kind: 'preserve', refIds: [receipt.id],
        description: 'Keep receipt retrieval direct.' },
      { id: 'redirect:order', kind: 'redirect', refIds: [order.id],
        targetId: 'proposed:order-service', preserve: 'Keep authentication checks.' },
    ],
  };
  const rows = dependencyComparisonRows([receipt, order], {
    design, titleOf: names,
    verificationResults: [
      { id: 'verify:receipt', status: 'implemented', reason: 'The direct route remains.',
        evidence: { referenceIds: [receipt.id] } },
      { id: 'verify:order', status: 'outstanding', reason: 'The service route is missing.',
        evidence: { referenceIds: [order.id] } },
    ],
  });
  assert.deepEqual(rows.map(row => [row.operation, row.status, row.proposed]), [
    ['GET /receipts/:id', 'preserved', 'Checkout → Storage'],
    ['POST /orders', 'redirected', 'Checkout → Order Service'],
  ]);
  assert.equal(rows[0].preserve, 'Keep receipt retrieval direct.');
  assert.equal(rows[0].verification.status, 'implemented');
  assert.equal(rows[1].verification.status, 'outstanding');
  assert.match(renderDependencyComparison(rows, { showVerification: true,
    actionAttributes: row => ({ 'data-ref': row.id }) }), /Keep receipt retrieval direct/);
});

test('missing plans and evidence stay explicit', () => {
  const [row] = dependencyComparisonRows([receipt], { titleOf: names,
    noDecisionLabel: 'Open Design to plan a change' });
  assert.equal(row.proposed, 'Open Design to plan a change');
  assert.equal(row.status, 'not-planned');
  assert.equal(row.verification.status, 'not-evaluated');
});

test('conflicting instructions are visible instead of choosing one', () => {
  const [row] = dependencyComparisonRows([receipt], {
    titleOf: names,
    design: { bindings: {}, changes: [
      { id: 'remove', kind: 'remove', refIds: [receipt.id] },
      { id: 'keep', kind: 'preserve', refIds: [receipt.id] },
    ] },
  });
  assert.equal(row.status, 'conflicting');
  assert.match(row.proposed, /Conflicting decisions/);
  assert.equal(row.verification.status, 'requires-review');
});

test('verification follows the design requirement when redirect evidence has no reference list', () => {
  const design = { bindings: {}, changes: [{
    id: 'redirect:order', kind: 'redirect', refIds: [order.id],
    targetId: 'proposed:order-service',
  }] };
  const [row] = dependencyComparisonRows([order], {
    design,
    titleOf: names,
    verificationResults: [{
      id: 'redirect:order', status: 'outstanding',
      reason: 'The selected dependency has not been redirected.',
      details: [{ refId: order.id, originalIds: [order.id], expectedIds: [] }],
    }],
  });
  assert.equal(row.verification.status, 'outstanding');
  assert.equal(row.verification.resultId, 'redirect:order');
  assert.equal(row.proposed, 'Checkout → Order Service');
});

test('baseline and missing-reference evidence keep removals and preserved routes inspectable', () => {
  const design = { bindings: {}, changes: [
    { id: 'remove:order', kind: 'remove', refIds: [order.id] },
    { id: 'preserve:receipt', kind: 'preserve', refIds: [receipt.id] },
  ] };
  const rows = dependencyComparisonRows([order, receipt], {
    design,
    titleOf: names,
    verificationResults: [
      { id: 'remove:order', status: 'implemented', reason: 'The original route is absent.',
        evidence: { baselineReferenceIds: [order.id] } },
      { id: 'preserve:receipt', status: 'conflicting', reason: 'The protected route is missing.',
        evidence: { missingReferenceIds: [receipt.id] } },
    ],
  });
  assert.equal(rows[0].verification.status, 'implemented');
  assert.equal(rows[1].verification.status, 'conflicting');
});

test('a reconciled current reference inherits its baseline decision without hiding missing endpoints', () => {
  const current = { ...order, id: 'edge:order-current' };
  const design = { bindings: {}, changes: [{
    id: 'redirect:order', kind: 'redirect', refIds: [order.id], targetId: 'proposed:missing-service',
  }] };
  const [row] = dependencyComparisonRows([{ selectionId: current.id, reference: current }], {
    design,
    titleOf: names,
    reconciliation: { refs: { [order.id]: { status: 'matched', id: current.id } } },
  });
  assert.equal(row.status, 'redirected');
  assert.equal(row.proposed, 'Checkout → Unresolved target');
});

test('reassigned IDs follow the matched operation, including when two IDs swap', () => {
  const newReceipt = { ...receipt, id: order.id };
  const newOrder = { ...order, id: receipt.id };
  const design = { changes: [
    { id: 'redirect', kind: 'redirect', refIds: [order.id], targetId: 'proposed:order-service' },
    { id: 'keep', kind: 'preserve', refIds: [receipt.id] },
  ] };
  const refs = {
    [order.id]: { status: 'matched', id: newOrder.id },
    [receipt.id]: { status: 'matched', id: newReceipt.id },
  };
  for (const binding of [{ reconciliation: { refs } }, { design: {
    ...design, bindings: { [order.id]: newOrder.id, [receipt.id]: newReceipt.id },
  } }]) {
    const rows = dependencyComparisonRows([newReceipt, newOrder, { reference: order, baselineSelection: true }], {
      design, ...binding, titleOf: names,
      verificationResults: [{ id: 'redirect', status: 'outstanding' }, { id: 'keep', status: 'implemented' }],
    });
    assert.deepEqual(rows.map(row => [row.status, row.verification.status]), [
      ['preserved', 'implemented'], ['redirected', 'outstanding'], ['redirected', 'outstanding'],
    ]);
  }
});

test('several unrelated verification results never collapse into one clean status', () => {
  const [row] = dependencyComparisonRows([receipt], {
    titleOf: names,
    verificationResults: [
      { id: 'check:one', status: 'implemented', evidence: { referenceIds: [receipt.id] } },
      { id: 'check:two', status: 'outstanding', evidence: { referenceIds: [receipt.id] } },
    ],
  });
  assert.equal(row.verification.status, 'requires-review');
  assert.equal(row.verification.label, 'Mixed verification');
  assert.match(row.verification.reason, /Implemented and Outstanding/);
  assert.equal(row.verification.resultId, undefined);
});

test('a conflicting reused identity does not attach a baseline plan to an unrelated current edge', () => {
  const design = { bindings: {}, changes: [{
    id: 'redirect:order', kind: 'redirect', refIds: [order.id], targetId: 'proposed:order-service',
  }] };
  const options = {
    design,
    titleOf: names,
    reconciliation: { refs: { [order.id]: { status: 'conflicting', detail: 'The ID was reused.' } } },
    verificationResults: [{ id: 'redirect:order', status: 'requires-review', reason: 'The ID was reused.' }],
  };
  const [current] = dependencyComparisonRows([{ selectionId: order.id, reference: order }], options);
  assert.equal(current.status, 'not-planned');
  assert.equal(current.verification.status, 'not-evaluated');

  const [baseline] = dependencyComparisonRows([{
    selectionId: order.id, reference: order, baselineSelection: true,
  }], options);
  assert.equal(baseline.status, 'redirected');
  assert.equal(baseline.verification.status, 'requires-review');
});
