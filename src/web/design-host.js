import { projectGraph } from './graph.js';
import { mountDesignEditor } from './design-editor.js';
import { createDesignFiles } from './design-files.js';
import { catalogIndex } from './design-projection.js';
import { expandCatalogBindings } from '../design/catalog-bindings.js';

let active;
const filesByCheckout = new Map();

export function showDesignEditor(placeholder, options) {
  const { view, idx, focus, selected, mode } = options;
  const key = JSON.stringify([view.repositoryId, view.snapshot.revision, view.snapshot.inventoryRevision, view.stateRevision, options.allAreas,
    options.includeExternal, options.nodeLimit]);
  const selection = JSON.stringify([focus.id, selected.id, mode]);
  if (active?.key === key) {
    placeholder.replaceWith(active.host);
    if (selection !== active.selection || options.entryFocusId) {
      const next = [options.entryFocusId || focus.id, mode, selected];
      if (active.controller) active.controller.setFocus(...next);
      else active.pendingFocus = next;
    }
    active.selection = selection;
    if (options.startModule) active.controller?.startModule?.();
    return;
  }
  active?.controller?.destroy();
  const entry = { key, host: placeholder, selection };
  active = entry;
  const projections = new Map();
  function project(areaId, hierarchy = mode, showAll = options.allAreas, nodeLimit = options.nodeLimit ?? 30) {
    const cacheKey = JSON.stringify([areaId, hierarchy, showAll, nodeLimit]);
    if (!projections.has(cacheKey)) {
      if (projections.size > 8) projections.clear();
      projections.set(cacheKey, projectGraph({ snapshot: view.snapshot, analysis: view.agentAnalysis, idx,
        focus: idx.getAny(areaId) || idx.root, mode: hierarchy, overview: showAll ? 'all' : 'main',
        includeExternal:options.includeExternal, maxNodes: nodeLimit }));
    }
    return projections.get(cacheKey);
  }
  function catalogScope(areaId, hierarchy = mode, showAll = options.allAreas, design = null,
    nodeLimit = options.nodeLimit ?? 30) {
    const graph = project(areaId, hierarchy, showAll, nodeLimit);
    const nodeIds = new Set(graph.nodes.map(node => node.id));
    const refIds = new Set(graph.edges.flatMap(edge => edge.members ?? []));
    for (const id of Object.keys(design?.baseline?.nodes ?? {})) nodeIds.add(id);
    for (const id of Object.keys(design?.baseline?.refs ?? {})) refIds.add(id);
    for (const change of design?.changes ?? []) {
      for (const id of change.refIds ?? []) refIds.add(id);
      if (change.sourceId) nodeIds.add(change.sourceId);
      if (change.targetId) nodeIds.add(change.targetId);
    }
    return { nodeIds: [...nodeIds], refIds: [...refIds] };
  }
  // Pin even an asynchronous request to the checkout that mounted this editor.
  const request = (endpoint, data) => options.request(endpoint, {
    ...data, root: view.snapshot.root, revision: view.snapshot.revision,
    inventoryRevision: view.snapshot.inventoryRevision ?? view.snapshot.revision, stateRevision: view.stateRevision,
  });
  const fetchCatalog = async scope =>
    expandCatalogBindings(await request('design-catalog', { statements: true, scope }));
  async function loadCatalog(areaId, hierarchy, showAll, design, nodeLimit, current) {
    const scope = catalogScope(areaId, hierarchy, showAll, design, nodeLimit);
    if (current) {
      const { nodeById, refById } = catalogIndex(current);
      scope.nodeIds = scope.nodeIds.filter(id => !nodeById.has(id));
      scope.refIds = scope.refIds.filter(id => !refById.has(id));
      if (!scope.nodeIds.length && !scope.refIds.length) {
        await request('design-catalog', { checkOnly: true });
        return current;
      }
      scope.exactNodes = true;
    }
    return fetchCatalog(scope);
  }
  async function searchCatalog(query, limit = 30, offset = 0, boundaryOnly = false) {
    const result = await request('query', { collection: 'endpoints', query, offset, limit, boundaryOnly });
    const ids = result.items.map(item => item.id);
    const catalog = ids.length
      ? await fetchCatalog({ nodeIds: ids, refIds: [], exactNodes: true })
      : null;
    return { catalog, ids, matched: result.matched, nextOffset: result.nextOffset };
  }
  async function searchReconciliation(kind, query, limit = 30) {
    if (kind === 'node') return searchCatalog(query, limit, 0, false);
    const pages = await Promise.all(['edges', 'relationships'].map(collection =>
      request('query', { collection, query, offset: 0, limit })));
    const ids = [...new Set(pages.flatMap(page => page.items.map(item => item.id)))].slice(0, limit);
    const catalog = ids.length
      ? await fetchCatalog({ nodeIds: [], refIds: ids, exactNodes: true })
      : null;
    return { catalog, ids, matched: pages.reduce((total, page) => total + page.matched, 0), nextOffset: null };
  }
  function filesFor(repository, checkDocument, recoveryOptions = {}) {
    let session = filesByCheckout.get(view.repositoryId);
    if (!session) {
      session = createDesignFiles(view.repositoryId, { checkDocument, ...recoveryOptions });
      filesByCheckout.set(view.repositoryId, session);
    } else session.setChecker(checkDocument);
    return session;
  }
  Promise.resolve(mountDesignEditor(placeholder, {
    ...options, request, project, filesFor, loadCatalog, searchCatalog, searchReconciliation,
  })).then(controller => {
    if (active === entry) {
      entry.controller = controller;
      if (entry.pendingFocus) controller.setFocus(...entry.pendingFocus);
      if (options.startModule) controller?.startModule?.();
    }
    else controller?.destroy();
  }).catch(error => { placeholder.textContent = error.message; });
}
