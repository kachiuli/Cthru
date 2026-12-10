import { projectGraph } from './graph.js';
import { mountDesignEditor } from './design-editor.js';
import { createDesignFiles } from './design-files.js';

let active;
const filesByCheckout = new Map();

export function showDesignEditor(placeholder, options) {
  const { view, idx, focus, selected, mode } = options;
  const key = JSON.stringify([view.repositoryId, view.snapshot.revision, view.stateRevision, options.allAreas, options.includeExternal]);
  const selection = JSON.stringify([focus.id, selected.id, mode]);
  if (active?.key === key) {
    placeholder.replaceWith(active.host);
    if (selection !== active.selection)
      active.controller?.setFocus?.(focus.id, mode, selected.id);
    active.selection = selection;
    return;
  }
  active?.controller?.destroy();
  const entry = { key, host: placeholder, selection };
  active = entry;
  const projections = new Map();
  function project(areaId, hierarchy = mode, showAll = options.allAreas) {
    const cacheKey = JSON.stringify([areaId, hierarchy, showAll]);
    if (!projections.has(cacheKey)) {
      if (projections.size > 8) projections.clear();
      projections.set(cacheKey, projectGraph({ snapshot: view.snapshot, analysis: view.agentAnalysis, idx,
        focus: idx.getAny(areaId) || idx.root, mode: hierarchy, overview: showAll ? 'all' : 'main',
        includeExternal:options.includeExternal, maxNodes: 30 }));
    }
    return projections.get(cacheKey);
  }
  function filesFor(repository, checkDocument, recoveryOptions = {}) {
    let session = filesByCheckout.get(view.repositoryId);
    if (!session) {
      session = createDesignFiles(view.repositoryId, { checkDocument, ...recoveryOptions });
      filesByCheckout.set(view.repositoryId, session);
    } else session.setChecker(checkDocument);
    return session;
  }
  Promise.resolve(mountDesignEditor(placeholder, { ...options, project, filesFor })).then(controller => {
    if (active === entry) entry.controller = controller;
    else controller?.destroy();
  }).catch(error => { placeholder.textContent = error.message; });
}
