import './style.css';
import './lenses.css';
import './inspector.css';
import './rule-view.css';
import { selectionFragment } from '../viewer-link.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import {
  esc,
  icon,
  action,
  button,
  badge,
  cats,
  catIcons,
  descriptions,
  words,
  revision,
  buildIndex,
  ancestry,
  applyBrowserDetail,
  prefersSemanticMode,
} from './items.js';
import { inspector } from './inspector.js';
import { renderRules, openRuleEditor } from './rule-view.js';
import { renderLens } from './lenses.js';
import { prepareAgentRequest } from './agent-request.js';
import {
  investigationChoices,
  investigationNeedsWorkspaceRefresh,
  investigationQuerySelection,
  prepareInvestigationRequest,
  renderInvestigations,
} from './investigations.js';
import {
  fileIdsFor,
  graphConnectionsForSelection,
  graphSelectionId,
  mountArchitectureGraph,
  projectGraph,
  renderRulePreviewGraph,
} from './graph.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const mapPage = 'Architecture map';
const investigationPage = 'Needs investigation';
let view, idx, focus, selected;
let projectedSelectionId = '';
let lensPages = {};
let page = mapPage,
  offset = 0,
  filter = '',
  activeRule = '',
  ruleId = '';
let connectionLimit = 8,
  busy = false,
  noticeTimer,
  observedWidth = 0;
let graphMode = 'structural',
  includeExternal = false,
  neighborhoodId = '',
  graphNodeLimit = 34,
  graphTransform = null,
  graphController = null,
  currentGraph = null,
  lensRepositoryWide = false;
let pendingMapFragment = '';
let investigationScope = null;
let investigationState = { status: 'idle', response: null, error: '', offset: 0, category: '' };
let investigationReturn = null;
let detailSnapshotRevision = '';
const detailCache = new Map();
const resize = new ResizeObserver((entries) => {
  const width = Math.floor(entries[0].contentRect.width);
  if (width && width !== observedWidth) {
    observedWidth = width;
    drawGraph();
  }
});

function notice(message) {
  const el = document.querySelector('#notice');
  el.textContent = message;
  el.className = message ? 'visible' : '';
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (el.className = ''), 6000);
}

async function request(endpoint, data) {
  const response = await fetch(
    '/api/' + endpoint,
    data === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            root: view?.snapshot?.root,
            revision: view?.snapshot?.revision,
            browser: true,
            ...data,
          }),
        }
  );
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(result.error || 'The request failed.'), {
      code: result.code || 'REQUEST_FAILED',
      status: response.status,
    });
  return result;
}

async function accept(next, reset = false, fragment = '') {
  const previousSnapshotRevision = view?.snapshot?.revision;
  const previousRepositoryId = view?.repositoryId;
  const previousStateRevision = view?.stateRevision;
  view = next;
  if (
    previousSnapshotRevision !== view.snapshot?.revision ||
    previousRepositoryId !== view.repositoryId
  ) {
    detailCache.clear();
    detailSnapshotRevision = view.snapshot?.revision ?? '';
    investigationScope = null;
    investigationState = { status: 'idle', response: null, error: '', offset: 0, category: '' };
    investigationReturn = null;
  } else if (previousStateRevision !== view.stateRevision) {
    investigationState = { status: 'idle', response: null, error: '', offset: 0, category: investigationState.category ?? '' };
    if (investigationScope) {
      investigationScope = {
        ...investigationScope,
        snapshotRevision: view.snapshot?.revision,
        stateRevision: view.stateRevision,
      };
    }
    if (investigationReturn) {
      investigationReturn = {
        scope: {
          ...investigationReturn.scope,
          snapshotRevision: view.snapshot?.revision,
          stateRevision: view.stateRevision,
        },
        state: {
          status: 'idle', response: null, error: '', offset: 0,
          category: investigationReturn.state.category ?? '',
        },
      };
    }
  }
  if (view.snapshot) {
    idx = buildIndex(view.snapshot, view.agentAnalysis);
    focus = (!reset && focus && idx.get(focus.kind, focus.id)) || idx.root;
    projectedSelectionId = !reset && ['connection', 'external', 'unresolved'].includes(selected?.kind) ? selected.id : '';
    selected = (!reset && selected && idx.get(selected.kind, selected.id)) || focus;
    if (projectedSelectionId && page !== mapPage) {
      selected = projectCurrentGraph().items.get(projectedSelectionId) ?? focus;
      projectedSelectionId = '';
    }
  } else {
    idx = undefined;
    focus = undefined;
    selected = undefined;
    projectedSelectionId = '';
  }
  if (reset) {
    page = mapPage;
    activeRule = '';
    ruleId = '';
    offset = 0;
    filter = '';
    lensPages = {};
    graphMode = view.agentAnalysis?.groups?.length ? 'semantic' : 'structural';
    includeExternal = false;
    neighborhoodId = '';
    graphNodeLimit = 34;
    graphTransform = null;
    lensRepositoryWide = false;
  }
  if (fragment) {
    if (view.snapshot) restoreMapLink(fragment);
    else pendingMapFragment = fragment;
  }
  if (page === investigationPage && investigationScope) restoreInvestigationMapContext(investigationScope);
  if (selected) {
    try {
      selected = await ensureItemDetails(selected);
    } catch (error) {
      notice(error.message);
    }
  }
  if (page === investigationPage && view.snapshot) {
    if (projectedSelectionId) {
      currentGraph = projectCurrentGraph();
      selected = currentGraph.items.get(projectedSelectionId) ?? selected;
      projectedSelectionId = '';
    }
    investigationScope ??= captureInvestigationScope();
    if (investigationScope) await loadInvestigations(0);
    else {
      page = mapPage;
      render();
      showInvestigationScopeChoice();
    }
  } else {
    render();
  }
}

