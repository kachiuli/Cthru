import assert from 'node:assert/strict';
import test from 'node:test';

import {
  executionEvidenceLabel,
  executionPage,
  leadingAcceptanceFailure,
  newerConflictingEvidence,
  orderedExecutionEvidence,
} from '../src/design/verification-presentation.js';

test('evidence pages continue through one large run and into history without repeated choices', () => {
  const testCases = Array.from({ length: 80 }, (_, i) => ({
    id: 'case:' + i, title: 'Retrieve receipt ' + i, status: 'passed', fileId: 'file:check',
  }));
  const runs = [run('old', { stale: true }), run('checkout', { testCases })];
  const choices = [];
  for (const offset of [0, 40, 80]) {
    const page = executionPage(runs, '', offset);
    assert.equal(page.total, 82);
    for (const item of page.items) {
      if (item.includeExecution) choices.push(item.id);
      choices.push(...item.testCases.map(c => c.id));
    }
  }
  assert.deepEqual(choices, ['checkout', ...testCases.map(c => c.id), 'old']);
  const result = executionPage(runs, 'RECEIPT 79');
  assert.equal(result.total, 1);
  assert.equal(result.items[0].includeExecution, false);
  assert.equal(result.items[0].testCases[0].id, 'case:79');
  assert.throws(() => executionPage(runs, '', -1), /Invalid/);
  assert.throws(() => executionPage(runs, 'x'.repeat(501)), /Invalid/);
});

const run = (id, overrides = {}) => ({
  id,
  command: 'node check.mjs',
  status: 'passed',
  scope: 'repository',
  completedAt: '2026-12-11T20:00:00Z',
  ...overrides,
});

test('evidence choices put current failures before current passes and history last', () => {
  const ordered = orderedExecutionEvidence({ executions: [
    run('old-pass', { stale: true, completedAt: '2026-12-11T22:00:00Z' }),
    run('current-pass', { completedAt: '2026-12-11T21:00:00Z' }),
    run('current-failure', { status: 'failed', completedAt: '2026-12-11T19:00:00Z' }),
  ] });
  assert.deepEqual(ordered.map(item => item.id), ['current-failure', 'current-pass', 'old-pass']);
});

test('evidence labels state freshness, status, scope and date', () => {
  const label = executionEvidenceLabel(run('old', {
    stale: true,
    scope: { kind: 'files', label: 'Receipt module' },
  }), { title: 'receipt lookup', status: 'failed' });
  assert.match(label, /receipt lookup · Failed · older evidence · Receipt module/);
  assert.match(label, /2026/);
});

test('the first verification answer carries the required failure summary and rerun command', () => {
  const lead = leadingAcceptanceFailure({ acceptanceChecks: [{
    level: 'required',
    status: 'conflicting',
    title: 'Receipt behavior',
    requirementId: 'change:keep-receipt',
    reason: 'The named case failed.',
    testCase: {
      title: 'receipt lookup',
      expected: 'The saved order object.',
      observed: 'Only the numeric total.',
      assertion: 'assert.deepEqual(receipt, savedOrder)',
    },
    execution: {
      summary: 'Expected the saved order and received only its total.',
      command: 'node check.mjs',
    },
  }] });
  assert.deepEqual(lead, {
    title: 'Receipt lookup failed',
    requirementId: 'change:keep-receipt',
    reason: 'The named case failed.',
    summary: 'Expected the saved order and received only its total.',
    command: 'node check.mjs',
    expected: 'The saved order object.',
    observed: 'Only the numeric total.',
    assertion: 'assert.deepEqual(receipt, savedOrder)',
  });
});

test('the first verification answer uses a superseding failed case', () => {
  const lead = leadingAcceptanceFailure({ acceptanceChecks: [{
    level: 'required',
    status: 'requires-review',
    title: 'Receipt behavior',
    requirementId: 'change:keep-receipt',
    reason: 'Newer receipt evidence failed.',
    execution: { command: 'node old-pass.mjs', status: 'passed' },
    conflictingExecution: {
      id: 'verification:new',
      command: 'node receipt.test.mjs',
      status: 'failed',
      summary: 'Receipt retrieval changed.',
    },
    conflictingTestCase: {
      id: 'case:receipt',
      title: 'receipt lookup',
      status: 'failed',
      expected: 'Direct storage lookup.',
      observed: 'Order service lookup.',
    },
  }] });
  assert.equal(lead.command, 'node receipt.test.mjs');
  assert.equal(lead.summary, 'Receipt retrieval changed.');
  assert.equal(lead.expected, 'Direct storage lookup.');
  assert.equal(lead.observed, 'Order service lookup.');
});

test('a pinned old pass warns when a current run reports the same case failing', () => {
  const warning = newerConflictingEvidence({
    execution: { id: 'old', stale: true, completedAt: '2026-12-10T20:00:00Z' },
    testCase: { title: 'receipt lookup' },
  }, [
    run('old', { stale: true, testCases: [{ title: 'receipt lookup', status: 'passed' }] }),
    run('new', { status: 'failed', command: 'node check.mjs --current',
      testCases: [{ title: 'receipt lookup', status: 'failed' }] }),
  ]);
  assert.match(warning, /Newer conflicting evidence.*node check\.mjs --current/);
});

test('current conflicting evidence is not called newer without later timestamps', () => {
  const warning = newerConflictingEvidence({
    execution: { id: 'old', stale: true, completedAt: '2026-12-12T20:00:00Z' },
    testCase: { title: 'receipt lookup' },
  }, [run('current', {
    status: 'failed', completedAt: '2026-12-11T20:00:00Z',
    testCases: [{ title: 'receipt lookup', status: 'failed' }],
  })]);
  assert.match(warning, /^Current conflicting evidence/);
  assert.doesNotMatch(warning, /Newer/);
});

test('same-title cases with distinct stable IDs do not create a false conflict', () => {
  const warning = newerConflictingEvidence({
    execution: { id: 'old', stale: true },
    testCase: { id: 'case:receipt-web', title: 'receipt lookup' },
  }, [run('new', {
    status: 'failed',
    testCases: [{ id: 'case:receipt-api', title: 'receipt lookup', status: 'failed' }],
  })]);
  assert.equal(warning, '');
});
