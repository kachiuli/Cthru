import assert from 'node:assert/strict';
import test from 'node:test';

import {
  captureMapViewState,
  mapHistoryEntry,
  mapHistoryKey,
  restorableMapState,
  restoredMapSettings,
  withMapHistory,
} from '../src/web/map-history.js';

const map = {
  repositoryId: 'repository:fixture',
  snapshotRevision: 'sha256:fixture',
  focus: { kind: 'directory', id: 'directory:src' },
  selection: { kind: 'file', id: 'file:app' },
  graphMode: 'semantic',
  allAreas: true,
  includeExternal: true,
  neighborhoodId: 'file:app',
  graphNodeLimit: 68,
  graphTransform: { x: -12, y: 30, scale: 1.4, fitted: false },
  activeRule: 'boundary',
  workbenchPane: 'details',
  connectionLimit: 28,
  totalsExpanded: true,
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

test('production history capture and restoration preserve every interactive map setting', () => {
  const captured = captureMapViewState(map);
  assert.deepEqual(captured, map);
  assert.notEqual(captured.graphTransform, map.graphTransform);
  const state = withMapHistory(
    { host: 'kept' },
    { session: 'session:1', depth: 1, map: captured },
  );
  const restored = restorableMapState(
    mapHistoryEntry(state, 'session:1'),
    {
      session: 'session:1',
      repositoryId: map.repositoryId,
      snapshotRevision: map.snapshotRevision,
    },
  );
  assert.deepEqual(
    restoredMapSettings(restored, {
      defaultGraphNodes: 34,
      ruleIds: ['boundary'],
    }),
    {
      graphMode: 'semantic',
      allAreas: true,
      includeExternal: true,
      neighborhoodId: 'file:app',
      graphNodeLimit: 68,
      graphTransform: map.graphTransform,
      activeRule: 'boundary',
      workbenchPane: 'details',
      connectionLimit: 28,
      totalsExpanded: true,
      scrollY: 420,
    },
  );
});
