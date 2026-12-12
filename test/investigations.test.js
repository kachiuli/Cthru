import assert from 'node:assert/strict';
import test from 'node:test';

import {
  investigationChoices,
  investigationNeedsWorkspaceRefresh,
  investigationQuerySelection,
  prepareInvestigationRequest,
  renderInvestigations,
} from '../src/web/investigations.js';

test('stale queue requests reload workspace state instead of retrying an obsolete pin', () => {
  assert.equal(investigationNeedsWorkspaceRefresh({ code: 'STATE_STALE' }), true);
  assert.equal(investigationNeedsWorkspaceRefresh({ code: 'SNAPSHOT_STALE' }), true);
  assert.equal(investigationNeedsWorkspaceRefresh({ message: 'The active snapshot changed. Reload the map.' }), true);
  assert.equal(investigationNeedsWorkspaceRefresh({ code: 'REQUEST_FAILED', message: 'Network unavailable' }), false);
});

const file = { id: 'file:src%2Fclient.ts', kind: 'file', record: { path: 'src/client.ts' } };
const relationship = { id: 'relationship:request', kind: 'relationship' };
const items = new Map([[file.id, file], [relationship.id, relationship]]);
const idx = {
  get: (kind, id) => items.get(id)?.kind === kind ? items.get(id) : undefined,
  getAny: (id) => items.get(id),
};

test('projects an aggregate connection to a real member for scoped queue queries', () => {
  const selection = investigationQuerySelection({
    kind: 'connection',
    record: { members: ['relationship:request'], source: file.id },
  }, idx, null);
  assert.deepEqual(selection, { kind: 'relationship', id: 'relationship:request' });
});

test('requires an explicit member choice for a multi-record aggregate', () => {
  const second = { id: 'relationship:other', kind: 'relationship' };
  items.set(second.id, second);
  const aggregate = {
    kind: 'connection', id: 'connection:api',
    record: { members: ['relationship:request', second.id], source: file.id },
  };
  assert.equal(investigationQuerySelection(aggregate, idx, null), null);
  assert.deepEqual(investigationChoices(aggregate, idx, null).map((item) => item.id), [
    'relationship:request', 'relationship:other',
  ]);
});

test('prepares one bounded no-key agent request with supplied evidence', () => {
  const prompt = prepareInvestigationRequest({
    title: 'Trace the response contract', category: 'contract',
    reason: 'No source-backed contract is saved.', selectionId: file.id,
    guidance: 'Read both endpoints.',
    evidence: [{ fileId: "file:src%2Fit's.ts", startLine: 7, endLine: 114 }],
  }, { id: file.id, snapshotRevision: 'sha256:pin', stateRevision: 'state:pin' },
  { root: 'C:\\code\\fixture' }, { cliPort: 4321, workspaceBase: 'C:\\analysis files', cliPath: 'C:\\Cthru tools\\src\\cli.js' });
  assert.match(prompt, /\$env:CTHRU_PORT="4321"/);
  assert.ok(prompt.includes("$env:CTHRU_WORKSPACE='C:\\analysis files'"));
  assert.match(prompt, /query investigations --selection 'file:src%2Fclient.ts' --limit 20 --snapshot 'sha256:pin' --state 'state:pin'/);
  assert.match(prompt, /source 'file:src%2Fit''s.ts' --start 7 --end 46 --snapshot 'sha256:pin'/);
  assert.match(prompt, /one bounded queue item/);
  for (const operation of ['query investigations', 'source', 'context', 'submit'])
    assert.ok(prompt.includes("node 'C:\\Cthru tools\\src\\cli.js' " + operation));
});

test('renders matched, displayed and remaining queue counts with navigable actions', () => {
  const html = renderInvestigations({
    status: 'ready', scopeTitle: 'Client', response: {
      total: 12, returned: 1, offset: 5, limit: 5, nextOffset: 6,
      items: [{ id: 'investigation:one', kind: 'investigation', category: 'dependency',
        title: 'Resolve the target', reason: 'The literal target is missing.', priority: 'high',
        selectionId: file.id, selectionKind: 'file', guidance: 'Check project configuration.',
        evidence: [{ fileId: file.id, startLine: 1, endLine: 1 }] }],
    },
  }, idx);
  assert.match(html, /6–6 of 12 shown · 6 remaining/);
  assert.match(html, /data-action="investigation-locate"/);
  assert.match(html, /data-action="source"/);
  assert.match(html, /data-action="investigation-agent"/);
  assert.match(html, /data-action="investigation-category"/);
  assert.match(html, /role="group" aria-label="Investigation categories"/);
  assert.match(html, /Next step/);
  assert.match(html, /Open in map/);
  assert.match(html, /Prepare agent request/);
});

test('a filtered empty queue explains the filter and provides a route back to all items', () => {
  const html = renderInvestigations({
    status: 'ready', scopeTitle: 'Client', category: 'contract', response: {
      total: 0, returned: 0, offset: 0, limit: 20, nextOffset: null, items: [],
    },
  }, idx);
  assert.match(html, /No matching items in this scope/);
  assert.match(html, /The Contracts filter has no open items here/);
  assert.match(html, /Show all items/);
  assert.match(html, /data-action="investigation-category" data-id=""/);
});
