import assert from 'node:assert/strict';
import test from 'node:test';

import {
  mapHistoryEntry,
  mapHistoryKey,
  restorableMapState,
  withMapHistory,
} from '../src/web/map-history.js';

const map = {
  repositoryId: 'repository:fixture',
  snapshotRevision: 'sha256:fixture',
  focus: { kind: 'directory', id: 'directory:src' },
  selection: { kind: 'file', id: 'file:app' },
  transform: { x: -12, y: 30, scale: 1.4, fitted: false },
  scrollY: 420,
};

test('map history preserves other browser state and validates its session', () => {
  const state = withMapHistory({ host: 'kept' }, { session: 'session:1', depth: 2, map });
  assert.equal(state.host, 'kept');
  assert.deepEqual(mapHistoryEntry(state, 'session:1')?.map, map);
  assert.equal(mapHistoryEntry(state, 'another-session'), null);
  assert.equal(mapHistoryEntry({ [mapHistoryKey]: { session: 'session:1', depth: -1 } }, 'session:1'), null);
});

test('map history restores only the active checkout and source snapshot', () => {
  const entry = { session: 'session:1', depth: 2, map };
  assert.equal(restorableMapState(entry, {
    session: 'session:1',
    repositoryId: map.repositoryId,
    snapshotRevision: map.snapshotRevision,
  }), map);
  assert.equal(restorableMapState(entry, {
    session: 'session:1',
    repositoryId: 'repository:other',
    snapshotRevision: map.snapshotRevision,
  }), null);
  assert.equal(restorableMapState(entry, {
    session: 'session:1',
    repositoryId: map.repositoryId,
    snapshotRevision: 'sha256:newer',
  }), null);
});