function restoreMapLink(fragment) {
  const fields = new URLSearchParams(fragment.slice(1));
  const id = fields.get('selection');
  if (!id) return;
  if (fields.get('repository') !== view.repositoryId) {
    pendingMapFragment = fragment;
    notice('This link belongs to another checkout. Open that repository and follow the link again.');
    return;
  }
  pendingMapFragment = '';
  const item = idx.getAny(id);
  projectedSelectionId = !item && /^(connection|external|unresolved):/.test(id) ? id : '';
  if (!item && !projectedSelectionId) {
    notice('The linked selection is missing from this snapshot.');
    return;
  }
  const isEdge = ['edge', 'relationship'].includes(item?.kind);
  const source = isEdge ? idx.getAny(item.record.sourceId) : null;
  const target = isEdge ? idx.getAny(item.record.targetId) : null;
  const impliedMode = [item, source, target].some(node => node?.kind === 'group') ? 'semantic' : 'structural';
  graphMode = fields.has('mode')
    ? (fields.get('mode') === 'semantic' ? 'semantic' : 'structural')
    : impliedMode;
  const linkedFocus = idx.getAny(fields.get('focus'));
  focus = linkedFocus && ['repository', 'package', 'component', 'directory', 'group', 'file', 'symbol'].includes(linkedFocus.kind)
    ? linkedFocus : source ?? item ?? idx.root;
  selected = item ?? focus;
  includeExternal = fields.get('external') === '1' || item?.record?.resolution === 'external';
  graphNodeLimit = Math.max(34, Math.min(200, Number(fields.get('limit')) || 34));
  neighborhoodId = fields.get('neighborhood') || (!fields.has('focus') && source ? id : '');
  activeRule = view.rules.find(entry => entry.rule.id === fields.get('rule'))?.rule.id ?? '';
  graphTransform = null;
  page = fields.get('view') === 'investigations' ? investigationPage : mapPage;
}

function syncMapLink() {
  if (!view.snapshot || !selected || pendingMapFragment) return;
  const selectionId = page === investigationPage
    ? investigationScope?.linkSelectionId ?? investigationScope?.mapSelectionId ?? selected.id
    : selected.id;
  const fragment = selectionFragment(view.repositoryId, selectionId, {
    focus: focus.id,
    mode: graphMode,
    external: includeExternal && '1',
    neighborhood: neighborhoodId,
    limit: graphNodeLimit > 34 && graphNodeLimit,
    rule: activeRule,
    view: page === investigationPage ? 'investigations' : false,
  });
  if (location.hash !== fragment) history.replaceState(null, '', fragment);
}

function showDialog(title, body, wide = false) {
  dialog.className = wide ? 'wide' : '';
  dialog.innerHTML = `<div class="dialog-head"><h2>${esc(title)}</h2><button class="icon-button" aria-label="Close dialog" ${action('close')}>${icon('x', 18)}</button></div>${body}`;
  if (!dialog.open) dialog.showModal();
}

async function displaySource(fileId, start = 1, end = 80) {
  const src = await request('source', { fileId, startLine: start, endLine: Math.min(end, start + 159) });
  const lines = src.text.split(/\r?\n/);
  showDialog(
    src.path,
    `<div class="source-head">${badge('Snapshot source', 'blue')} <span>Lines ${src.startLine}–${src.endLine}</span></div><div class="source-code">${lines.map((line, i) => `<div><span>${src.startLine + i}</span><code>${esc(line) || ' '}</code></div>`).join('')}</div><div class="dialog-actions">${src.startLine > 1 ? `<button class="button" ${action('source', fileId)} data-line="${Math.max(1, src.startLine - 80)}" data-end="${src.startLine - 1}">Previous lines</button>` : ''}${src.endLine < src.totalLines ? `<button class="button" ${action('source', fileId)} data-line="${src.endLine + 1}" data-end="${src.endLine + 80}">Next lines</button>` : ''}</div>`,
    true
  );
}

async function loadRuleSource(fileId) {
  const file = idx.files.get(fileId);
  if (!file || file.size > 65536) throw new Error('Rules must fit within 64 KiB.');
  const chunks = [];
  let start = 1;
  while (true) {
    const source = await request('source', { fileId, startLine: start, endLine: start + 399 });
    chunks.push(source.text);
    if (source.endLine >= source.totalLines) return chunks.join('\n');
    start = source.endLine + 1;
  }
}

function detailTarget(item) {
  if (!item) return null;
  if (['file', 'symbol', 'edge'].includes(item.kind)) return { kind: item.kind, id: item.id };
  if (['external', 'unresolved'].includes(item.kind) && item.record?.id)
    return { kind: 'edge', id: item.record.id };
  return null;
}

async function ensureItemDetails(item) {
  const target = view.snapshot && view.browser?.staged ? detailTarget(item) : null;
  if (!target || item.record?.detailState === 'full') return item;
  if (detailSnapshotRevision !== view.snapshot.revision) {
    detailCache.clear();
    detailSnapshotRevision = view.snapshot.revision;
  }
  const key = `${view.snapshot.revision}:${target.kind}:${target.id}`;
  let pending = detailCache.get(key);
  if (!pending) {
    pending = request('browser-detail', target);
    detailCache.set(key, pending);
  }
  let detail;
  try {
    detail = await pending;
  } catch (error) {
    detailCache.delete(key);
    throw error;
  }
  if (detail.snapshotRevision !== view.snapshot.revision)
    throw new Error('The repository changed while detail was loading. Refresh the map and retry.');
  return applyBrowserDetail(detail, item, idx);
}

