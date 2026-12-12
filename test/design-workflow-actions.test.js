import assert from 'node:assert/strict';
import test from 'node:test';

import { compareDesignAlternatives } from '../src/web/design-workflow-actions.js';

function designWithApproval() {
  return {
    name: 'Approved route',
    baseline: { repository: { remote: 'https://example.test/acme/checkout.git' } },
    intent: {},
    modules: [],
    changes: [],
    acceptanceChecks: [],
    bindings: { 'edge:baseline': 'edge:current' },
    referenceApprovals: {
      'edge:baseline': {
        id: 'edge:current', sourceId: 'module:checkout', targetId: 'module:storage',
        operation: 'submitOrder', bindings: [{ imported: 'saveOrder', local: 'submitOrder' }],
      },
    },
    governance: { ruleIds: [], exceptions: [] },
  };
}

test('alternative comparison reports changed approved dependency signatures', () => {
  const left = designWithApproval();
  const right = structuredClone(left);
  right.referenceApprovals['edge:baseline'].bindings[0].imported = 'storeOrder';

  const comparison = compareDesignAlternatives(left, right);
  assert.equal(comparison.identical, false);
  const approvals = comparison.sections.find(section => section.key === 'referenceApprovals');
  assert.deepEqual(approvals?.changed.map(item => ({
    id: item.id,
    approvedReferenceId: item.approvedReferenceId,
  })), [{ id: 'edge:baseline', approvedReferenceId: 'edge:current' }]);
});
