export const mapHistoryKey = 'cthruMap';

export function captureMapViewState(state) {
  if (!state?.repositoryId || !state.snapshotRevision || !state.focus || !state.selection)
    return null;
  return {
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshotRevision,
    focus: { kind: state.focus.kind, id: state.focus.id },
    selection: { kind: state.selection.kind, id: state.selection.id },
    graphMode: state.graphMode,
    allAreas: Boolean(state.allAreas),
    includeExternal: Boolean(state.includeExternal),
    neighborhoodId: state.neighborhoodId ?? '',
    graphNodeLimit: state.graphNodeLimit,
    graphTransform: state.graphTransform ? { ...state.graphTransform } : null,
    activeRule: state.activeRule ?? '',
    workbenchPane: state.workbenchPane,
    connectionLimit: state.connectionLimit,
    totalsExpanded: Boolean(state.totalsExpanded),
    scrollY: state.scrollY,
  };
}

export function restoredMapSettings(map, { defaultGraphNodes, ruleIds = [] }) {
  return {
    graphMode: map.graphMode === 'semantic' ? 'semantic' : 'structural',
    allAreas: Boolean(map.allAreas),
    includeExternal: Boolean(map.includeExternal),
    neighborhoodId: map.neighborhoodId ?? '',
    graphNodeLimit: Math.max(
      defaultGraphNodes,
      Math.min(200, Number(map.graphNodeLimit) || defaultGraphNodes),
    ),
    graphTransform: map.graphTransform ? { ...map.graphTransform } : null,
    activeRule: ruleIds.includes(map.activeRule) ? map.activeRule : '',
    workbenchPane: ['map', 'details', 'connections'].includes(map.workbenchPane)
      ? map.workbenchPane
      : 'map',
    connectionLimit: Math.max(8, Number(map.connectionLimit) || 8),
    totalsExpanded: Boolean(map.totalsExpanded),
    scrollY: Math.max(0, Number(map.scrollY) || 0),
  };
}

export function mapHistoryEntry(state, session) {
  const entry = state?.[mapHistoryKey];
  return entry?.session === session && Number.isInteger(entry.depth) && entry.depth >= 0
    ? entry
    : null;
}

export function withMapHistory(state, entry) {
  const base = state && typeof state === 'object' ? state : {};
  return { ...base, [mapHistoryKey]: entry };
}

export function restorableMapState(entry, identity) {
  const map = entry?.map;
  return entry?.session === identity.session &&
    map?.repositoryId === identity.repositoryId &&
    map?.snapshotRevision === identity.snapshotRevision
    ? map
    : null;
}
