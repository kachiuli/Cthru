import assert from 'node:assert/strict';
import test from 'node:test';

import {
  executionEvidenceLabel,
  leadingAcceptanceFailure,
  newerConflictingEvidence,
  orderedExecutionEvidence,
} from '../src/web/verification-presentation.js';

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