function showSearch() {
  showDialog(
    'Search snapshot',
    `<div class="dialog-pad"><label class="searchbox">${icon('search')}<input id="search-query" autofocus placeholder="Find a component, file, or declaration…"></label><div id="search-results"></div></div>`
  );
  const input = document.querySelector('#search-query');
  const update = () => {
    const term = input.value.trim().toLowerCase();
    const hits = [...idx.items.values()].filter(x => x.kind !== 'edge' && x.kind !== 'repository'
      && [x.id, x.title, x.record.path, x.file?.path, x.role?.title].some(value => value?.toLowerCase().includes(term)));
    const exact = x => [x.id, x.record.path, x.title].some(value => value?.toLowerCase() === term);
    if (term) hits.sort((a, b) => Number(exact(b)) - Number(exact(a)));
    document.querySelector('#search-results').innerHTML =
      hits
        .slice(0, 35)
        .map(
          (x) =>
            `<button class="record" ${action('locate', x.id, x.kind)}>${icon(x.icon)}<span><strong>${esc(x.title)}</strong><small>${esc(x.kind)} · ${esc(x.record.path || x.file?.path || x.id)}</small></span></button>`
        )
        .join('') || '<p>No matches.</p>';
  };
  input.addEventListener('input', update);
  update();
  input.focus();
}

function showAgentRequest(item = selected) {
  const prompt = prepareAgentRequest(item, view.snapshot);
  showDialog(
    'Prepare coding-agent request',
    `<div class="dialog-pad"><p>Cthru does not invoke your chat agent from this browser. Copy this request into the coding-agent conversation that can access the repository.</p><textarea id="agent-request-text" class="agent-request-text" readonly>${esc(prompt)}</textarea><div class="dialog-actions">${button('Copy request', 'copy-agent', 'copy', 'button primary')}</div><p class="quiet">The agent uses Cthru's local command interface. No separate model API key is required.</p></div>`
  );
}

function showInvestigationRequest(record) {
  const prompt = prepareInvestigationRequest(record, investigationScope, view.snapshot);
  showDialog(
    'Prepare bounded investigation',
    `<div class="dialog-pad"><p>This request focuses the coding agent on one current queue item. Cthru does not invoke the agent from the browser.</p><textarea id="agent-request-text" class="agent-request-text" readonly>${esc(prompt)}</textarea><div class="dialog-actions">${button('Copy request', 'copy-agent', 'copy', 'button primary')}</div><p class="quiet">The queue is derived from shared workspace state. A valid analysis submission or source refresh updates it.</p></div>`,
    true
  );
}

function investigationMapContext() {
  return {
    mapSelectionId: selected?.id ?? 'repository',
    mapSelectionKind: selected?.kind ?? 'repository',
    mapFocusId: focus?.id ?? 'repository',
    mapFocusKind: focus?.kind ?? 'repository',
    mapMode: graphMode,
    mapExternal: includeExternal,
    mapNeighborhoodId: neighborhoodId,
    mapNodeLimit: graphNodeLimit,
  };
}

function restoreInvestigationMapContext(scope) {
  graphMode = scope.mapMode ?? graphMode;
  includeExternal = scope.mapExternal ?? includeExternal;
  neighborhoodId = scope.mapNeighborhoodId ?? '';
  graphNodeLimit = scope.mapNodeLimit ?? 34;
  focus = idx.get(scope.mapFocusKind, scope.mapFocusId) ?? idx.getAny(scope.mapFocusId) ?? idx.root;
  currentGraph = projectCurrentGraph();
  selected = idx.get(scope.mapSelectionKind, scope.mapSelectionId) ??
    idx.getAny(scope.mapSelectionId) ??
    currentGraph.items.get(scope.mapSelectionId) ??
    focus;
}

function captureInvestigationScope() {
  const selection = investigationQuerySelection(selected, idx, currentGraph);
  if (!selection) return null;
  const queryItem = idx.get(selection.kind, selection.id) ?? idx.getAny(selection.id);
  const context = investigationMapContext();
  return {
    ...selection,
    title: selected?.kind === 'connection' && queryItem
      ? `${selected.title} · ${queryItem.title}`
      : selected?.title || view.snapshot.name,
    ...context,
    linkSelectionId: selected?.kind === 'connection' ? selection.id : context.mapSelectionId,
    snapshotRevision: view.snapshot.revision,
    stateRevision: view.stateRevision,
  };
}

function showInvestigationScopeChoice() {
  const choices = investigationChoices(selected, idx, currentGraph);
  const source = idx.getAny(selected?.record?.source);
  const records = choices.slice(0, 20).map((choice) =>
    `<button type="button" class="record" ${action('investigation-scope', choice.id, choice.kind)}>${icon(choice.icon || 'arrow-right-left', 16)}<span><strong>${esc(choice.title)}</strong><small>${esc(choice.subtitle || choice.kind)} · one underlying record</small></span></button>`
  ).join('');
  const sourceChoice = source
    ? `<button type="button" class="record" ${action('investigation-scope', source.id, source.kind)}>${icon(source.icon, 16)}<span><strong>${esc(source.title)}</strong><small>Source area · includes all visible connection members in context</small></span></button>`
    : '';
  showDialog(
    'Choose investigation scope',
    `<div class="dialog-pad"><p>This canvas connection bundles ${choices.length} underlying records. Choose one record, or investigate the source area that contains the bundle.</p>${sourceChoice}${records}${choices.length > 20 ? `<p class="quiet">${choices.length - 20} additional members remain available through the source-area queue and connection inspector.</p>` : ''}</div>`,
    true
  );
}

async function openInvestigationQueue() {
  investigationReturn = null;
  investigationScope = captureInvestigationScope();
  if (!investigationScope) {
    // Opening from navigation sets the target page before this function runs. Keep the
    // existing map usable when an aggregate requires a choice and the picker is cancelled.
    page = mapPage;
    render();
    showInvestigationScopeChoice();
    return;
  }
  page = investigationPage;
  investigationState.category = '';
  await loadInvestigations(0);
}

