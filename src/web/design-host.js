import { projectGraph } from './graph.js';
import { mountDesignEditor } from './design-editor.js';
import { createDesignFiles } from './design-files.js';
import { catalogIndex } from './design-projection.js';
import { expandCatalogBindings } from '../design/catalog-bindings.js';

let active;
let files;
export function releaseDesign(repositoryId) {
  if (active?.repositoryId === repositoryId) {
    active.controller?.destroy();
    active = null;
  }
  if (files?.repositoryId === repositoryId) {
    files.session.dispose();
    files = null;
  }
}

export function permitCheckoutChange(view, nextPath) {
  if (!view?.snapshot || nextPath === view.snapshot.root) return true;
  active?.controller?.commitFields();
  if (!designStatus(view)) return true;
  const { session } = files;
  const prompt = document.createElement('dialog');
  prompt.className = 'checkout-switch';
  prompt.innerHTML = `<form method="dialog" class="dialog-pad">
    <h2>Leave this unsaved design?</h2><p></p><p role="alert"></p>
    <div class="dialog-actions"><button class="button" value="stay" autofocus>Stay</button>
    <button class="button" value="recover">Keep recovery and switch</button>
    <button class="button primary" value="save">Save and switch</button></div></form>`;
  prompt.querySelector('p').textContent = session.doc.name + ' · Recovery stays in this browser. Open Design in this checkout to resume.';
  if (!session.ensureRecovery()) {
    prompt.querySelector('[value=recover]').disabled = true;
    prompt.querySelector('[role=alert]').textContent = session.recoveryWarning || 'Finish the current save first.';
  }
  document.body.append(prompt);
  return new Promise((resolve, reject) => {
    prompt.onclose = async () => {
      prompt.remove();
      try {
        if (prompt.returnValue === 'save') {
          const original = session.doc;
          const saved = await session.save();
          const current = session.doc;
          if (!saved || !session.dirty) return resolve(saved);
          if (current !== original || window.showSaveFilePicker) return resolve(false);
          resolve(confirm('Recovery is unavailable. Did you verify that your download finished and want to switch?'));
        } else resolve(prompt.returnValue === 'recover' && session.ensureRecovery());
      } catch (error) { reject(error); }
    };
    prompt.showModal();
  });
}
export const dismissDesignForm = () => active?.controller?.dismissForm() ?? true;

function designRevision({ snapshot, stateRevision }) {
  return { root: snapshot.root, revision: snapshot.revision,
    inventoryRevision: snapshot.inventoryRevision ?? snapshot.revision,
    stateRevision, scannedAt: snapshot.scannedAt };
}

export function designStatus(view) {
  return view?.snapshot && files?.repositoryId === view.repositoryId && files?.session.dirty ? 'Unsaved' : null;
}

// Only expose current-session results for the same checkout, scan and analysis.
export function activeDesignContext(view) {
  if (!active || active.repositoryId !== view.repositoryId) return null;
  if (active.revision !== JSON.stringify(designRevision(view))) return null;
  return active.controller?.getComparisonPlan() ?? null;
}

