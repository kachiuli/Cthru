import assert from 'node:assert/strict';
import test from 'node:test';

import { newerConflictingEvidence } from '../src/design/verification-presentation.js';
import { acceptanceCheckResults, describeAcceptanceResult } from '../src/design/acceptance.js';

const check = {
  id: 'acceptance:receipt',
  requirementId: 'change:receipt',
  requirementFingerprint: 'sha256:requirement',
  title: 'Receipt lookup still works',
  level: 'required',
  executionId: 'verification:receipt',
};
const requirements = new Map([['change:receipt', 'sha256:requirement']]);
const catalog = execution => ({ snapshotRevision: 'snapshot:current', executions: [execution] });
const execution = overrides => ({
  id: 'verification:receipt',
  snapshotRevision: 'snapshot:current',
  status: 'passed',
  command: 'node check.mjs',
  ...overrides,
});

test('a whole-run acceptance check requires an explicit passing test when totals are recorded', () => {
  const status = counts => acceptanceCheckResults(
    { acceptanceChecks: [{ ...check, evidenceKind:'command' }] },
    catalog(execution({ counts })),
    requirements,
  )[0];

  assert.equal(status({ total: 0, passed: 0, failed: 0, skipped: 0, todo: 0 }).status, 'requires-review');
  assert.match(status({ total: 4, passed: 0, failed: 0, skipped: 4, todo: 0 }).reason, /no passing tests/i);
  assert.match(status({ total: 2, passed: 0, failed: 0, skipped: 0, todo: 2 }).reason, /skipped or pending/i);
  assert.equal(status({ total: 1, passed: 1, failed: 0, skipped: 0, todo: 0 }).status, 'implemented');
});

test('An old receipt pass stays pinned and identifies the current failing case', () => {
  const receipt = { id: 'case:receipt', title: 'Read receipt', status: 'passed' };
  const prior = execution({ stale: true, testCases: [receipt] });
  const [result] = acceptanceCheckResults({
    acceptanceChecks: [{ ...check, testCaseId: receipt.id }],
  }, catalog(prior), requirements);
  assert.equal(result.execution.id, prior.id);
  assert.equal(result.status, 'requires-review');
  const current = execution({ id: 'new', status: 'failed', testCases: [{ ...receipt, status: 'failed' }] });
  assert.match(newerConflictingEvidence(result, [prior, current]), /conflicting evidence.*node check.mjs/);
});

test('a later failing command questions a whole-run pass only when the covered scope matches', () => {
  const scope = { kind: 'files', fileIds: ['file:checkout', 'file:receipt'], ruleIds: [] };
  const earlier = execution({ scope, completedAt: '2026-12-10T20:00:00Z' });
  const later = execution({ id: 'verification:later', completedAt: '2026-12-11T20:00:00Z', status: 'failed' });
  const outcome = overrides => acceptanceCheckResults({ acceptanceChecks: [{ ...check, evidenceKind:'command' }] }, {
    snapshotRevision: earlier.snapshotRevision, executions: [earlier, { ...later, scope, ...overrides }],
  }, requirements)[0];
  const conflict = outcome({ scope: { ...scope, fileIds: [...scope.fileIds].reverse() } });
  assert.equal(conflict.status, 'requires-review');
  assert.equal(conflict.execution.id, earlier.id);
  assert.match(conflict.reason, /Newer conflicting evidence.*verification:later/);
  assert.equal(outcome({ command: 'node another.mjs' }).status, 'implemented');
  assert.equal(outcome({ scope: { ...scope, fileIds: ['file:elsewhere'] } }).status, 'implemented');
  assert.equal(outcome({ scope: { ...scope, ruleIds: ['unrelated'] } }).status, 'implemented');
  assert.equal(outcome({ snapshotRevision: 'snapshot:older' }).status, 'implemented');
});

