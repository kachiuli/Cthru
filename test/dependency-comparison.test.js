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

test('Checkout sends orders through Order Service and still reads receipts directly from Storage', () => {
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

test('An operation without a plan or evidence shows that it has not been evaluated', () => {
  const [row] = dependencyComparisonRows([receipt], { titleOf: names,
    noDecisionLabel: 'Open Design to plan a change' });
  assert.equal(row.proposed, 'Open Design to plan a change');
  assert.equal(row.status, 'not-planned');
  assert.equal(row.verification.status, 'not-evaluated');
});

test('Two instructions for the same receipt route show a conflict', () => {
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

test('The order redirect shows its verification result even when the report lists no imports', () => {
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

test('A removed order route and a missing receipt route remain available for review', () => {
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

test('A renamed import keeps its planned redirect and flags a missing destination', () => {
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

test('When import IDs swap, orders still move and receipts stay direct', async t => {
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
  const decisions = {
    'The rescan matches each import to its original operation': { reconciliation: { refs } },
    'The user manually pairs the old and new imports': {
      design: { ...design, bindings: { [order.id]: newOrder.id, [receipt.id]: newReceipt.id } },
    },
  };
  for (const [scenario, binding] of Object.entries(decisions)) await t.test(scenario, () => {
    const rows = dependencyComparisonRows([newReceipt, newOrder, { reference: order, baselineSelection: true }], {
      design, ...binding, titleOf: names,
      verificationResults: [{ id: 'redirect', status: 'outstanding' }, { id: 'keep', status: 'implemented' }],
    });
    const [receiptRoute, orderRoute, baselineOrder] = rows;
    assert.equal(receiptRoute.operation, 'GET /receipts/:id');
    assert.equal(receiptRoute.current, 'Checkout → Storage');
    assert.equal(receiptRoute.proposed, receiptRoute.current);
    assert.equal(receiptRoute.status, 'preserved');
    assert.equal(receiptRoute.preserve, 'Keep this route unchanged');
    assert.equal(receiptRoute.verification.status, 'implemented');
    for (const row of [orderRoute, baselineOrder]) {
      assert.equal(row.operation, 'POST /orders');
      assert.equal(row.current, 'Checkout → Storage');
      assert.equal(row.proposed, 'Checkout → Order Service');
      assert.equal(row.status, 'redirected');
      assert.equal(row.verification.status, 'outstanding');
    }
  });
});

test('The table offers a separate plan action for each operation', () => {
  const rows = dependencyComparisonRows([order, receipt], { titleOf: names });
  const html = renderDependencyComparison(rows, {
    planAction: row => '<button data-ref="' + row.id + '">Plan this operation</button>',
  });
  assert.match(html, /<th>Operation<\/th><th>Current route<\/th><th>Proposed route<\/th>/);
  for (const ref of [order, receipt]) {
    const row = html.split('</tr>').find(tr => tr.includes(ref.operation));
    assert.ok(row.includes('data-ref="' + ref.id + '"'), ref.operation + ' should open its own plan');
  }
});

test('A passing check and an outstanding check appear as mixed results', () => {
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

test('A new operation that reuses an old ID does not inherit the old redirect', () => {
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