export function showDesignEditor(placeholder, options) {
  const { view, idx, focus, selected, mode } = options;
  const pin = designRevision(view);
  const revision = JSON.stringify(pin);
  const key = JSON.stringify([view.repositoryId, revision, options.allAreas, options.includeExternal, options.nodeLimit]);
  const selection = JSON.stringify([focus.id, selected.id, mode,
    selected.refIds, selected.members, selected.record?.refIds, selected.record?.members]);
  if (active?.key === key) {
    placeholder.replaceWith(active.host);
    if (selection !== active.selection || options.entryFocusId) {
      const next = [options.entryFocusId || focus.id, mode, selected];
      if (active.controller) active.controller.setFocus(...next);
      else active.pendingFocus = next;
    }
    active.selection = selection;
    if (options.startModule) active.controller?.startModule?.();
    return active.ready;
  }
  active?.controller?.destroy();
  const entry = { key, repositoryId: view.repositoryId, revision, host: placeholder, selection };
  active = entry;
  const projections = new Map();
  function project(areaId, hierarchy = mode, showAll = options.allAreas, nodeLimit = options.nodeLimit ?? 30,
    pinId = selected.id ?? '') {
    const cacheKey = JSON.stringify([areaId, hierarchy, showAll, nodeLimit, pinId]);
    if (!projections.has(cacheKey)) {
      if (projections.size > 8) projections.clear();
      projections.set(cacheKey, projectGraph({ snapshot: view.snapshot, analysis: view.agentAnalysis, idx,
        focus: idx.getAny(areaId) || idx.root, mode: hierarchy, overview: showAll ? 'all' : 'main',
        includeExternal:options.includeExternal, maxNodes: nodeLimit, pinId }));
    }
    return projections.get(cacheKey);
  }
  function catalogScope(areaId, hierarchy = mode, showAll = options.allAreas, design = null,
    nodeLimit = options.nodeLimit ?? 30, pinId = selected.id ?? '') {
    const graph = project(areaId, hierarchy, showAll, nodeLimit, pinId);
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
  const request = (endpoint, data) => options.request(endpoint, { ...data, ...pin });
  const fetchCatalog = async scope =>
    expandCatalogBindings(await request('design-catalog', { statements: true, scope }));
  async function loadCatalog(areaId, hierarchy, showAll, design, nodeLimit, current, pinId = selected.id ?? '') {
    const scope = catalogScope(areaId, hierarchy, showAll, design, nodeLimit, pinId);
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
  async function searchReconciliation(kind, query, limit = 30, cursor = null) {
    if (kind === 'node') {
      const offset = cursor?.offset ?? 0;
      const page = await searchCatalog(query, limit, offset, false);
      return { ...page, cursor: { offset },
        nextCursor: page.nextOffset == null ? null : { offset: page.nextOffset } };
    }
    const collections = ['edges', 'relationships'];
    const offsets = cursor ?? { edges: 0, relationships: 0, matched: {} };
    const pageSize = Math.max(1, Math.floor(limit / collections.length));
    const pages = await Promise.all(collections.map(async collection => offsets[collection] == null
      ? { collection, items: [], matched: offsets.matched?.[collection] ?? 0, nextOffset: null }
      : { collection, ...await request('query', {
        collection, query, offset: offsets[collection], limit: pageSize,
      }) }));
    const ids = [...new Set(pages.flatMap(page => page.items.map(item => item.id)))];
    const catalog = ids.length
      ? await fetchCatalog({ nodeIds: [], refIds: ids, exactNodes: true })
      : null;
    const nextCursor = {
      ...Object.fromEntries(pages.map(page => [page.collection, page.nextOffset])),
      matched: Object.fromEntries(pages.map(page => [page.collection, page.matched])),
    };
    return {
      catalog, ids, matched: pages.reduce((total, page) => total + page.matched, 0), cursor: offsets,
      nextCursor: collections.some(collection => nextCursor[collection] != null) ? nextCursor : null,
    };
  }
  function filesFor(repository, checkDocument, recoveryOptions = {}) {
    if (entry !== active) throw new Error('This checkout is no longer active.');
    let session = files?.session;
    if (!session) {
      session = createDesignFiles(view.repositoryId, { checkDocument, ...recoveryOptions });
      files = { repositoryId: view.repositoryId, session };
    } else session.setChecker(checkDocument);
    return session;
  }
  entry.ready = Promise.resolve(mountDesignEditor(placeholder, {
    ...options, request, project, filesFor, loadCatalog, searchCatalog, searchReconciliation,
  })).then(controller => {
    if (active === entry) {
      entry.controller = controller;
      if (entry.pendingFocus) controller.setFocus(...entry.pendingFocus);
      if (options.startModule) controller?.startModule?.();
      return controller;
    }
    controller?.destroy();
  }).catch(error => { placeholder.textContent = error.message; });
  return entry.ready;
}