test('a successful command without test totals remains usable as explicit command evidence', () => {
  const [result] = acceptanceCheckResults(
    { acceptanceChecks: [{ ...check, evidenceKind: 'command' }] },
    catalog(execution({ summary: 'The explicit receipt probe returned the saved order.' })),
    requirements,
  );
  assert.equal(result.status, 'implemented');
});

test('older whole-run links need review before a command can establish acceptance', () => {
  const [result] = acceptanceCheckResults({acceptanceChecks:[check]},
    catalog(execution({command:'npm run lint'})), requirements);
  assert.equal(result.status,'requires-review');
});

test('a successful general command does not certify required behavior', () => {
  const [result] = acceptanceCheckResults(
    { acceptanceChecks: [{ ...check, evidenceKind: 'behavior' }] },
    catalog(execution({ command: 'npm run lint', summary: 'Lint completed.' })),
    requirements,
  );
  assert.equal(result.status, 'requires-review');
  assert.match(result.reason, /named passing case/i);
});

test('a newer failed case supplies the follow-up evidence instead of the old passing command', () => {
  const oldCase = { id: 'case:receipt', title: 'receipt retrieval', status: 'passed', fileId: 'file:check' };
  const oldRun = execution({
    completedAt: '2026-12-10T20:00:00Z',
    command: 'node old-pass.mjs',
    testCases: [oldCase],
  });
  const newCase = {
    ...oldCase,
    status: 'failed',
    expected: 'Direct receipt retrieval.',
    observed: 'Receipt retrieval used the order service.',
    assertion: 'assert.equal(receipt.route, storage)',
  };
  const newRun = execution({
    id: 'verification:new-failure',
    completedAt: '2026-12-11T20:00:00Z',
    command: 'node receipt.test.mjs',
    status: 'failed',
    summary: 'Receipt retrieval changed.',
    testCases: [newCase],
  });
  const [result] = acceptanceCheckResults(
    { acceptanceChecks: [{ ...check, evidenceKind: 'behavior', testCaseId: oldCase.id }] },
    { snapshotRevision: oldRun.snapshotRevision, executions: [oldRun, newRun] },
    requirements,
  );
  assert.equal(result.status, 'requires-review');
  assert.equal(result.conflictingExecution?.id, newRun.id);
  assert.equal(result.conflictingTestCase?.id, newCase.id);
  const text = describeAcceptanceResult(result);
  assert.match(text, /Receipt retrieval changed/);
  assert.match(text, /Direct receipt retrieval/);
  assert.match(text, /node receipt\.test\.mjs/);
  assert.doesNotMatch(text, /node old-pass\.mjs/);
});

test('follow-up text carries the imported summary, exact test source and rerun command', () => {
  const linked = { ...check, testCaseId: 'case:receipt' };
  const [result] = acceptanceCheckResults(
    { acceptanceChecks: [linked] },
    catalog(execution({
      status: 'failed',
      summary: 'Expected the saved order and received only its total.',
      testCases: [{
        id: 'case:receipt', title: 'receipt retrieval', status: 'failed',
        fileId: 'file:check', startLine: 8, endLine: 12,
        expected: 'The saved order object.',
        observed: 'Only the numeric total.',
        assertion: 'assert.deepEqual(receipt, savedOrder)',
      }],
    })),
    requirements,
  );
  const text = describeAcceptanceResult(result);
  assert.match(text, /Recorded result: “Expected the saved order and received only its total.”/);
  assert.match(text, /Expected outcome: “The saved order object.”/);
  assert.match(text, /Observed outcome: “Only the numeric total.”/);
  assert.match(text, /Reported assertion: “assert\.deepEqual\(receipt, savedOrder\)”/);
  assert.match(text, /Test source: file:check:8–12/);
  assert.match(text, /Rerun: node check.mjs/);
  assert.match(text, /Reference: acceptance:receipt · case:receipt · verification:receipt/);
  assert.doesNotMatch(text, /is failed/);
});
