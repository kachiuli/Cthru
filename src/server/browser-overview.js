import { buildIndex } from '../web/items.js';
import { sourcePurpose } from '../source-purpose.js';

export function requestsOpeningOverview(url = '') {
  try {
    return new URL(url, 'http://cthru.local').searchParams.get('overview') === '1';
  } catch {
    return false;
  }
}

// Root projection only. An area-level route never masquerades as an import
// statement or names a representative file on behalf of its siblings.
export function openingRoutes(snapshot, analysis = {}) {
  const index = buildIndex({...snapshot, edges:[]}, analysis);
  const owner = new Map();
  const areas = [
    ...(analysis.groups ?? []).filter(group => group.parentId === 'repository'),
    ...index.physicalChildren(index.root).map(item => item.record),
  ];
  for (const area of areas) {
    for (const id of area.fileIds ?? [area.id]) if (!owner.has(id)) owner.set(id, area.id);
  }
  const routes = new Map();
  for (const edge of snapshot.edges) {
    const source = owner.get(edge.sourceId);
    const target = owner.get(edge.targetId);
    // Missing ownership requires the full projection.
    if (!source || (edge.targetId && !target)) return snapshot;
    const purpose = edge.purpose ?? sourcePurpose(index.files.get(edge.sourceId)?.path);
    const {kind, moduleLoad, resolution, typeOnly} = edge;
    // Two missing imports cannot be assumed to have a common target.
    const unknown = resolution === 'unresolved'
      ? {specifier:edge.specifier, sourceId:edge.sourceId, resolutionKind:edge.resolutionKind, reason:edge.reason}
      : {};
    const stylesheet = edge.resolutionKind === 'stylesheet' ? {resolutionKind:'stylesheet'} : {};
    const route = {source, target, purpose, kind, moduleLoad, resolution, typeOnly, ...stylesheet, ...unknown};
    const key = JSON.stringify(route);
    if (!routes.has(key)) routes.set(key, {...route, count:0});
    routes.get(key).count++;
  }
  return {...snapshot, edges:[], openingRoutes:[...routes.values()]};
}
