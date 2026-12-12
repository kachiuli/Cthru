import assert from 'node:assert/strict';
import test from 'node:test';

import { historyNotice, loadEarlierRuns, loadRecentCases } from '../src/web/run-history.js';

function browserView() {
  return {
    repositoryId: 'repository:fixture',
    stateRevision: 'state:1',
    snapshot: { revision: 'snapshot:1' },
    verificationRuns: [{ id: 'run:2' }, { id: 'run:1' }],
    verificationHistory: { total: 4, returned: 2, nextOffset: 2, hasMore: true, limit: 2 },
  };
}

test('execution history notice is honest, escaped, and disappears at completion', () => {
  const view = browserView();
  assert.match(historyNotice(view), /Showing 2 of 4 recorded executions/);
  assert.match(historyNotice(view), /data-action="earlier-runs"/);
  view.verificationHistory.hasMore = false;
  assert.equal(historyNotice(view), '');
});

test('Verification restores the recent cases once and keeps previously loaded history', async () => {
  const view = browserView();
  const recent = { id: 'run:1', testCases: [{ title: 'Retrieve receipt' }] };
  view.verificationRuns = [{ id: 'older' }, { id: 'run:2' }, { id: recent.id, casesDeferred: true, caseCount: 1 }];
  const page = {
    repositoryId: view.repositoryId, snapshotRevision: view.snapshot.revision, stateRevision: view.stateRevision,
    items: [recent, { id: 'run:2' }],
  };
  await assert.rejects(loadRecentCases(view, async () => ({ ...page, stateRevision: 'stale' })), /changed/);
  await assert.rejects(loadRecentCases(view, async () => ({ ...page, items: [] })), /unavailable/);
  assert.equal(view.verificationRuns.at(-1).casesDeferred, true);
  await loadRecentCases(view, async (endpoint, request) => {
    assert.equal(endpoint, 'verifications');
    assert.deepEqual(request, { offset: 0, limit: 2, stateRevision: view.stateRevision });
    return page;
  });
  assert.deepEqual(view.verificationRuns, [{ id: 'older' }, { id: 'run:2' }, recent]);
  await loadRecentCases(view, () => assert.fail('Already loaded'));
});

test('earlier execution pages prepend chronologically after revision pin checks', async () => {
  const view = browserView();
  const page = await loadEarlierRuns(view, async (endpoint, request) => {
    assert.equal(endpoint, 'verifications');
    assert.deepEqual(request, { offset: 2, limit: 2, stateRevision: 'state:1' });
    return {
      repositoryId: view.repositoryId,
      snapshotRevision: view.snapshot.revision,
      stateRevision: view.stateRevision,
      offset: 2,
      limit: 2,
      total: 4,
      returned: 2,
      nextOffset: null,
      hasMore: false,
      items: [{ id: 'run:3' }, { id: 'run:4' }],
    };
  });
  assert.equal(page.returned, 2);
  assert.deepEqual(view.verificationRuns.map(run => run.id), ['run:4', 'run:3', 'run:2', 'run:1']);
  assert.deepEqual(view.verificationHistory, {
    total: 4, returned: 4, nextOffset: null, hasMore: false, limit: 2,
  });
});

test('an earlier execution page cannot update a replaced browser state', async () => {
  const view = browserView();
  await assert.rejects(loadEarlierRuns(view, async () => {
    view.stateRevision = 'state:2';
    return {
      repositoryId: 'repository:fixture', snapshotRevision: 'snapshot:1', stateRevision: 'state:1',
      total: 4, limit: 2, nextOffset: null, hasMore: false, items: [],
    };
  }), { code: 'STATE_STALE' });
  assert.deepEqual(view.verificationRuns.map(run => run.id), ['run:2', 'run:1']);
});