async function loadInvestigations(offset = 0) {
  if (!view.snapshot || !investigationScope) return;
  const category = investigationState.category ?? '';
  const key = `${view.repositoryId}:${view.snapshot.revision}:${view.stateRevision}:${investigationScope.kind}:${investigationScope.id}:${category}:${offset}`;
  investigationState = {
    status: 'loading', response: null, error: '', offset,
    key, scopeTitle: investigationScope.title, category,
  };
  render();
  try {
    const response = await request('query', {
      collection: 'investigations',
      selection: { kind: 'auto', id: investigationScope.id },
      stateRevision: view.stateRevision,
      ...(category ? { category } : {}),
      offset,
      limit: 20,
    });
    if (page !== investigationPage || investigationState.key !== key) return;
    investigationState = {
      status: 'ready', response, error: '', offset,
      key, scopeTitle: investigationScope.title, category,
    };
  } catch (error) {
    if (page !== investigationPage || investigationState.key !== key) return;
    if (investigationNeedsWorkspaceRefresh(error)) {
      try {
        const previousSnapshot = view.snapshot.revision;
        let next = await request('updates', { repositoryId: view.repositoryId });
        if (!Object.hasOwn(next, 'snapshot')) {
          next = next.repositoryId === view.repositoryId && next.snapshotRevision === previousSnapshot
            ? { ...next, snapshot: view.snapshot, browser: view.browser }
            : await request('browser-state');
        }
        const changedSnapshot = next.repositoryId !== view.repositoryId ||
          next.snapshot?.revision !== previousSnapshot;
        await accept(next, changedSnapshot);
        notice(changedSnapshot
          ? 'The active snapshot changed. Open an investigation scope in the refreshed map.'
          : 'Workspace changes loaded. The investigation queue restarted at its first page.');
        return;
      } catch (refreshError) {
        error = refreshError;
      }
    }
    investigationState = {
      status: 'error', response: null, error: error.message, offset,
      key, scopeTitle: investigationScope.title, category,
    };
  }
  render();
}

