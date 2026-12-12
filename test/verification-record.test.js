import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

import {
  appendVerificationRecord,
  verificationRecordApplies,
  verificationRecordIsStale,
  verificationRecordIsStaleForRules,
  verificationRecordValidity,
} from '../src/verification-record.js';

const files = Array.from({ length: 4_139 }, (_, index) => `file:${index}`);
const membershipFingerprint = fileIds => 'sha256:' +
  createHash('sha256').update(JSON.stringify([...new Set(fileIds)].sort())).digest('hex');
const context = (stateRevision = 'state:one') => ({
  repositoryId: 'repository:fixture',
  snapshotRevision: 'snapshot:one',
  stateRevision,
  fileIds: new Set(files),
  filePaths: new Map(files.map((id, index) => [id, index === 0 ? 'app.test.js' : `source-${index}.js`])),
  fileLineCounts: new Map([['file:0', 30]]),
  ruleIds: new Set(['repo-tests']),
  ruleFingerprints: new Map([['repo-tests', 'sha256:rule-one']]),
  resolveEvidenceLink: (id) => id === 'evidence:returns-value' ? {
    id,
    kind: 'test-assertion',
    nodeId: 'group:small',
    testCase: 'returns the value',
    assertionRef: { fileId: 'file:0', startLine: 4, endLine: 8 },
    stale: false,
  } : null,
  resolveNodeFileIds: (nodeId) =>
    nodeId === 'repository' ? files
      : nodeId === 'group:small' ? files.slice(0, 2)
        : nodeId === 'group:large' ? files.slice(0, 630) : null,
  fingerprintFileIds: membershipFingerprint,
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
  assert.deepEqual(first.record.scope.ruleFingerprints, { 'repo-tests': 'sha256:rule-one' });
  assert.equal(
    verificationRecordIsStale(first.record, 'snapshot:one', new Map([['repo-tests', 'sha256:rule-one']])),
    false
  );
  assert.equal(
    verificationRecordIsStale(first.record, 'snapshot:one', new Map([['repo-tests', 'sha256:rule-two']])),
    true
  );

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

test('older rule-linked records without fingerprints remain readable but need review', () => {
  const legacy = {
    ...repositoryRun,
    scope: { kind: 'repository', fileIds: [], ruleIds: ['repo-tests'] },
  };
  assert.equal(verificationRecordIsStale(legacy, 'snapshot:one'), false);
  assert.equal(
    verificationRecordIsStale(legacy, 'snapshot:one', new Map([['repo-tests', 'sha256:rule-one']])),
    true
  );
});

test('an identical retry returns a legacy record without recertifying its rule version', () => {
  const saved = appendVerificationRecord(
    [], repositoryRun, context(), '2026-12-02T10:00:00.000Z'
  );
  const { ruleFingerprints, ...legacyScope } = saved.record.scope;
  const legacy = Object.freeze({ ...saved.record, scope: Object.freeze(legacyScope) });
  const changedRules = {
    ...context('state:after-rule-change'),
    ruleFingerprints: new Map([['repo-tests', 'sha256:rule-two']]),
  };

  const retry = appendVerificationRecord(
    Object.freeze([legacy]),
    repositoryRun,
    changedRules,
    '2026-12-02T10:05:00.000Z'
  );

  assert.equal(retry.changed, false);
  assert.equal(retry.record, legacy);
  assert.equal(retry.runs[0], legacy);
  assert.equal(retry.record.scope.ruleFingerprints, undefined);
  assert.equal(
    verificationRecordIsStale(retry.record, 'snapshot:one', changedRules.ruleFingerprints),
    true
  );
});

test('multi-rule execution freshness is evaluated per linked rule', () => {
  const run = {
    ...repositoryRun,
    scope: {
      kind: 'repository', fileIds: [], ruleIds: ['rule-a', 'rule-b'],
      ruleFingerprints: { 'rule-a': 'sha256:a', 'rule-b': 'sha256:b' },
    },
  };
  const current = new Map([['rule-a', 'sha256:a'], ['rule-b', 'sha256:changed']]);
  assert.equal(verificationRecordIsStale(run, 'snapshot:one', current), true);
  assert.equal(verificationRecordIsStaleForRules(run, 'snapshot:one', ['rule-a'], current), false);
  assert.equal(verificationRecordIsStaleForRules(run, 'snapshot:one', ['rule-b'], current), true);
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

test('a large semantic group is exact and becomes stale when membership changes on the same snapshot', () => {
  const memberIds = files.slice(0, 630);
  const run = {
    ...repositoryRun,
    id: 'verification:large-group',
    scope: {
      nodeId: 'group:large',
      membershipFingerprint: membershipFingerprint(memberIds),
      memberCount: memberIds.length,
      ruleIds: ['repo-tests'],
      label: 'Large application',
    },
    testCases: [{
      id: 'case:large-group',
      title: 'large group behavior',
      fileId: 'file:629',
      status: 'passed',
    }],
  };
  const saved = appendVerificationRecord([], run, context(), '2026-12-02T10:00:00.000Z').record;
  assert.equal(saved.scope.nodeId, 'group:large');
  assert.equal(saved.scope.memberCount, 630);
  assert.equal(saved.scope.membershipFingerprint, run.scope.membershipFingerprint);
  assert.deepEqual(saved.scope.fileIds, []);
  assert.equal(verificationRecordApplies(saved, new Set(), false, new Set(['group:large'])), true);
  assert.equal(verificationRecordApplies(saved, new Set(), false, new Set(['group:small'])), false);
  const resolveMembership = nodeId => nodeId === 'group:large' ? memberIds : null;
  assert.equal(verificationRecordApplies(saved, new Set(['file:629']), false, new Set(), resolveMembership), true);
  assert.equal(verificationRecordApplies(saved, new Set(['file:700']), false, new Set(), resolveMembership), false);
  assert.equal(verificationRecordApplies({ ...saved, staleMembership: true }, new Set(['file:630']),
    false, new Set(), resolveMembership), false);
  assert.equal(verificationRecordApplies({ ...saved, staleMembership: true }, new Set(),
    false, new Set(['group:large']), resolveMembership), true);
  assert.equal(verificationRecordApplies({ ...saved, scope: {
    ...saved.scope, membershipFingerprint: undefined, memberCount: undefined, fileIds: ['file:1'],
  } }, new Set(['file:700']), false, new Set(['group:large']), resolveMembership), false);
  const changedMembership = {
    ...context(),
    resolveNodeFileIds: nodeId => nodeId === 'group:large' ? files.slice(0, 631) : context().resolveNodeFileIds(nodeId),
  };
  const validity = verificationRecordValidity(saved, 'snapshot:one',
    changedMembership.ruleFingerprints, changedMembership);
  assert.equal(validity.staleMembership, true);
  assert.equal(validity.stale, true);

  assert.throws(() => appendVerificationRecord([], {
    ...run,
    id: 'verification:wrong-membership',
    scope: { ...run.scope, membershipFingerprint: 'sha256:' + '0'.repeat(64) },
  }, context(), '2026-12-02T10:00:00.000Z'), /membership fingerprint/i);
});

test('bounded test case chunks normalize into one immutable run', () => {
  const input = {
    ...repositoryRun,
    id: 'verification:chunked-cases',
    counts: { total: 2, passed: 1, failed: 0, skipped: 1, todo: 0 },
    testCaseChunks: [
      [{ id: 'case:first-chunk', title: 'first chunk', fileId: 'file:0', status: 'passed' }],
      [{ id: 'case:second-chunk', title: 'second chunk', fileId: 'file:1', status: 'skipped' }],
    ],
  };
  const saved = appendVerificationRecord([], input, context(), '2026-12-02T10:00:00.000Z').record;
  assert.deepEqual(saved.testCases.map(item => item.id), ['case:first-chunk', 'case:second-chunk']);
  assert.equal(Object.hasOwn(saved, 'testCaseChunks'), false);
  assert.equal(appendVerificationRecord([saved], input, context(), '2026-12-02T10:01:00.000Z').changed, false);
  assert.throws(() => appendVerificationRecord([], {
    ...input, id: 'verification:mixed-case-input', testCases: input.testCaseChunks[0],
  }, context(), '2026-12-02T10:00:00.000Z'), /either testCases or testCaseChunks/i);
  assert.throws(() => appendVerificationRecord([], {
    ...input, id: 'verification:oversized-chunk',
    testCaseChunks: [Array.from({ length: 51 }, (_, index) => ({
      id: `case:chunk-${index}`, title: `chunk ${index}`, fileId: 'file:0', status: 'passed',
    }))],
  }, context(), '2026-12-02T10:00:00.000Z'), /at most 50/i);
});

test('named test cases retain exact outcomes without inheriting an aggregate pass', () => {
  const input = {
    ...repositoryRun,
    id: 'verification:named-cases',
    counts: { total: 3, passed: 1, failed: 0, skipped: 1, todo: 1 },
    testCases: [
      {
        id: 'case:returns-value',
        title: 'returns the value',
        fileId: 'file:0',
        status: 'passed',
        startLine: 4,
        endLine: 8,
        evidenceLinkId: 'evidence:returns-value',
      },
      {
        id: 'case:works-on-windows',
        title: 'works on Windows',
        fileId: 'file:0',
        status: 'skipped',
      },
    ],
  };
  const result = appendVerificationRecord([], input, context(), '2026-12-02T10:00:00.000Z');
  assert.equal(result.record.testCases[0].status, 'passed');
  assert.equal(result.record.testCases[1].status, 'skipped');
  assert.equal(Object.isFrozen(result.record.testCases), true);
  assert.throws(
    () => appendVerificationRecord([], { ...input, testCases: [{ ...input.testCases[0], title: 'renamed' }] }, context(), '2026-12-02T10:00:00.000Z'),
    /exactly match/
  );
  assert.throws(
    () => appendVerificationRecord([], { ...input, testCases: [{ ...input.testCases[0], fileId: 'file:1' }] }, context(), '2026-12-02T10:00:00.000Z'),
    /exactly match/
  );
  assert.throws(
    () => appendVerificationRecord([], { ...input, testCases: [{ ...input.testCases[0], endLine: 31 }] }, context(), '2026-12-02T10:00:00.000Z'),
    /exceeds the test file/
  );
  assert.throws(
    () => appendVerificationRecord([], {
      ...input,
      testCases: [{ ...input.testCases[0], startLine: 20, endLine: 25 }],
    }, context(), '2026-12-02T10:00:00.000Z'),
    /does not overlap the linked assertion/
  );
});

test('failed named cases retain bounded reported outcomes at the linked assertion', () => {
  const failedCase = {
    id: 'case:returns-value',
    title: 'returns the value',
    fileId: 'file:0',
    status: 'failed',
    startLine: 4,
    endLine: 8,
    evidenceLinkId: 'evidence:returns-value',
    expected: 'The saved order object.',
    observed: 'Only the numeric total.',
    assertion: 'assert.deepEqual(receipt, savedOrder)',
  };
  const input = {
    ...repositoryRun,
    id: 'verification:failed-case-details',
    status: 'failed',
    counts: { total: 1, passed: 0, failed: 1, skipped: 0, todo: 0 },
    testCases: [failedCase],
  };

  const { record } = appendVerificationRecord(
    [], input, context(), '2026-12-02T10:00:00.000Z'
  );
  assert.deepEqual(
    (({ expected, observed, assertion }) => ({ expected, observed, assertion }))(
      record.testCases[0]
    ),
    {
      expected: failedCase.expected,
      observed: failedCase.observed,
      assertion: failedCase.assertion,
    }
  );
  assert.equal(Object.isFrozen(record.testCases[0]), true);
  assert.throws(
    () => appendVerificationRecord([], {
      ...input,
      testCases: [{ ...failedCase, observed: 'x'.repeat(2_001) }],
    }, context(), '2026-12-02T10:00:00.000Z'),
    /testCases\[0\]\.observed/
  );
});

test('same-title case outcomes remain distinct when their assertion ranges are explicit', () => {
  const base = {
    title: 'handles a duplicate title',
    fileId: 'file:0',
    status: 'passed',
  };
  const input = {
    ...repositoryRun,
    id: 'verification:duplicate-titles',
    counts: { total: 2, passed: 2, failed: 0, skipped: 0, todo: 0 },
    testCases: [
      { ...base, id: 'case:duplicate-one', startLine: 4, endLine: 6 },
      { ...base, id: 'case:duplicate-two', startLine: 14, endLine: 16 },
    ],
  };
  const result = appendVerificationRecord([], input, context(), '2026-12-02T10:00:00.000Z');
  assert.deepEqual(result.record.testCases.map((item) => item.startLine), [4, 14]);
  assert.throws(
    () => appendVerificationRecord([], {
      ...input,
      testCases: input.testCases.map((item) => ({ ...item, startLine: undefined, endLine: undefined })),
    }, context(), '2026-12-02T10:00:00.000Z'),
    /duplicate title/
  );
});
