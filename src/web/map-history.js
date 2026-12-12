export const mapHistoryKey = 'cthruMap';

/** @typedef {{kind: string, id: string}} MapSelection */
/** @typedef {{x?: number, y?: number, k?: number}} MapTransform */
/** @typedef {{
 * repositoryId: string,
 * snapshotRevision: string,
 * focus: MapSelection,
 * selection: MapSelection,
 * graphMode?: string,
 * allAreas?: boolean,
 * purpose?: string,
 * includeExternal?: boolean,
 * neighborhoodId?: string,
 * graphNodeLimit?: number,
 * graphTransform?: MapTransform | null,
 * activeRule?: string,
 * workbenchPane?: string,
 * connectionLimit?: number,
 * totalsExpanded?: boolean,
 * scrollY?: number,
 * }} MapViewState */
/** @typedef {{session: string, depth: number, map?: MapViewState}} MapHistoryEntry */

/** @param {MapViewState | null | undefined} state */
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
    ...(state.purpose && {purpose:state.purpose}),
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

/** @param {MapViewState} map @param {{defaultGraphNodes: number, ruleIds?: string[]}} options */
export function restoredMapSettings(map, { defaultGraphNodes, ruleIds = [] }) {
  return {
    graphMode: map.graphMode === 'semantic' ? 'semantic' : 'structural',
    allAreas: Boolean(map.allAreas),
    ...(map.purpose && {purpose:map.purpose}),
    includeExternal: Boolean(map.includeExternal),
    neighborhoodId: map.neighborhoodId ?? '',
    graphNodeLimit: Math.max(
      defaultGraphNodes,
      Math.min(200, Number(map.graphNodeLimit) || defaultGraphNodes),
    ),
    graphTransform: map.graphTransform ? { ...map.graphTransform } : null,
    activeRule: map.activeRule && ruleIds.includes(map.activeRule) ? map.activeRule : '',
    workbenchPane: ['map', 'details', 'connections'].includes(map.workbenchPane ?? '')
      ? map.workbenchPane
      : 'map',
    connectionLimit: Math.max(8, Number(map.connectionLimit) || 8),
    totalsExpanded: Boolean(map.totalsExpanded),
    scrollY: Math.max(0, Number(map.scrollY) || 0),
  };
}

/** @param {{cthruMap?: MapHistoryEntry} | null | undefined} state @param {string} session */
export function mapHistoryEntry(state, session) {
  const entry = state?.[mapHistoryKey];
  return entry?.session === session && Number.isInteger(entry.depth) && entry.depth >= 0
    ? entry
    : null;
}

/** @param {Record<string, unknown> | null | undefined} state @param {MapHistoryEntry} entry */
export function withMapHistory(state, entry) {
  const base = state && typeof state === 'object' ? state : {};
  return { ...base, [mapHistoryKey]: entry };
}

/** @param {MapHistoryEntry | null | undefined} entry @param {{session: string, repositoryId: string, snapshotRevision: string}} identity */
export function restorableMapState(entry, identity) {
  const map = entry?.map;
  return entry?.session === identity.session &&
    map?.repositoryId === identity.repositoryId &&
    map?.snapshotRevision === identity.snapshotRevision
    ? map
    : null;
}