function showOmittedNodes() {
  const omitted = currentGraph?.omittedNodes ?? [];
  showDialog(
    'Areas omitted by the display limit',
    `<div class="dialog-pad"><p>The map keeps a bounded number of nodes visible. Filter every omitted area by its full path or stable ID, then open it directly.</p><label class="searchbox">${icon('search')}<input id="omitted-filter" autofocus placeholder="Filter omitted paths and IDs…"></label><div id="omitted-results"></div><div id="omitted-pagination" class="dialog-actions"></div><div class="dialog-actions">${button('Search full snapshot', 'search', 'search')}${omitted.length ? button(`Reveal next ${Math.min(50, omitted.length)}`, 'show-omitted', 'eye', 'button primary') : ''}</div></div>`,
    true
  );
  const input = document.querySelector('#omitted-filter');
  const results = document.querySelector('#omitted-results');
  const pagination = document.querySelector('#omitted-pagination');
  const pageSize = 50;
  let page = 0;
  const details = omitted.map((node) => {
    const item = idx.get(node.kind, node.id) ?? idx.getAny(node.id);
    return {
      node,
      item,
      location: item?.record?.path || item?.file?.path || node.id,
    };
  });
  const update = () => {
    const term = input.value.trim().toLowerCase();
    const filtered = details.filter(({ node, location }) =>
      `${node.title} ${location} ${node.id} ${node.kind}`.toLowerCase().includes(term)
    );
    const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, pageCount - 1);
    const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
    results.innerHTML =
      visible
        .map(({ node, item, location }) => {
          const content = `${icon(item?.icon || 'circle-dot', 15)}<span><strong>${esc(node.title)}</strong><small>${esc(location)} · ${esc(node.kind)} · ${node.fileIds.length} files${node.scopeFileIds.length ? ` · ${node.scopeFileIds.length} in rule scope` : ''}</small></span>`;
          return item
            ? `<button class="record" ${action('drill-graph', item.id, item.kind)}>${content}</button>`
            : `<div class="record">${content}</div>`;
        })
        .join('') || '<p>No omitted areas match this filter.</p>';
    pagination.innerHTML = `<span class="quiet">${filtered.length ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, filtered.length)} of ${filtered.length}` : '0 results'}</span><button type="button" class="button" data-omitted-page="-1" ${page === 0 ? 'disabled' : ''}>Previous</button><button type="button" class="button" data-omitted-page="1" ${page >= pageCount - 1 ? 'disabled' : ''}>Next</button>`;
  };
  input.addEventListener('input', () => {
    page = 0;
    update();
  });
  pagination.addEventListener('click', (event) => {
    const control = event.target.closest('[data-omitted-page]');
    if (!control || control.disabled) return;
    page += Number(control.dataset.omittedPage);
    update();
  });
  update();
  input.focus();
}
function openPath() {
  showDialog(
    'Open repository',
    `<form id="open-form" class="dialog-pad"><p>Enter a directory on the machine running Cthru. The scanner reads its files without running the application.</p><label class="field">Local repository path<input name="path" required autofocus value="${esc(view.snapshot?.root ?? '')}" placeholder="C:\\dev\\my-project"></label><div class="form-error" role="alert"></div><div class="dialog-actions">${button('Cancel', 'close', null)}<button type="submit" class="button primary">${icon('folder-open')}Open repository</button></div></form>`
  );
  const form = document.querySelector('#open-form');
  form.elements.path.select();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    submit.textContent = 'Scanning…';
    try {
      const next = await request('open', { path: form.elements.path.value });
      dialog.close();
      await accept(next, true, pendingMapFragment);
    } catch (e) {
      form.querySelector('.form-error').textContent = e.message;
    } finally {
      submit.disabled = false;
      submit.textContent = 'Open repository';
    }
  };
}
function locate(item, drill) {
  if (!item) return;
  pendingMapFragment = '';
  if (dialog.open) dialog.close();
  if (prefersSemanticMode(item, idx)) graphMode = 'semantic';
  const parents = ancestry(item, idx);
  focus =
    drill &&
      ['file', 'component', 'package', 'directory', 'group', 'repository', 'symbol'].includes(
        item.kind
      )
      ? item
      : parents.at(-2) || idx.root;
  selected = item;
  page = mapPage;
  connectionLimit = 8;
  neighborhoodId = '';
  graphNodeLimit = 34;
  graphTransform = null;
  render();
  const map = document.querySelector('#map-window');
  if (map && map.getBoundingClientRect().bottom <= 0) map.scrollIntoView({ block: 'center' });
}

async function act(el) {
  const { action: a, id, kind } = el.dataset;
  let item = idx?.get(kind, id) ?? currentGraph?.items.get(id) ?? idx?.getAny(id);
  if (a === 'close') {
    if (dialog.open) dialog.close();
    return;
  }
  if (a === 'open') return openPath();
  if (a === 'mobile') {
    app.classList.toggle('nav-open');
    return;
  }
  if (a === 'agent' || a === 'agent-request') return showAgentRequest(item);
  if (a === 'investigation-agent') {
    const record = investigationState.response?.items?.find((entry) => entry.id === id);
    if (record) showInvestigationRequest(record);
    return;
  }
  if (!view.snapshot) return openPath();
  if (item && ['select', 'select-graph', 'locate', 'drill', 'drill-graph', 'investigation-locate'].includes(a))
    item = await ensureItemDetails(item);
  switch (a) {
    case 'page':
      lensPages = {};
      if (!(cats.includes(page) && cats.includes(id))) filter = '';
      page = id;
      offset = 0;
      app.classList.remove('nav-open');
      if (id === investigationPage) {
        await openInvestigationQueue();
      } else {
        render();
      }
      break;
    case 'copy-agent': {
      const text = document.querySelector('#agent-request-text')?.value;
      if (text) await navigator.clipboard.writeText(text);
      notice('Coding-agent request copied.');
      break;
    }
    case 'search':
      showSearch();
      break;
    case 'return-map':
      page = mapPage;
      if (investigationScope) restoreInvestigationMapContext(investigationScope);
      render();
      break;
    case 'return-investigation':
      if (investigationReturn) {
        investigationScope = investigationReturn.scope;
        investigationState = investigationReturn.state;
        investigationReturn = null;
        page = investigationPage;
        restoreInvestigationMapContext(investigationScope);
        const current = investigationScope.snapshotRevision === view.snapshot.revision &&
          investigationScope.stateRevision === view.stateRevision;
        if (current && investigationState.status === 'ready') render();
        else await loadInvestigations(0);
      }
      break;
    case 'investigation-scope':
      if (item) {
        const context = investigationMapContext();
        investigationScope = {
          kind: item.kind,
          id: item.id,
          title: `${selected?.title || 'Connection'} · ${item.title}`,
          ...context,
          linkSelectionId: item.id,
          snapshotRevision: view.snapshot.revision,
          stateRevision: view.stateRevision,
        };
        investigationState.category = '';
        if (dialog.open) dialog.close();
        page = investigationPage;
        await loadInvestigations(0);
      }
      break;
    case 'investigation-locate':
      if (item) {
        investigationReturn = {
          scope: { ...investigationScope },
          state: { ...investigationState },
        };
        locate(item, false);
      }
      break;
    case 'investigation-retry':
      await loadInvestigations(investigationState.offset ?? 0);
      break;
    case 'investigation-page':
      if (!el.disabled) await loadInvestigations(Number(id));
      break;
    case 'investigation-category':
      investigationState.category = id;
      await loadInvestigations(0);
      break;
    case 'select':
    case 'select-graph':
      if (item) {
        pendingMapFragment = '';
        if (prefersSemanticMode(item, idx)) graphMode = 'semantic';
        selected = item;
        connectionLimit = 8;
        render();
      }
      break;
    case 'locate':
      locate(item, false);
      break;
    case 'drill':
    case 'drill-graph':
      locate(item, true);
      break;
    case 'graph-mode':
      graphMode = id;
      graphNodeLimit = 34;
      graphTransform = null;
      render();
      break;
    case 'more-edges':
      connectionLimit += 20;
      render();
      break;
    case 'prev-layer':
    case 'next-layer':
      offset += a === 'prev-layer' ? -40 : 40;
      render();
      break;
    case 'graph-fit':
      graphController?.fit();
      break;
    case 'graph-zoom-in':
      graphController?.zoom(1.15);
      break;
    case 'graph-zoom-out':
      graphController?.zoom(0.87);
      break;
    case 'toggle-external':
      includeExternal = !includeExternal;
      graphNodeLimit = 34;
      graphTransform = null;
      render();
      break;
    case 'show-omitted':
      graphNodeLimit = Math.min(200, graphNodeLimit + 50);
      if (dialog.open) dialog.close();
      graphTransform = null;
      render();
      break;
    case 'inspect-omitted':
      showOmittedNodes();
      break;
    case 'focus-neighborhood':
      neighborhoodId = neighborhoodId ? '' : selected?.id;
      graphTransform = null;
      render();
      break;
    case 'lens-context':
      lensPages = {};
      lensRepositoryWide = id === 'repository';
      render();
      break;
    case 'lens-page':
      lensPages[kind] = Number(id);
      render();
      document.querySelector(`[data-lens-list="${kind}"]`)?.scrollIntoView({ block: 'start' });
      break;
    case 'source':
      await displaySource(id, Number(el.dataset.line) || 1, Number(el.dataset.end) || 80);
      break;
    case 'refresh':
    case 'rescan':
      if (view.scannerVersion !== SCANNER_VERSION) {
        notice('Restart the local Cthru service to load the current scanner.');
        break;
      }
      if (busy) break;
      busy = true;
      el.disabled = true;
      el.textContent = a === 'rescan' ? 'Rescanning…' : 'Loading updates…';
      try {
        if (a === 'refresh') {
          let next = await request('updates', { repositoryId: view.repositoryId });
          if (!Object.hasOwn(next, 'snapshot')) {
            next = next.repositoryId === view.repositoryId && next.snapshotRevision === view.snapshot?.revision
              ? { ...next, snapshot: view.snapshot, browser: view.browser }
              : await request('browser-state');
          }
          await accept(next, next.repositoryId !== view.repositoryId);
          notice('Loaded saved analysis and workspace rules.');
        } else {
          const active = await request('health');
          if (active.repositoryId !== view.repositoryId) {
            await accept(await request('browser-state'), true);
            notice('The active checkout changed. Its saved map is now open.');
          } else {
            await accept(await request('refresh', { revision: active.snapshotRevision }));
            notice('Repository source rescanned.');
          }
        }
      } finally {
        busy = false;
        if (el.isConnected) render();
      }
      break;
    case 'rule':
      page = 'Rules';
      ruleId = id;
      activeRule = id;
      if (dialog.open) dialog.close();
      render();
      break;
    case 'scope-map':
      page = mapPage;
      activeRule = id;
      locate(idx.root, true);
      break;
    case 'clear-scope':
      activeRule = '';
      graphNodeLimit = 34;
      render();
      break;
    case 'edit-rule':
    case 'new-rule':
    case 'example-rule':
    case 'import-rule': {
      const entry = a === 'edit-rule' ? view.rules.find((r) => r.rule.id === id) : null;
      const raw =
        a === 'example-rule'
          ? (await request('example')).raw
          : a === 'import-rule'
            ? await loadRuleSource(id)
            : entry?.diskRaw ?? entry?.raw;
      await openRuleEditor({
        dialog,
        view,
        entry,
        raw,
        request,
        notice,
        async onSave(next, savedId) {
          page = 'Rules';
          ruleId = typeof savedId === 'string' ? savedId : next.rules.at(-1)?.rule.id;
          activeRule = ruleId;
          if (dialog.open) dialog.close();
          await accept(next);
        },
      });
      break;
    }
    case 'explain': {
      el.disabled = true;
      el.textContent = 'Investigating source…';
      const original = view;
      try {
        const entry = await request('explain', { selection: { kind, id }, force: true });
        if (view === original) {
          view.explanations[JSON.stringify([kind, id])] = entry;
          render();
        }
      } catch (error) {
        if (view === original) await accept(await request('browser-state'));
        throw error;
      } finally {
        if (el.isConnected) render();
      }
      break;
    }
  }
}
document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  event.preventDefault();
  act(el).catch((error) => notice(error.message));
});
document.addEventListener('dblclick', (event) => {
  const el = event.target.closest('.arch-node');
  if (el) {
    const item = currentGraph?.items.get(el.dataset.nodeId) ?? idx.getAny(el.dataset.nodeId);
    ensureItemDetails(item)
      .then((detailed) => locate(detailed, true))
      .catch((error) => notice(error.message));
  }
});
app.addEventListener('input', (event) => {
  if (event.target.id === 'lens-search') {
    filter = event.target.value;
    lensPages = {};
    offset = 0;
    render();
    const input = document.querySelector('#lens-search');
    input.focus();
    input.setSelectionRange(filter.length, filter.length);
  }
});
document.addEventListener('cthru:rule-preview', (event) => {
  if (!event.detail?.evaluation || !event.detail?.container) return;
  renderRulePreviewGraph(event.detail.container, view.snapshot, event.detail.evaluation, idx, {
    analysis: view.agentAnalysis,
    mode: graphMode,
  });
});
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  }
});
window.addEventListener('hashchange', () => {
  if (view?.snapshot) {
    restoreMapLink(location.hash);
    ensureItemDetails(selected)
      .then(async (detailed) => {
        selected = detailed;
        investigationScope = null;
        if (page === investigationPage) {
          if (projectedSelectionId) {
            currentGraph = projectCurrentGraph();
            selected = currentGraph.items.get(projectedSelectionId) ?? selected;
            projectedSelectionId = '';
          }
          investigationScope = captureInvestigationScope();
          if (investigationScope) await loadInvestigations(0);
          else {
            page = mapPage;
            render();
            showInvestigationScopeChoice();
          }
        } else render();
      })
      .catch((error) => {
        notice(error.message);
        render();
      });
  }
});
request('browser-state')
  .then((data) => accept(data, true, location.hash))
  .catch((error) => {
    app.innerHTML = '<p class="startup">' + esc(error.message) + '</p>';
  });

function nav(label, glyph, id, count) {
  return `<button class="nav-item ${page === label ? 'active' : ''}" ${action('page', label)}>
    ${icon(glyph, 17)}<span>${esc(label)}</span>${count != null ? `<small>${count}</small>` : ''}</button>`;
}


function staleExplanations() {
  const stale = Object.values(view.explanations ?? {}).filter(entry => entry.stale);
  if (!stale.length) return '';
  const links = stale.map(entry => {
    const item = idx.get(entry.selection.kind,entry.selection.id);
    return item ? button(item.title,'locate',item.icon,'text-link',item.id,item.kind) : `<p>${esc(entry.result.title)} · removed from snapshot</p>`;
  });
  return `<details class="warning-details"><summary>${stale.length} cached explanation(s) need refresh</summary>${links.join('')}</details>`;
}

function render() {
  resize.disconnect();
  const s = view.snapshot;
  const navOpen = app.classList.contains('nav-open');
  app.className = navOpen ? 'shell nav-open' : 'shell';
  const stamp = s ? revision(s.revision) : '';
  app.innerHTML = `<aside class="sidebar">
    <div class="brand"><img src="/favicon.svg" alt=""><strong>Cthru</strong></div>
    <div class="side-inner"><div class="nav-label">Repository</div>
    <button class="repo-switch" ${action('open')}><span class="repo-icon">${icon('folder-git-2', 18)}</span><strong>${esc(s?.name || 'Open repository')}</strong>${icon('chevrons-up-down', 14)}</button>
    <div class="nav-label">Workspace</div>${nav(mapPage, 'network')}${nav(investigationPage, 'list-todo', null, investigationState.response?.total)}${nav('Rules', 'notebook-tabs', null, view.rules?.length || 0)}
    <div class="nav-label views-label">Poteto views</div>${cats.map((c, i) => nav(c, catIcons[i])).join('')}</div>
    <div class="side-bottom"><button ${action('agent')}><span class="tile violet">${icon('bot', 17)}</span><span><b>Use coding agent</b><small>${view.agentAnalysis?.roles?.length ?? 0} roles · ${view.agentAnalysis?.groups?.length ?? 0} groups</small></span>${icon('chevron-right', 14)}</button></div></aside>
    <div class="main-shell"><header class="topbar"><div class="row"><button class="icon-button mobile-menu" aria-label="Toggle navigation" ${action('mobile')}>${icon('menu')}</button>${icon('panels-top-left', 16)}<span>Workspace</span><b>/</b><strong>${esc(s?.name || 'Repositories')}</strong></div><span class="local-status"><i></i> Local workspace</span></header>
    <main><div class="page-head"><div><h1>${esc(page)}</h1><p>${esc(descriptions[page])}</p></div><div class="page-actions">${s && page === mapPage && investigationReturn ? button('Back to investigation', 'return-investigation', 'arrow-left') : ''}${s && page === mapPage ? button('Needs investigation', 'page', 'list-todo', 'button', investigationPage) : ''}${s ? button('Refresh', 'refresh', 'refresh-cw') + button('Rescan source', 'rescan', 'scan-line') : ''}${button('Open repository', 'open', 'folder-open', 'button primary')}</div></div>
    ${view.initialError ? `<div class="alert">Scan needs attention · ${esc(view.initialError)}</div>` : ''}
    ${view.scannerVersion !== SCANNER_VERSION ? '<div class="alert">This map was served by a different scanner version. Restart the local Cthru service to load the current scanner.</div>' : ''}
    ${(view.ruleErrors || []).map((e) => `<div class="alert">Rule needs attention · ${esc(e)}</div>`).join('')}
    ${view.validationErrors?.length ? `<details class="warning-details"><summary>Recent rejected agent updates (${view.validationErrors.length})</summary>${view.validationErrors.slice(-3).map((e) => `<p>${esc(e.code ?? '')} ${esc(e.error ?? e.message ?? e)}</p>`).join('')}</details>` : ''}
    ${staleExplanations()}
    ${s?.warnings?.length ? `<details class="warning-details"><summary>${s.warnings.length} scanner notice(s)</summary>${s.warnings.map((x) => `<p>${esc(x.path || '')} ${esc(x.message ?? x)}</p>`).join('')}</details>` : ''}
    ${!s ? '<section class="panel empty">Open a local JavaScript or TypeScript repository to start a map.</section>' : page === mapPage ? mapContent(s) : page === investigationPage ? renderInvestigations(investigationState, idx) : page === 'Rules' ? renderRules(view, ruleId) : renderLens(view, page, lensRepositoryWide ? idx.root : selected, idx, { filter, pages: lensPages, repositoryWide: lensRepositoryWide })}
    </main><footer><span>Cthru <b>/</b> Repository explorer</span>${s ? `<span>${icon('git-commit-horizontal', 14)} Snapshot <code>${esc(stamp)}</code></span>` : ''}</footer></div>`;
  if (page === mapPage && s) {
    const canvas = document.querySelector('#map-window');
    observedWidth = 0;
    resize.observe(canvas);
    drawGraph();
  }
  syncMapLink();
}

function metric(label, value, glyph, tone) {
  return `<div class="metric"><span class="metric-icon ${tone}">${icon(glyph, 19)}</span><div><small>${esc(label)}</small><strong>${Number(value).toLocaleString()}</strong></div></div>`;
}

function currentRuleEvaluation() {
  return view.rules.find((entry) => entry.rule.id === activeRule)?.evaluation ?? null;
}

function architectureAncestry(item) {
  if (graphMode !== 'semantic' || !item || !['file', 'symbol'].includes(item.kind))
    return ancestry(item, idx);
  const fileId = item.kind === 'file' ? item.id : item.file?.id;
  const groups = view.agentAnalysis?.groups ?? [];
  const candidates = groups.filter((group) => group.fileIds.includes(fileId));
  if (!candidates.length) return ancestry(item, idx);
  const byId = new Map(groups.map((group) => [group.id, group]));
  const chainFor = (group) => {
    const chain = [];
    const seen = new Set();
    let current = group;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      chain.unshift(idx.get('group', current.id));
      current = current.parentId === 'repository' ? null : byId.get(current.parentId);
    }
    return chain.filter(Boolean);
  };
  const chain = candidates.map(chainFor).sort((a, b) => b.length - a.length)[0];
  const file = item.kind === 'file' ? item : idx.get('file', fileId);
  return [idx.root, ...chain, file, ...(item.kind === 'symbol' ? [item] : [])].filter(Boolean);
}

function projectCurrentGraph() {
  return projectGraph({
    snapshot: view.snapshot,
    analysis: view.agentAnalysis,
    idx,
    focus,
    mode: graphMode,
    includeExternal,
    neighborhoodId,
    overlay: currentRuleEvaluation(),
    maxNodes: graphNodeLimit,
  });
}

function mapContent(s) {
  const crumbs = architectureAncestry(focus)
    .map(
      (item, position) =>
        `${position ? icon('chevron-right', 12) : ''}<button ${action('drill-graph', item.id, item.kind)}>${esc(item.title)}</button>`
    )
    .join('');
  const scope = view.rules.find((entry) => entry.rule.id === activeRule);
  currentGraph = projectCurrentGraph();
  if (projectedSelectionId) {
    const projected = currentGraph.items.get(projectedSelectionId);
    if (projected) selected = projected;
    else notice('The linked connection or context node is no longer visible at this level.');
    projectedSelectionId = '';
  }
  const hasSemantic = Boolean(view.agentAnalysis?.groups?.length || view.agentAnalysis?.relationships?.length);
  const selectedFileIds = new Set(fileIdsFor(selected, s));
  const selectedOwners = currentGraph.nodes.filter((node) =>
    node.fileIds.some((fileId) => selectedFileIds.has(fileId))
  );
  const neighborhoodAvailable = Boolean(
    neighborhoodId ||
      currentGraph.nodes.some((node) => node.id === selected?.id) ||
      currentGraph.edges.some(
        (edge) => edge.id === selected?.id || edge.members.includes(selected?.id)
      ) ||
      (!['repository', 'edge', 'relationship', 'connection'].includes(selected?.kind) &&
        selectedOwners.length === 1)
  );
  const neighborhoodControl = `<button type="button" class="subtle-button ${neighborhoodId ? 'chosen' : ''}" ${action('focus-neighborhood')}${neighborhoodAvailable ? '' : ' disabled title="Select a visible node or connection first"'}>${icon('focus')}${neighborhoodId ? 'Show all' : 'Neighbors'}</button>`;
  const summary = [
    currentGraph.omittedScopeFileIds.length
      ? `${currentGraph.omittedScopeFileIds.length} scoped files omitted by the ${graphNodeLimit}-node display limit`
      : '',
    currentGraph.filteredScopeFileIds.length
      ? `${currentGraph.filteredScopeFileIds.length} scoped files outside this neighborhood`
      : '',
    currentGraph.hiddenNodes ? `${currentGraph.hiddenNodes} nodes omitted by the display limit` : '',
    currentGraph.hiddenEdges ? `${currentGraph.hiddenEdges} relationships omitted with those nodes` : '',
    currentGraph.neighborhood?.unresolved
      ? 'The selected item is not visible at this level; neighborhood filtering was not applied'
      : '',
    currentGraph.hiddenInternal ? `${currentGraph.hiddenInternal} internal references summarized by their node` : '',
    currentGraph.hiddenExternal ? `${currentGraph.hiddenExternal} external references hidden` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return `<div class="metrics">${metric('Components', s.components.length, 'boxes', 'violet')}${metric('Files', s.files.length, 'files', 'blue')}${metric('Declarations', s.declarationCount ?? s.files.reduce((sum, file) => sum + (file.symbolCount ?? file.symbols.length), 0), 'braces', 'teal')}${metric('Directed relationships', (s.importReferenceCount ?? s.edges.length) + (view.agentAnalysis?.relationships?.length ?? 0), 'git-pull-request', 'amber')}</div>
    ${scope ? `<div class="scope-strip">${icon('focus', 16)} Rule scope · ${esc(scope.rule.title)} ${button('Clear', 'clear-scope', 'x', 'subtle-button')}</div>` : ''}
    <div class="workbench"><div class="map-column"><section class="panel map-panel"><header class="panel-head"><span>${icon('workflow', 17)} Directed architecture</span><div class="switcher"><button ${action('graph-mode', 'structural')} class="${graphMode === 'structural' ? 'chosen' : ''}">Structural</button><button ${action('graph-mode', 'semantic')} class="${graphMode === 'semantic' ? 'chosen' : ''}" ${hasSemantic ? '' : 'disabled'}>Semantic</button></div></header>
    <div class="map-toolbar"><div class="crumbs">${icon('layers', 14)}${crumbs}</div><div class="graph-tools">${button(includeExternal ? 'Hide external' : 'External', 'toggle-external', 'package-open', includeExternal ? 'subtle-button chosen' : 'subtle-button')}${neighborhoodControl}${button('', 'graph-fit', 'scan', 'icon-button')}${button('', 'search', 'search', 'icon-button')}</div></div>
    <div id="map-window" aria-label="Directed architecture graph"></div>
    <div class="map-foot"><span class="legend"><i class="dependency-line"></i>Extracted dependency <i class="agent-line"></i>Agent relationship ${scope ? '<b class="legend-node scope-key"></b>Rule coverage' : ''}</span><div class="zoom">${button('', 'graph-zoom-out', 'minus', 'icon-button')}${button('Fit', 'graph-fit', null, 'subtle-button')}${button('', 'graph-zoom-in', 'plus', 'icon-button')}</div></div></section>
    ${summary ? `<div class="graph-summary"><span>${icon('info', 14)} ${esc(summary)}</span>${currentGraph.hiddenNodes ? button('Inspect omissions', 'inspect-omitted', 'list-tree', 'subtle-button') : ''}${currentGraph.hiddenNodes && graphNodeLimit < 200 ? button(`Reveal ${Math.min(50, currentGraph.hiddenNodes)} more`, 'show-omitted', 'eye', 'subtle-button') : ''}</div>` : ''}${connections(s)}</div>${inspector(view, selected, idx)}</div>`;
}

function connections() {
  const related = graphConnectionsForSelection(currentGraph, selected, idx, focus);
  const shown = related.slice(0, connectionLimit);
  return `<section class="panel connections"><header class="panel-head"><span>${icon('git-pull-request', 17)} Visible dependencies <small>${related.length}</small></span></header>${
    shown.length
      ? `<div class="edge-rows">${shown
          .map((edge) => {
            const source = currentGraph.items.get(edge.source);
            const target = currentGraph.items.get(edge.target);
            const label = edge.mixedOperation
              ? `${edge.count} ${edge.type} · mixed operations`
              : edge.operation || `${edge.count} ${edge.type}`;
            return `<button class="edge-row ${selected.id === edge.id || edge.members?.includes(selected.id) ? 'chosen' : ''}" ${action('select-graph', edge.id, 'connection')}><span>${esc(source?.title ?? edge.source)}</span>${icon('arrow-right', 14)}<span>${esc(target?.title ?? edge.target)}</span><small>${esc(label)}</small></button>`;
          })
          .join('')}</div>`
      : '<p class="empty">No directed relationships at this level.</p>'
  }${related.length > connectionLimit ? button('Show more connections', 'more-edges', 'chevron-down', 'more') : ''}</section>`;
}

function drawGraph() {
  const host = document.querySelector('#map-window');
  if (!host || !currentGraph) return;
  graphController = mountArchitectureGraph(host, currentGraph, {
    selectedId: graphSelectionId(currentGraph, selected, idx),
    transform: graphTransform,
    onTransform(next) {
      graphTransform = next;
    },
  });
}
