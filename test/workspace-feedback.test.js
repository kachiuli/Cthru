import test from 'node:test';
import assert from 'node:assert/strict';
import { copiedRequest, requestProgress } from '../src/web/workspace-feedback.js';
import { pendingDrafts, readDesignFile } from '../src/web/design-files.js';

test('Reload highlights only a new answer for the requested dependency', () => {
  const item = { kind: 'edge', id: 'edge:receipt', title: 'Get receipt',
    record: { sourceId: 'checkout', targetId: 'storage' } };
  const idx = { getAny: id => ({ title: id }) };
  const view = { repositoryId: 'shop', stateRevision: 'one', snapshot: {revision: 'original'},
    agentAnalysis: { roles: [], relationships: [] } };
  const question = copiedRequest(view, item, idx, 'contract');
  assert.match(requestProgress(view, question), /Request copied/);
  view.stateRevision = 'two';
  view.agentAnalysis.relationships.push({ id: 'shipping', sourceId: 'checkout', targetId: 'delivery' });
  assert.doesNotMatch(requestProgress(view, question), /Answer saved/);
  view.agentAnalysis.relationships.push({ ...item.record, id: 'receipt-contract', stale: true });
  assert.doesNotMatch(requestProgress(view, question), /Answer saved/);
  view.agentAnalysis.relationships[1].stale = false;
  const answer = requestProgress(view, question);
  assert.match(answer, /Answer saved/);
  assert.match(answer, /data-id="receipt-contract"/);
  view.snapshot.revision = 'after editing';
  assert.match(requestProgress(view, question), /Source changed/);
  assert.equal(requestProgress({ ...view, repositoryId: 'another shop' }, question), '');
});

test('The project picker lists recoverable drafts and skips unrelated browser storage', () => {
  const entries = new Map([
    ['unrelated', 'private data'],
    ['cthru.design.recovery.v2:old', 'damaged'],
    ['cthru.design.recovery.v2:checkout', JSON.stringify({ dirty: true,
      doc: { name: 'Keep receipts direct', updatedAt: '2026-12-01', baseline: {repository: {name: 'Checkout'}} } })],
  ]);
  const storage = { length: entries.size, key: index => [...entries.keys()][index],
    getItem: key => { assert.notEqual(key, 'unrelated'); return entries.get(key); } };
  assert.deepEqual(pendingDrafts(storage), [
    { project: 'Checkout', name: 'Keep receipts direct', updated: '2026-12-01' },
  ]);
});

test('Oversized designs are rejected before the browser reads any text', async () => {
  await assert.rejects(readDesignFile({ size: 2 * 1024 * 1024 + 1, text: () => assert.fail('file read') }), /2 MiB/);
});
