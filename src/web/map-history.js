export const mapHistoryKey = 'cthruMap';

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
