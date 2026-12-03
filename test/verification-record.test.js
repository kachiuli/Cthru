import assert from 'node:assert/strict';
import test from 'node:test';

import {
  appendVerificationRecord,
  verificationRecordApplies,
  verificationRecordIsStale,
} from '../src/verification-record.js';

const files = Array.from({ length: 4_139 }, (_, index) => `file:${index}`);
const context = (stateRevision = 'state:one') => ({
  repositoryId: 'repository:fixture',
  snapshotRevision: 'snapshot:one',
  stateRevision,
  fileIds: new Set(files),
  ruleIds: new Set(['repo-tests']),
  resolveNodeFileIds: (nodeId) =>
    nodeId === 'repository' ? files : nodeId === 'group:small' ? files.slice(0, 2) : null,
});

const repositoryRun = {
  schemaVersion: 1,
  id: 'verification:unit-tests-2026-12-02',
  repositoryId: 'repository:fixture',
  snapshotRevision: 'snapshot:one',
  stateRevision: 'state:one',
  command: 'npm test',
  status: 'passed',
  scope: { nodeId: 'repository', ruleIds: ['repo-tests'], label: 'Whole repository' },
  counts: { total: 10, passed: 9, failed: 0, skipped: 1, todo: 0 },
  summary: 'Recorded externally; the command was not run by Cthru.',
};

test('compact repository records cover large inventories and retries are idempotent', () => {
  const first = appendVerificationRecord([], repositoryRun, context(), '2026-12-02T10:00:00.000Z');
  assert.equal(first.changed, true);
  assert.equal(first.record.scope.kind, 'repository');
  assert.deepEqual(first.record.scope.fileIds, []);
  assert.equal(Object.isFrozen(first.record), true);
  assert.equal(Object.isFrozen(first.record.scope), true);
  assert.equal(verificationRecordApplies(first.record, new Set(['file:4138'])), true);
  assert.equal(verificationRecordIsStale(first.record, 'snapshot:one'), false);
  assert.equal(verificationRecordIsStale(first.record, 'snapshot:two'), true);

  const retry = appendVerificationRecord(
    first.runs,
    repositoryRun,
    context('state:changed-after-first-save'),
    '2026-12-02T10:05:00.000Z'
  );
  assert.equal(retry.changed, false);
  assert.equal(retry.record, first.record);
  assert.equal(retry.runs, first.runs);
});

test('recorded CI provenance survives a retry and validates the supplied link and commit', () => {
  const add = (fields, existing = []) => appendVerificationRecord(existing, { ...repositoryRun, ...fields }, context(), '2026-12-02T10:00:00.000Z');
  const fields = { sourceUrl: 'https://ci.example.test/runs/7', sourceCommit: 'a'.repeat(40) };
  const first = add(fields);
  assert.equal(first.record.sourceUrl, fields.sourceUrl);
  assert.equal(first.record.sourceCommit, fields.sourceCommit);
  assert.equal(add(fields, first.runs).changed, false);
  assert.throws(() => add({ sourceUrl: 'javascript:void(0)' }), /sourceUrl/);
  assert.throws(() => add({ sourceCommit: 'main' }), /sourceCommit/);
});

test('scoped records snapshot group membership and reject identity or ID conflicts', () => {
  const scoped = {
    ...repositoryRun,
    id: 'verification:small-group',
    scope: { nodeId: 'group:small', fileIds: ['file:1', 'file:0'] },
  };
  const saved = appendVerificationRecord([], scoped, context(), '2026-12-02T10:00:00.000Z');
  assert.deepEqual(saved.record.scope.fileIds, ['file:0', 'file:1']);
  assert.equal(verificationRecordApplies(saved.record, new Set(['file:2'])), false);
  assert.equal(verificationRecordApplies(saved.record, new Set(['file:1'])), true);
  assert.throws(
    () => appendVerificationRecord(saved.runs, { ...scoped, status: 'failed' }, context(), '2026-12-02T10:01:00.000Z'),
    (error) => error.code === 'VERIFICATION_ID_CONFLICT' && error.status === 409
  );
  assert.throws(
    () => appendVerificationRecord([], { ...scoped, snapshotRevision: 'snapshot:old' }, context(), '2026-12-02T10:01:00.000Z'),
    (error) => error.code === 'SNAPSHOT_STALE'
  );
  assert.throws(
    () =>
      appendVerificationRecord(
        [],
        { ...scoped, repositoryId: 'repository:other' },
        context(),
        '2026-12-02T10:01:00.000Z'
      ),
    (error) => error.code === 'REPOSITORY_MISMATCH'
  );
  assert.throws(
    () =>
      appendVerificationRecord(
        [],
        { ...scoped, scope: { fileIds: ['file:missing'] } },
        context(),
        '2026-12-02T10:01:00.000Z'
      ),
    /unknown file ID/
  );
  assert.throws(
    () =>
      appendVerificationRecord(
        [],
        { ...scoped, scope: { nodeId: 'group:small', fileIds: ['file:0'] } },
        context(),
        '2026-12-02T10:01:00.000Z'
      ),
    /exactly match/
  );
  assert.throws(
    () =>
      appendVerificationRecord(
        [],
        { ...scoped, exitCode: 1 },
        context(),
        '2026-12-02T10:01:00.000Z'
      ),
    /passed result cannot report/
  );
  assert.throws(
    () =>
      appendVerificationRecord(
        [],
        {
          ...scoped,
          counts: { total: 1, passed: 0, failed: 1, skipped: 0, todo: 0 },
        },
        context(),
        '2026-12-02T10:01:00.000Z'
      ),
    /passed result cannot report/
  );
});
