import './style.css';
import { scanProgressLabel } from '../scan-progress.js';
import './graph.css';
import './investigations.css';
import './lenses.css';
import './inspector.css';
import './rule-view.css';
import './user-guide.css';
import './design-editor.css';
import { selectionFragment } from '../viewer-link.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import {
  captureMapViewState,
  mapHistoryEntry,
  restorableMapState,
  restoredMapSettings,
  withMapHistory,
} from './map-history.js';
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
import { renderRules, openRuleEditor, ruleSelection } from './rule-view.js';
import { openDeliveryPreview } from './poteto-delivery.js';
import { renderLens } from './lenses.js';
import { prepareAgentRequest } from './agent-request.js';
import { renderUserGuide } from './user-guide.js';
import { openWorkflowTrace } from './workflow-trace.js';
import { openChangeReview } from './change-review.js';
import { showDesignEditor, dismissDesignForm } from './design-host.js';
import {
  investigationChoices,
  investigationNeedsWorkspaceRefresh,
  investigationQuerySelection,
  prepareInvestigationRequest,
  renderInvestigations,
} from './investigations.js';
import {
  fileIdsFor,
  edgeDisplayLabel,
  graphConnectionsForSelection,
  graphNodeAction,
  graphSelectionId,
  mountArchitectureGraph,
  projectGraph,
  renderRulePreviewGraph,
} from './graph.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const mapPage = 'Architecture map';
const investigationPage = 'Needs investigation';
const designPage = 'Architecture design';
const defaultGraphNodes = 14;
let view, idx, focus, selected;
let projectedSelectionId = '';
let lensPages = {};
let ruleDependencyPages = {};
let lensRuleId = '';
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
  allAreas = false,
  includeExternal = false,
  neighborhoodId = '',
  graphNodeLimit = defaultGraphNodes,
  graphTransform = null,
  graphController = null,
  currentGraph = null,
  lensRepositoryWide = false;
let workbenchPane = 'map';
let actionGeneration = 0;
let mapHistorySession = newMapHistorySession();
let restoringMapHistory = false;
let mapHistoryTimer = null;
let revealOnDraw = false;
let designEntryFocusId = '';
let designStartModule = false;
let totalsExpanded = false;
let pendingMapFragment = '';
let brokenLink = null;
let switchedCheckout = '';
let reviewOpen = false;
let pendingReviewRequest = '';
let investigationScope = null;
let investigationState = { status: 'idle', response: null, error: '', offset: 0, category: '' };
let investigationReturn = null;
let ruleMaintenance = { status: 'idle', response: null, error: '', offset: 0 };
let ruleMaintenanceGeneration = 0;
let detailSnapshotRevision = '';
const detailCache = new Map();
const narrowNavigation = window.matchMedia('(max-width: 740px)');
const resize = new ResizeObserver((entries) => {
  const width = Math.floor(entries[0].contentRect.width);
  if (width && width !== observedWidth) {
    observedWidth = width;
    drawGraph();
  }
});

function newMapHistorySession() {
  return globalThis.crypto?.randomUUID?.() ?? (Date.now() + ':' + Math.random());
}

function captureMapState() {
  if (!view?.snapshot || page !== mapPage || !focus || !selected) return null;
  return captureMapViewState({
    repositoryId: view.repositoryId,
    snapshotRevision: view.snapshot.revision,
    focus,
    selection: selected,
    graphMode,
    allAreas,
    includeExternal,
    neighborhoodId,
    graphNodeLimit,
    graphTransform,
    activeRule,
    workbenchPane,
    connectionLimit,
    totalsExpanded,
    scrollY: window.scrollY,
  });
}

function currentMapHistoryEntry() {
  const entry = mapHistoryEntry(history.state, mapHistorySession);
  return restorableMapState(entry, {
    session: mapHistorySession,
    repositoryId: view?.repositoryId,
    snapshotRevision: view?.snapshot?.revision,
  })
    ? entry
    : null;
}

function replaceMapHistoryState(url = location.href) {
  if (!view?.snapshot || pendingMapFragment) return;
  const current = mapHistoryEntry(history.state, mapHistorySession);
  history.replaceState(
    withMapHistory(history.state, {
      session: mapHistorySession,
      depth: current?.depth ?? 0,
      map: captureMapState(),
    }),
    '',
    url
  );
}

function scheduleMapHistoryState() {
  if (page !== mapPage || restoringMapHistory || pendingMapFragment) return;
  clearTimeout(mapHistoryTimer);
  mapHistoryTimer = setTimeout(() => {
    mapHistoryTimer = null;
    replaceMapHistoryState();
  }, 120);
}

function flushMapHistoryState() {
  clearTimeout(mapHistoryTimer);
  mapHistoryTimer = null;
  replaceMapHistoryState();
}

function beginMapHistoryNavigation() {
  flushMapHistoryState();
  const depth = (currentMapHistoryEntry()?.depth ?? 0) + 1;
  history.pushState(
    withMapHistory(history.state, { session: mapHistorySession, depth, map: null }),
    '',
    location.href
  );
}

function resetMapHistory() {
  clearTimeout(mapHistoryTimer);
  mapHistoryTimer = null;
  mapHistorySession = newMapHistorySession();
  restoringMapHistory = false;
}

async function restoreMapHistory(map, generation) {
  await ensureIndexedItem(map.focus.kind, map.focus.id);
  await ensureIndexedItem(map.selection.kind, map.selection.id);
  const targetFocus = idx.get(map.focus.kind, map.focus.id);
  if (!targetFocus) return false;
  let restoredSelection =
    idx.get(map.selection.kind, map.selection.id) ?? idx.getAny(map.selection.id);
  try {
    if (restoredSelection) restoredSelection = await ensureItemDetails(restoredSelection);
  } catch (error) {
    if (generation !== actionGeneration) return false;
    notice(error.message);
  }
  if (generation !== actionGeneration) return false;
  pendingMapFragment = '';
  page = mapPage;
  focus = targetFocus;
  selected = restoredSelection ?? focus;
  projectedSelectionId = restoredSelection ? '' : map.selection.id;
  const settings = restoredMapSettings(map, {
    defaultGraphNodes,
    ruleIds: view.rules.map((entry) => entry.rule.id),
  });
  graphMode = settings.graphMode;
  allAreas = settings.allAreas;
  includeExternal = settings.includeExternal;
  neighborhoodId = settings.neighborhoodId;
  graphNodeLimit = settings.graphNodeLimit;
  graphTransform = settings.graphTransform;
  activeRule = settings.activeRule;
  workbenchPane = settings.workbenchPane;
  connectionLimit = settings.connectionLimit;
  totalsExpanded = settings.totalsExpanded;
  currentGraph = projectCurrentGraph();
  selected = restoredSelection ?? currentGraph.items.get(map.selection.id) ?? focus;
  projectedSelectionId = '';
  revealOnDraw = false;
  const restoredScroll = settings.scrollY;
  render();
  requestAnimationFrame(() => {
    if (generation !== actionGeneration) return;
    window.scrollTo(0, restoredScroll);
    replaceMapHistoryState();
  });
  return true;
}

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
            inventoryRevision: view?.snapshot?.inventoryRevision,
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

async function accept(next, reset = false, fragment = '', revealVerification = false) {
  lastProjection = null;
  const previousSnapshotRevision = view?.snapshot?.revision;
  const previousRepositoryId = view?.repositoryId;
  const previousInventory = view?.snapshot?.inventoryRevision;
  const previousStateRevision = view?.stateRevision;
  view = next;
  const snapshotChanged =
    previousSnapshotRevision !== view.snapshot?.revision ||
    previousInventory !== view.snapshot?.inventoryRevision ||
    previousRepositoryId !== view.repositoryId;
  const stateChanged = !snapshotChanged && previousStateRevision !== view.stateRevision;
  if (snapshotChanged || reset) resetMapHistory();
  if (snapshotChanged || stateChanged) {
    ruleMaintenanceGeneration++;
    ruleMaintenance = { status: 'idle', response: null, error: '', offset: 0 };
  }
  if (snapshotChanged) {
    workbenchPane = 'map';
    detailCache.clear();
    detailSnapshotRevision = view.snapshot?.revision ?? '';
    investigationScope = null;
    investigationState = { status: 'idle', response: null, error: '', offset: 0, category: '' };
    investigationReturn = null;
  } else if (stateChanged) {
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
    if (!reset && previousRepositoryId === view.repositoryId) {
      for (const item of [focus, selected]) {
        if (item?.kind !== 'symbol') continue;
        try { await ensureIndexedItem('symbol', item.id); }
        catch (error) { notice(error.message); }
      }
    }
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
    switchedCheckout = '';
    brokenLink = null;
    page = mapPage;
    reviewOpen = false;
    pendingReviewRequest = '';
    activeRule = '';
    ruleId = '';
    offset = 0;
    filter = '';
    lensPages = {};
    ruleDependencyPages = {};
    lensRuleId = '';
    graphMode = view.agentAnalysis?.groups?.length ? 'semantic' : 'structural';
    allAreas = false;
    includeExternal = false;
    neighborhoodId = '';
    graphNodeLimit = defaultGraphNodes;
    graphTransform = null;
    lensRepositoryWide = false;
  }
  if (fragment) {
    if (view.snapshot) {
      await restoreSelection(fragment);
    }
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
    if (investigationScope) await loadInvestigations(stateChanged ? 0 : investigationState.offset ?? 0);
    else {
      page = mapPage;
      render();
      showInvestigationScopeChoice();
    }
  } else {
    render(revealVerification);
    if (fragment && reviewOpen && view.snapshot && !pendingMapFragment)
      await openCurrentReview({ requestId: pendingReviewRequest });
    if (page === 'Rules' && (snapshotChanged || stateChanged) && view.potetoProject?.profile)
      await loadRuleMaintenance(0);
  }
}

async function loadRuleMaintenance(requestedOffset = 0) {
  const generation = ++ruleMaintenanceGeneration;
  if (!view?.potetoProject?.profile) {
    ruleMaintenance = { status: 'unavailable', response: null, error: '', offset: 0 };
    render();
    return;
  }
  const requestedRevision = view.stateRevision;
  ruleMaintenance = { status: 'loading', response: ruleMaintenance.response, error: '', offset: requestedOffset };
  render();
  try {
    const response = await request('poteto-maintenance', {
      stateRevision: requestedRevision,
      offset: requestedOffset,
      limit: 200,
    });
    if (generation !== ruleMaintenanceGeneration || view.stateRevision !== requestedRevision) return;
    ruleMaintenance = { status: 'ready', response, error: '', offset: requestedOffset };
  } catch (error) {
    if (generation !== ruleMaintenanceGeneration || view.stateRevision !== requestedRevision) return;
    ruleMaintenance = { status: 'error', response: null, error: error.message, offset: requestedOffset };
  }
  render();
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
    brokenLink = { id, fragment };
    const parent = idx.getAny(fields.get('focus'));
    selected = focus = (parent && !['relationship','edge'].includes(parent.kind)) ? parent : idx.root;
    page = mapPage;
    graphTransform = null;
    neighborhoodId = '';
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
  allAreas = fields.get('areas') === 'all' || (!fields.has('areas') && Boolean(projectedSelectionId));
  revealOnDraw = true;
  includeExternal = fields.get('external') === '1' || item?.record?.resolution === 'external';
  graphNodeLimit = Math.max(defaultGraphNodes, Math.min(200, Number(fields.get('limit')) || defaultGraphNodes));
  neighborhoodId = fields.get('neighborhood') || (!fields.has('focus') && source ? id : '');
  activeRule = view.rules.find(entry => entry.rule.id === fields.get('rule'))?.rule.id ?? '';
  graphTransform = null;
  reviewOpen = fields.get('view') === 'review';
  pendingReviewRequest = reviewOpen ? fields.get('request') ?? '' : '';
  page = fields.get('view') === 'investigations' ? investigationPage : fields.get('view') === 'design' ? designPage : mapPage;
  lensRepositoryWide = false;
  filter = '';
  lensRuleId = '';
  lensPages = {};
  if (fields.get('view') === 'lens' && cats.includes(fields.get('lens'))) {
    page = fields.get('lens');
    lensRepositoryWide = fields.get('scope') === 'repository';
    lensRuleId = view.rules.find(entry => entry.rule.id === fields.get('lensRule'))?.rule.id ?? '';
    for (const pair of (fields.get('pages') ?? '').split(',').slice(0, 20)) {
      const match = /^([a-z-]{1,40}):(\d{1,6})$/.exec(pair);
      if (match) lensPages[match[1]] = Number(match[2]);
    }
    if (projectedSelectionId) {
      selected = projectCurrentGraph().items.get(projectedSelectionId) ?? focus;
      if (selected === focus) notice('This connection is no longer visible. Showing its parent.');
      projectedSelectionId = '';
    }
  }
}

function syncMapLink() {
  if (!view.snapshot || !selected || pendingMapFragment) return;
  const selectionId = page === investigationPage
    ? investigationScope?.linkSelectionId ?? investigationScope?.mapSelectionId ?? selected.id
    : selected.id;
  const fragment = selectionFragment(view.repositoryId, selectionId, {
    focus: focus.id,
    mode: graphMode,
    areas: allAreas ? 'all' : 'main',
    external: includeExternal && '1',
    neighborhood: neighborhoodId,
    limit: graphNodeLimit > defaultGraphNodes && graphNodeLimit,
    rule: activeRule,
    view: reviewOpen ? 'review' : page === investigationPage ? 'investigations' : page === designPage ? 'design' : cats.includes(page) ? 'lens' : false,
    ...(cats.includes(page) && {
      lens: page, scope: lensRepositoryWide ? 'repository' : 'selection', lensRule: lensRuleId,
      pages: !filter && Object.entries(lensPages).map(([name, n]) => name + ':' + n).join(','),
    }),
    request: reviewOpen && pendingReviewRequest || false,
  });
  replaceMapHistoryState(fragment);
}

function showDialog(title, body, wide = false) {
  dialog.className = wide ? 'wide' : '';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<div class="dialog-head"><h2>${esc(title)}</h2><button class="icon-button" aria-label="Close dialog" ${action('close')}>${icon('x', 18)}</button></div>${body}`;
  if (!dialog.open) dialog.showModal();
}

async function displaySource(fileId, start = 1, end = 80) {
  const src = await request('source', { fileId, startLine: start, endLine: Math.min(end, start + 159) });
  let activeLine = src.startLine;
  const lines = src.text.split(/\r?\n/);
  const absolute = `${view.snapshot.root.replace(/[\\/]+$/, '')}/${src.path}`.replace(/\\/g, '/');
  const editorLink = line => 'vscode://file/' + absolute.split('/').map(part => encodeURIComponent(part).replace(/%3A/g, ':')).join('/') + ':' + line;
  showDialog(
    src.path,
    `<div class="source-head">${badge('Snapshot source', 'blue')} <span data-source-range>Lines ${src.startLine}–${src.endLine}</span><div class="source-tools"><button type="button" class="subtle-button" data-copy-source>${icon('copy', 14)}Copy path and line</button><a class="button" href="${esc(editorLink(activeLine))}">${icon('square-arrow-out-up-right', 14)}Open in VS Code</a></div></div><form class="source-search"><label>Find in this file<input name="literal" type="search" placeholder="Text or symbol"></label><button type="submit" class="button">Find</button></form><div class="source-search-results" role="status"></div><div class="source-code">${lines.map((line, i) => `<div><span>${src.startLine + i}</span><code>${esc(line) || ' '}</code></div>`).join('')}</div><div class="dialog-actions">${src.startLine > 1 ? `<button class="button" ${action('source', fileId)} data-line="${Math.max(1, src.startLine - 80)}" data-end="${src.startLine - 1}">Previous lines</button>` : ''}${src.endLine < src.totalLines ? `<button class="button" ${action('source', fileId)} data-line="${src.endLine + 1}" data-end="${src.endLine + 80}">Next lines</button>` : ''}</div>`,
    true
  );
  dialog.querySelector('[data-copy-source]').addEventListener('click', async () => {
    await navigator.clipboard.writeText(`${src.path}:${activeLine}`);
    notice('Source location copied.');
  });
  const form = dialog.querySelector('.source-search');
  const output = dialog.querySelector('.source-search-results');
  const code = dialog.querySelector('.source-code');
  const originalCode = code.innerHTML;
  const range = dialog.querySelector('[data-source-range]');
  const originalRange = range.textContent;
  const tools = dialog.querySelector('.dialog-actions');
  const originalPaging = tools.innerHTML;
  let searchGeneration = 0, focusGeneration = 0;
  const searchPage = async (searchStart = 1) => {
    const generation = ++searchGeneration;
    ++focusGeneration;
    const literal = form.elements.literal.value;
    if (!literal) return;
    dialog.querySelectorAll('[data-match-control]').forEach(el => el.remove());
    output.textContent = 'Searching this file…';
    try {
      const result = await request('search', { fileId, literal, startLine: searchStart, endLine: Math.min(searchStart + 399, src.totalLines) });
      if (generation !== searchGeneration || !form.isConnected) return;
      const next = result.nextPosition?.line ?? (result.requestedEndLine < src.totalLines ? result.requestedEndLine + 1 : null);
      output.innerHTML = result.matches.length
        ? `<p>${result.matched} matching line${result.matched === 1 ? '' : 's'} in lines ${searchStart}–${result.endLine}</p><div>${result.matches.map(match => `<button type="button" class="record" data-match-line="${match.line}"><span><strong>Line ${match.line}</strong><small>${esc(match.text)}</small></span></button>`).join('')}</div>${next ? `<button type="button" class="button" data-source-search-next="${next}">Search later lines</button>` : ''}`
        : `<p>No matches in lines ${searchStart}–${result.endLine}.</p>${next ? `<button type="button" class="button" data-source-search-next="${next}">Search later lines</button>` : ''}`;
    } catch (error) {
      output.textContent = error.message;
    }
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    await searchPage();
  });
  form.elements.literal.addEventListener('input', () => {
    ++searchGeneration;
    ++focusGeneration;
    output.replaceChildren();
    dialog.querySelectorAll('[data-match-control]').forEach(el => el.remove());
    if (!form.elements.literal.value) {
      activeLine = src.startLine;
      dialog.querySelector('.source-head a').href = editorLink(activeLine);
      code.innerHTML = originalCode;
      code.scrollTop = 0;
      range.textContent = originalRange;
      tools.innerHTML = originalPaging;
    }
  });
  output.addEventListener('click', async event => {
    const hit = event.target.closest('[data-match-line]');
    if (hit) {
      const line = Number(hit.dataset.matchLine);
      const generation = ++focusGeneration;
      try {
        const excerpt = await request('source', { fileId, startLine: Math.max(1, line - 12), endLine: Math.min(src.totalLines, line + 12) });
        if (!form.isConnected || generation !== focusGeneration) return;
        activeLine = line;
        dialog.querySelector('.source-head a').href = editorLink(line);
        dialog.querySelector('[data-source-range]').textContent = 'Match on line ' + line;
        for (const row of output.querySelectorAll('[data-match-line]')) row.setAttribute('aria-current', String(row === hit));
        code.innerHTML = excerpt.text.split(/\r?\n/).map((text, i) => {
          const n = excerpt.startLine + i;
          return '<div' + (n === line ? ' aria-current="line"' : '') + '><span>' + n + '</span><code>' + (esc(text) || ' ') + '</code></div>';
        }).join('');
        tools.replaceChildren();
        for (const [label, from, to] of [
          ['Previous lines', Math.max(1, excerpt.startLine - 80), excerpt.startLine - 1],
          ['Next lines', excerpt.endLine + 1, Math.min(src.totalLines, excerpt.endLine + 80)],
        ]) {
          if (from <= to) tools.insertAdjacentHTML('beforeend',
            `<button class="button" ${action('source', fileId)} data-line="${from}" data-end="${to}">${label}</button>`);
        }
        const addControl = (label, callback) => {
          const control = document.createElement('button');
          control.type = 'button';
          control.className = 'button';
          control.dataset.matchControl = '';
          control.textContent = label;
          control.onclick = callback;
          tools.append(control);
        };
        const previous = hit.previousElementSibling, next = hit.nextElementSibling;
        if (previous) addControl('Previous match', () => previous.click());
        addControl('Back to matches', () => hit.focus());
        if (next) addControl('Next match', () => next.click());
        const later = output.querySelector('[data-source-search-next]');
        if (!next && later) addControl('Search later lines', () => later.click());
        code.querySelector('[aria-current=line]')?.scrollIntoView({block:'nearest'});
      } catch(error) { notice(error.message); }
      return;
    }
    const next = event.target.closest('[data-source-search-next]')?.dataset.sourceSearchNext;
    if (next) searchPage(Number(next));
  });
}

async function compareGuidance(linkId) {
  const link = view.agentAnalysis?.evidenceLinks?.find(link => link.id === linkId && link.kind === 'guidance');
  if (!link) throw new Error('This guidance record is no longer available. Choose Reload analysis.');
  const sourceRevision = view.snapshot.revision;
  const refs = [['Guidance passage', link.passageRef], ['Implementation', link.implementationRef]].filter(([, ref]) => ref);
  const panes = await Promise.all(refs.map(async ([label, ref]) => {
    const end = Math.min(ref.endLine, ref.startLine + 39);
    const source = await request('source', { fileId: ref.fileId, startLine: ref.startLine, endLine: end, revision: sourceRevision, page: true });
    return `<section><h3>${label}</h3><p>${esc(source.path)} · lines ${source.startLine}–${source.endLine}</p><pre>${esc(source.text)}</pre>${end < ref.endLine || source.byteTruncated ? '<small>Excerpt limited. Open the source citation for more.</small>' : ''}</section>`;
  }));
  if (view.snapshot.revision !== sourceRevision) throw new Error('The snapshot changed while loading the cited passages.');
  showDialog(link.title, `<div class="dialog-pad">${link.stale ? '<p class="lens-caveat">This link needs review. Excerpts show the active snapshot.</p>' : ''}<p>${esc(link.description)}</p>${link.disagreement ? `<p class="lens-caveat"><strong>Reported disagreement</strong> · ${esc(link.disagreement)}</p>` : ''}<div class="poteto-comparison">${panes.join('')}</div></div>`, true);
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
    throw new Error('The repository changed while detail was loading. Choose Reload analysis and retry.');
  lastProjection = null;
  return applyBrowserDetail(detail, item, idx);
}

async function ensureIndexedItem(kind, id) {
  let item = idx?.get(kind, id) ?? idx?.getAny(id);
  if (item || kind !== 'symbol' || !view?.browser?.staged) return item;
  const revision = view.snapshot.revision;
  const symbolKey = `${revision}:symbol:${id}`;
  let symbolDetail = detailCache.get(symbolKey);
  if (!symbolDetail) {
    symbolDetail = request('browser-detail', { kind: 'symbol', id });
    detailCache.set(symbolKey, symbolDetail);
  }
  let detail;
  try {
    detail = await symbolDetail;
  } catch (error) {
    detailCache.delete(symbolKey);
    throw error;
  }
  if (detail.snapshotRevision !== view.snapshot.revision)
    throw new Error('The repository changed while the declaration was loading. Choose Reload analysis and retry.');
  const file = idx.get('file', detail.fileId);
  if (!file) return null;
  await ensureItemDetails(file);
  item = idx.get('symbol', id);
  if (item) {
    lastProjection = null;
    applyBrowserDetail(detail, item, idx);
  }
  return item;
}

async function restoreSelection(fragment) {
  if (!fragment || !idx) return;
  const fields = new URLSearchParams(fragment.slice(1));
  const source = idx;
  brokenLink = null;
  if (fields.get('repository') === view.repositoryId) {
    for (const key of ['focus', 'selection']) {
      const id = fields.get(key);
      if (!id?.startsWith('symbol:') || idx.getAny(id)) continue;
      try {
        await ensureIndexedItem('symbol', id);
      } catch (error) {
        if (idx !== source) return;
        notice(error.message);
      }
    }
  }
  if (source === idx) restoreMapLink(fragment);
}

function showSearch(options = {}) {
  const kinds = [
    ['', 'All'], ['group', 'Features'], ['package', 'Packages'], ['component', 'Areas'],
    ['directory', 'Folders'], ['file', 'Files'], ['symbol', 'Functions & declarations'],
    ['edge', 'Source references'], ['relationship', 'Investigated connections'],
  ];
  let activeKind = options.kind ?? '';
  showDialog(
    options.title ?? 'Search repository',
    `<div class="dialog-pad">${options.hint ? `<p>${esc(options.hint)}</p>` : ''}<label class="searchbox">${icon('search')}<input id="search-query" aria-label="Find a feature, file, or declaration" autofocus placeholder="Feature, file, operation, or path…"></label><div class="search-kinds" role="group" aria-label="Search result type">${kinds.map(([id, label]) => `<button type="button" data-search-kind="${id}" aria-pressed="${id === activeKind}">${esc(label)}</button>`).join('')}</div><p class="search-count" id="search-count" role="status"></p><div id="search-results"></div></div>`
  );
  const input = document.querySelector('#search-query');
  let start = 0, searchGeneration = 0;
  const pageSize = 35;
  const areas = [
    ...(view.agentAnalysis?.groups ?? []).filter(group => group.parentId === 'repository').map(group => idx.get('group', group.id)),
    ...idx.physicalChildren(idx.root),
  ].filter(Boolean);
  const display = (hits, term, total = hits.length) => {
    if (!dialog.open) return;
    const end = Math.min(total, start + hits.length);
    document.querySelector('#search-count').textContent = total ? `${term ? 'Matches' : activeKind ? kinds.find(([kind]) => kind === activeKind)?.[1] : 'Top-level areas'} · ${start + 1}–${end} of ${total.toLocaleString()}` : 'No matches. Try a name, file path, or node ID.';
    document.querySelector('#search-results').innerHTML = hits.map((x) => {
      const title = x.title || (x.kind === 'edge' && x.description) || x.name || x.id;
      const source = x.sourceId && idx.getAny(x.sourceId);
      const file = idx.files.get(x.fileId ?? x.sourceId);
      const owner = idx.getAny(file?.componentId)?.title || source?.title;
      const path = x.sourcePath || x.path || x.filePath || file?.path || source?.record?.path;
      const line = x.startLine ?? x.line;
      const route = x.kind === 'relationship' ? (x.targetId
        ? ' → ' + (idx.getAny(x.targetId)?.title || x.targetId.replace(/^external:/, '')) : ' → receiver unknown') : '';
      const location = [owner, path && path + (line ? ':' + line : '')].filter(Boolean).join(' · ') + route;
      const category = ({symbol:'Declaration', edge:'Source reference', relationship:'Investigated operation',
        component:'Area', directory:'Folder', group:'Feature'})[x.kind] || words(x.kind);
      const glyph = x.icon ?? ({ symbol: 'braces', file: 'file-code-2', directory: 'folder-tree', package: 'package', component: 'folder', group: 'shapes' })[x.kind] ?? 'box';
      return `<button class="record" ${action('locate', x.id, x.kind)}>${icon(glyph)}<span><strong>${esc(title)}</strong><small>${esc(category)}${location ? ' · ' + esc(location) : ''}</small></span></button>`;
    }).join('') + (total > pageSize ? `<div class="search-paging"><button class="button" type="button" data-shift="-1" ${start ? '' : 'disabled'}>Previous</button><button class="button" type="button" data-shift="1" ${end < total ? '' : 'disabled'}>Next</button></div>` : '');
  };
  const update = async () => {
    const generation = ++searchGeneration;
    const term = input.value.trim().toLowerCase();
    if (!term && !activeKind) return display(areas.slice(start, start + pageSize), '', areas.length);
    document.querySelector('#search-count').textContent = 'Searching the repository…';
    try {
      const response = await request('query', {
        collection: 'nodes', query: term, offset: start, limit: pageSize,
        ...(activeKind ? { kind: activeKind } : {}),
      });
      if (generation !== searchGeneration || !dialog.open) return;
      display(response.items, term, response.total);
    } catch (error) {
      if (generation !== searchGeneration || !dialog.open) return;
      document.querySelector('#search-count').textContent = error.message;
      document.querySelector('#search-results').innerHTML = '';
    }
  };
  document.querySelector('#search-results').addEventListener('click', async event => {
    const shift = event.target.closest('[data-shift]')?.dataset.shift;
    if (!shift) return;
    start += Number(shift) * pageSize;
    await update();
    document.querySelector('#search-results .record')?.focus();
  });
  dialog.querySelector('.search-kinds').addEventListener('click', event => {
    const control = event.target.closest('[data-search-kind]');
    if (!control) return;
    activeKind = control.dataset.searchKind;
    start = 0;
    for (const button of dialog.querySelectorAll('[data-search-kind]'))
      button.setAttribute('aria-pressed', String(button === control));
    update();
  });
  let timer;
  input.addEventListener('input', () => { start = 0; clearTimeout(timer); timer = setTimeout(update, 180); });
  update();
  input.focus();
}

async function currentAgentViewer() {
  const generation = actionGeneration;
  const service = await request('health');
  if (generation !== actionGeneration) return;
  if (service.repositoryId !== view.repositoryId || service.snapshotRevision !== view.snapshot.revision) {
    notice('The active repository or snapshot changed. Choose Reload analysis to prepare this request.');
    return;
  }
  return service;
}

async function showAgentRequest(item = selected, goal = 'explanation') {
  const service = await currentAgentViewer();
  if (!service) return;
  const prompt = prepareAgentRequest(item, view.snapshot, service, goal);
  showDialog(
    'Prepare coding-agent request',
    `<div class="dialog-pad"><p>Copy this request into the coding-agent chat that has access to the repository. After the agent submits its findings, choose Reload analysis to see them here.</p><textarea id="agent-request-text" class="agent-request-text" readonly>${esc(prompt)}</textarea><div class="dialog-actions">${button('Copy request', 'copy-agent', 'copy', 'button primary')}</div></div>`
  );
}

async function openCurrentReview({
  design = null,
  confirmRepository = false,
  requestId = '',
  selectionId = '',
} = {}) {
  const item = (selectionId && idx.getAny(selectionId)) || selected || idx.root;
  const viewer = await currentAgentViewer();
  if (!viewer) return;
  reviewOpen = true;
  pendingReviewRequest = requestId;
  syncMapLink();
  await openChangeReview({
    selectionId: item.id,
    memberIds: item.kind === 'connection' ? item.record?.members ?? [] : undefined,
    design,
    confirmRepository,
    request,
    showDialog,
    dialog,
    view,
    viewer,
    requestId,
    onRequest: id => { if (dialog.open) { reviewOpen = true; pendingReviewRequest = id; syncMapLink(); } },
    refresh: async () => accept(await request('browser-state')),
    select: async id => {
      const target = idx.getAny(id) ?? currentGraph?.items?.get(id);
      if (target) locate(await ensureItemDetails(target), false);
      else notice('The reviewed item is not available at this map level.');
    },
  });
}

async function showInvestigationRequest(record) {
  const service = await currentAgentViewer();
  if (!service) return;
  const prompt = prepareInvestigationRequest(record, investigationScope, view.snapshot, service);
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
  graphNodeLimit = scope.mapNodeLimit ?? defaultGraphNodes;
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
  const sourceChoice = source
    ? `<button type="button" class="record" ${action('investigation-scope', source.id, source.kind)}>${icon(source.icon, 16)}<span><strong>${esc(source.title)}</strong><small>Source area · includes all visible connection members in context</small></span></button>`
    : '';
  showDialog(
    'Choose investigation scope',
    `<div class="dialog-pad"><p>This connection groups ${choices.length} records. Choose a source location or investigate the whole source area.</p>${sourceChoice}<div id="scope-choices"></div></div>`,
    true
  );
  const list = dialog.querySelector('#scope-choices');
  const size = 20;
  const showChoices = start => {
    const end = Math.min(start + size, choices.length);
    list.innerHTML = `<p class="search-count" role="status">Records ${start + 1}–${end} of ${choices.length}</p>` + choices.slice(start, end).map(choice => {
      const citation = choice.record.evidence?.[0];
      const file = choice.file ?? idx.files.get(citation?.fileId);
      const line = choice.record.line ?? choice.record.startLine ?? citation?.startLine;
      const location = file?.path ? `${file.path}${line ? `:${line}` : ''}` : '';
      return `<button type="button" class="record" ${action('investigation-scope', choice.id, choice.kind)}>${icon(choice.icon || 'arrow-right-left', 16)}<span><strong>${esc(choice.title)}</strong><small>${esc([choice.subtitle || choice.kind, location].filter(Boolean).join(' · '))}</small></span></button>`;
    }).join('') + (choices.length > size ? `<div class="search-paging"><button class="button" type="button" data-start="${start - size}" ${start ? '' : 'disabled'}>Previous</button><button class="button" type="button" data-start="${end}" ${end < choices.length ? '' : 'disabled'}>Next</button></div>` : '');
  };
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-start]');
    if (button) {
      showChoices(Number(button.dataset.start));
      list.querySelector('.record')?.focus();
    }
  });
  showChoices(0);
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
        let next = await request('updates', { repositoryId: view.repositoryId, scannedAt: view.snapshot.scannedAt });
        if (!Object.hasOwn(next, 'snapshot')) {
          next = next.repositoryId === view.repositoryId && next.snapshotRevision === previousSnapshot
            ? { ...next, snapshot: view.snapshot, browser: view.browser }
            : await request('browser-state');
        }
        if (next.repositoryId !== view.repositoryId) {
          showCheckoutChange(next);
          throw new Error('Active checkout changed. Review your work, then choose Reload analysis.');
        }
        const changedSnapshot = next.snapshot?.revision !== previousSnapshot;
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
    `<div class="dialog-pad"><p>The map keeps a bounded number of nodes visible. Filter every omitted area by its full path or stable ID, then open it directly.</p><label class="searchbox">${icon('search')}<input id="omitted-filter" autofocus placeholder="Filter omitted paths and IDs…"></label><div id="omitted-results"></div><div id="omitted-pagination" class="dialog-actions"></div><div class="dialog-actions">${button('Search full snapshot', 'search', 'search')}${omitted.length && graphNodeLimit < 200 ? button(`Reveal next ${Math.min(200 - graphNodeLimit, defaultGraphNodes, omitted.length)}`, 'show-omitted', 'eye', 'button primary') : ''}</div></div>`,
    true
  );
  const input = document.querySelector('#omitted-filter');
  const results = document.querySelector('#omitted-results');
  const pagination = document.querySelector('#omitted-pagination');
  const pageSize = 50;
  let page = 0;
  const details = omitted.map((node) => {
    const item = node.item ?? idx.get(node.kind, node.id) ?? idx.getAny(node.id);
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
            ? `<button class="record" ${action(graphNodeAction(node), item.id, item.kind)}>${content}</button>`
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
  const settings = { budgetMiB: 30, scope: ['**'] };
  showDialog(
    'Open repository',
    `<form id="open-form" class="dialog-pad"><p>Enter a directory on the machine running Cthru. The scanner reads its files without running the application.</p>${button('Try Checkout · Sample', 'open-sample', 'route', 'subtle-button')}<label class="field">Local repository path<input name="path" required autofocus value="${esc(view?.snapshot?.root ?? '')}" placeholder="C:\\dev\\my-project"></label><details class="scan-settings"><summary>Scan settings · use this repository’s defaults</summary><label><input type="checkbox" name="override"> Override saved or project settings for this scan</label><fieldset disabled><p>Scope controls which JavaScript and TypeScript files are parsed. Other files remain in the inventory.</p><label class="field">Parsing budget (MiB)<input name="budget" type="number" min="1" max="512" value="${Number(settings.budgetMiB) || 30}"></label><label class="field">Source scopes · one repository-relative glob per line<textarea name="scope" rows="4">${esc((settings.scope ?? ['**']).join('\n'))}</textarea></label></fieldset></details><div class="form-error" role="alert"></div><div class="dialog-actions">${button('Cancel', 'close', null)}<button type="submit" class="button primary">${icon('folder-open')}Open repository</button></div></form>`
  );
  const form = document.querySelector('#open-form');
  form.elements.path.select();
  form.elements.override.onchange = () => { form.querySelector('fieldset').disabled = !form.elements.override.checked; };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!allowWorkspaceChange()) return;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    submit.textContent = 'Scanning…';
    try {
      const scope = form.elements.scope.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
      const next = await request('open', {
        path: form.elements.path.value,
        ...(form.elements.override.checked && { scanSettings: { budgetMiB: Number(form.elements.budget.value), scope } }),
      });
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

function showScanSettings() {
  const settings = view.snapshot.scanSettings ?? { budgetMiB: 30, scope: ['**'] };
  showDialog('Scan settings', `<form id="scan-settings-form" class="dialog-pad"><p>Change parsing coverage for this repository. Cthru will rescan source without running the project.</p><label class="field">Parsing budget (MiB)<input name="budget" type="number" min="1" max="512" value="${Number(settings.budgetMiB) || 30}"></label><label class="field">Source scopes · one repository-relative glob per line<textarea name="scope" rows="5">${esc((settings.scope ?? ['**']).join('\n'))}</textarea></label><p class="quiet">Current origin · budget ${esc(view.snapshot.scanSettingsSource?.budgetMiB ?? 'default')} · scope ${esc(view.snapshot.scanSettingsSource?.scope ?? 'default')}</p><div class="form-error" role="alert"></div><div class="dialog-actions">${button('Cancel', 'close')}<button type="submit" class="button primary">${icon('scan-line')}Rescan with these settings</button></div></form>`);
  const form = dialog.querySelector('#scan-settings-form');
  const coverage = view.snapshot.coverage ?? {};
  if (coverage.additionalBudgetBytes) {
    const gap = document.createElement('p');
    gap.textContent = 'Last scan needed ' + Math.ceil(coverage.additionalBudgetBytes / 1048576) +
      ' MiB more for eligible source.' + (coverage.budgetSkippedAreas?.length
        ? ' Affected areas include ' + coverage.budgetSkippedAreas.join(', ') + '.' : '');
    form.elements.budget.closest('label').after(gap);
    if (coverage.recommendedBudgetMiB <= 512) {
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'subtle-button';
      apply.textContent = 'Use ' + coverage.recommendedBudgetMiB + ' MiB';
      apply.onclick = () => {
        form.elements.budget.value = coverage.recommendedBudgetMiB;
        form.elements.budget.dispatchEvent(new Event('input', {bubbles:true}));
      };
      gap.append(' ',apply);
    }
  }
  const hint = document.createElement('p');
  hint.className = 'quiet';
  hint.setAttribute('role','status');
  form.querySelector('.form-error').before(hint);
  let version=0, timer;
  const settingsForForm = () => ({
    budgetMiB:Number(form.elements.budget.value),
    scope:form.elements.scope.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean),
  });
  const showMatches = async () => {
    const generation = ++version;
    const result = await request('scan-preview',{scanSettings:settingsForForm()});
    if (version !== generation || !form.isConnected) return;
    const limit = view.snapshot.coverage?.inventoryTruncated ? ' Incomplete inventory. Raising the parsing budget alone cannot restore omitted paths.' : '';
    const budget = result.recommended > result.budgetMiB
      ? (result.recommended > 512 ? ' Narrow this scope to stay below 512 MiB.' : ' Allow at least ' + result.recommended + ' MiB for this selection.') : '';
    hint.textContent = result.count + ' source files in the current inventory. ' +
      result.patterns.map(p=>p.pattern+' ('+p.count+')').join(' · ') + budget + limit;
    return result;
  };
  const preview = () => showMatches().catch(error=>{hint.textContent=error.message;});
  form.oninput = () => { version++; clearTimeout(timer); timer=setTimeout(preview,250); };
  preview();
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      clearTimeout(timer);
      const result = await showMatches();
      if (!result || !allowWorkspaceChange() || (!result.count && !confirm('No known source files match. Rescan with this scope anyway?'))) {
        submit.disabled=false;
        return;
      }
      const next = await request('open', { path: view.snapshot.root, scanSettings: settingsForForm() });
      dialog.close();
      await accept(next, false);
      notice('Repository rescanned with the updated coverage.');
    } catch (error) {
      form.querySelector('.form-error').textContent = error.message;
      submit.disabled = false;
    }
  };
}

async function showPotetoAdoptionPreview(ruleId = '') {
  showDialog(
    'Preview Poteto project setup',
    '<div class="dialog-pad poteto-adoption-preview" aria-busy="true"><p>Preparing a reviewable project patch…</p></div>',
    true,
  );
  const host = dialog.querySelector('.poteto-adoption-preview');
  try {
    const result = await request('poteto-adoption-preview', {
      ...(ruleId ? { ruleId } : {}),
      stateRevision: view.stateRevision,
    });
    host.removeAttribute('aria-busy');
    host.innerHTML = `<p>This preview keeps the repository unchanged. Download the patch or give the bounded request to your coding agent after reviewing every file.</p>
      ${result.warnings?.length ? `<div class="notice"><strong>Review before applying</strong><ul>${result.warnings.map(warning => `<li>${esc(warning)}</li>`).join('')}</ul></div>` : ''}
      <h3>Files in the proposed setup</h3><ul>${(result.files ?? []).map(file => `<li><code>${esc(file.path)}</code>${file.kind ? ` · ${esc(words(file.kind))}` : ''}</li>`).join('') || '<li>No file changes are needed.</li>'}</ul>
      <details open><summary>Project patch</summary><div class="draft-source-review"><pre><code>${esc(result.patch || 'No project changes are needed.')}</code></pre></div></details>
      ${result.investigationPrompt ? `<details><summary>Optional coding-agent investigation</summary><textarea class="agent-request-text" readonly>${esc(result.investigationPrompt)}</textarea><button type="button" class="button" data-copy-adoption>${icon('copy', 14)}Copy investigation request</button></details>` : ''}
      <div class="dialog-actions"><button type="button" class="button primary" data-download-adoption ${result.patch ? '' : 'disabled'}>${icon('download', 14)}Download patch</button></div>`;
    host.querySelector('[data-download-adoption]')?.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([result.patch], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'cthru-poteto-adoption.patch';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    host.querySelector('[data-copy-adoption]')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(result.investigationPrompt);
      notice('Investigation request copied.');
    });
  } catch (error) {
    host.removeAttribute('aria-busy');
    host.innerHTML = `<div class="notice"><strong>Project setup preview unavailable</strong><p>${esc(error.message)}</p></div>`;
  }
}
function locate(item, drill, remember = page === mapPage) {
  if (!item) return;
  pendingMapFragment = '';
  brokenLink = null;
  lensRepositoryWide = false;
  if (dialog.open) dialog.close();
  const nextMode = prefersSemanticMode(item, idx) ? 'semantic' : graphMode;
  const parents = ancestry(item, idx);
  const nextFocus =
    drill &&
      ['file', 'component', 'package', 'directory', 'group', 'repository', 'symbol'].includes(
        item.kind
      )
      ? item
      : parents.at(-2) || idx.root;
  if (
    remember &&
    (nextFocus.id !== focus?.id || nextFocus.kind !== focus?.kind || nextMode !== graphMode)
  )
    beginMapHistoryNavigation();
  graphMode = nextMode;
  focus = nextFocus;
  selected = item;
  page = mapPage;
  workbenchPane = !drill && window.matchMedia('(max-width: 1000px)').matches ? 'details' : 'map';
  revealOnDraw = true;
  connectionLimit = 8;
  neighborhoodId = '';
  graphNodeLimit = defaultGraphNodes;
  graphTransform = null;
  render();
  const map = document.querySelector(workbenchPane === 'details' ? '.workbench-views' : '#map-window');
  if (map && (map.getBoundingClientRect().bottom <= 0 || workbenchPane === 'details'))
    map.scrollIntoView({ block: 'nearest' });
}

function showCheckoutChange(active) {
  switchedCheckout = active.repositoryId === view.repositoryId ? '' :
    'The viewer switched to ' + (active.root || active.snapshot?.root || 'another checkout') +
    '. This tab still shows ' + view.snapshot.root + '. Save your draft before reloading.';
  const banner = document.querySelector('#checkout-change');
  if (banner) {
    banner.hidden = !switchedCheckout;
    banner.textContent = switchedCheckout;
  }
}

window.addEventListener('focus', async () => {
  if (!view?.snapshot || busy) return;
  const previous = view;
  try {
    const active = await request('health');
    if (view === previous) showCheckoutChange(active);
  } catch {
    notice('Could not check the active repository. Check the local viewer before editing.');
  }
});

async function rescanActive(revealVerification = false) {
  const active = await request('health');
  if (active.repositoryId !== view.repositoryId) {
    showCheckoutChange(active);
    throw new Error('The active checkout changed. Review this tab and choose Reload analysis.');
  }
  return accept(await request('refresh', {
    root: active.root,
    revision: active.snapshotRevision,
    inventoryRevision: active.inventoryRevision,
    stateRevision: active.stateRevision,
    scannedAt: active.scannedAt,
  }), false, '', revealVerification);
}

async function act(el) {
  const generation = ++actionGeneration;
  restoringMapHistory = false;
  const { action: a, id, kind } = el.dataset;
  if (['page', 'retry-link', 'locate', 'select'].includes(a) && !allowWorkspaceChange()) return;
  let item = idx?.get(kind, id) ?? currentGraph?.items.get(id) ?? idx?.getAny(id);
  if (!item && a === 'locate') item = await ensureIndexedItem(kind, id);
  if (a === 'close') {
    if (dialog.open && canCloseDialog()) dialog.close();
    return;
  }
  if (a === 'mobile') {
    setNavigation(!app.classList.contains('nav-open'));
    return;
  }
  if (app.classList.contains('nav-open')) setNavigation(false);
  if (a === 'user-guide') {
    dialog.className = 'user-guide-dialog';
    dialog.setAttribute('aria-labelledby', 'user-guide-title');
    dialog.innerHTML = renderUserGuide();
    dialog.showModal();
    dialog.scrollTop = 0;
    return;
  }
  if (a === 'map-back') {
    if (currentMapHistoryEntry()?.depth > 0) {
      flushMapHistoryState();
      history.back();
    }
    return;
  }
  if (a === 'open') return openPath();
  if (a === 'retry-link' && brokenLink) return accept(await request('browser-state'), true, brokenLink.fragment);
  if (a === 'retry-start') return location.reload();
  if (a === 'open-sample') {
    if (!allowWorkspaceChange()) return;
    if (dialog.open) dialog.close();
    const { samplePath } = await request('health');
    if (!samplePath) throw new Error('Open the examples/checkout/subject directory in your Cthru installation.');
    await accept(await request('open', { path: samplePath }), true);
    notice('Sample opened. Select Checkout → Storage to compare order submission and receipt retrieval.');
    return;
  }
  if (a === 'scan-settings') return showScanSettings();
  if (a === 'start-understand') {
    const areas = currentGraph.nodes.map(node => {
      const incoming = currentGraph.edges.filter(edge => edge.target === node.id).length;
      const outgoing = currentGraph.edges.filter(edge => edge.source === node.id).length;
      const role = view.agentAnalysis?.roles?.find(r => r.nodeId === node.id && !r.stale);
      return `<button class="record" ${action('locate', node.id, node.kind)}><span><strong>${esc(node.title)}</strong>
        <small>${incoming} incoming · ${outgoing} outgoing · ${node.fileIds.length} files</small>
        ${role ? '<small>' + esc(role.responsibility) + ' · Agent interpretation</small>' : ''}</span></button>`;
    });
    showDialog('Repository overview',`<div class="dialog-pad"><p>Connections between the areas on this map. Choose an area to open it.</p>
      ${areas.join('')}<p>${esc(view.workspace)} · Local workspace for this checkout. Moving a checkout creates a separate workspace.</p>
      ${button('Prepare a repository explanation','agent-request','bot','button','repository','repository')}</div>`);
    return;
  }
  if (a === 'start-trace') {
    return showSearch({
      kind: view.agentAnalysis?.relationships?.some(r=>r.type!=='import') ? 'relationship' : 'symbol',
      title: 'Choose a function or investigated operation',
      hint: 'Find a request handler, UI action, command, or domain function. Open it, then follow its investigated workflow or prepare a focused request for your coding agent.',
    });
  }
  if (a === 'start-design') {
    designEntryFocusId = selected?.id ?? focus?.id ?? 'repository';
    designStartModule = !view.snapshot.coverage?.parsedFiles;
    page = designPage;
    render();
    return;
  }
  if (a === 'design-connection') {
    if (item && !item.record?.members?.includes(selected?.id)) selected = item;
    designEntryFocusId = focus?.id ?? 'repository';
    page = designPage;
    render();
    return;
  }
  if (a === 'review-change') {
    if (item) selected = item;
    return openCurrentReview();
  }
  if (a === 'workbench-pane') {
    workbenchPane = id;
    const workbench = document.querySelector('.workbench');
    workbench.dataset.pane = id;
    for (const control of workbench.querySelectorAll('[data-action="workbench-pane"]')) {
      control.setAttribute('aria-pressed', String(control.dataset.id === id));
    }
    if (id === 'map') {
      revealOnDraw = true;
      drawGraph();
    }
    return;
  }
  if (a === 'toggle-totals') {
    totalsExpanded = !totalsExpanded;
    el.setAttribute('aria-expanded', String(totalsExpanded));
    return;
  }
  if (a === 'agent' || a === 'agent-request') return showAgentRequest(item);
  if (a === 'trace-workflow') {
    const revision = view.snapshot.revision;
    return openWorkflowTrace({
      records: view.agentAnalysis?.relationships ?? [], idx, selection: item ?? selected, showDialog,
      readSource: (fileId, startLine, endLine) => request('source', { fileId, startLine, endLine, revision, page: true }),
      saveWorkflow: async ({ title, steps, gaps }) => {
        await request('review-action', {
          action: 'save-workflow', title, steps, gaps,
          stateRevision: view.stateRevision, repositoryId: view.repositoryId,
        });
        await accept(await request('browser-state'));
        notice('Workflow saved to this checkout.');
      },
    });
  }
  if (a === 'execution-request') return showAgentRequest(item ?? selected, 'verification');
  if (a === 'execution-guide') {
    showDialog('Record a test result', `<div class="dialog-pad"><p>Ask your coding agent to run the appropriate checks for <strong>${esc(selected.title)}</strong> and import the result into this checkout.</p>
      <p>Use <code>cthru verification-import run.json</code> with a recorded outcome and the current revision. See AGENT-GUIDE.md for the file format. Then choose Reload analysis.</p>
      ${button('Prepare agent request','execution-request','bot','button',selected.id,selected.kind)}</div>`);
    return;
  }
  if (a === 'contract-request') {
    if (dialog.open && !canCloseDialog()) return;
    return showAgentRequest(item, 'contract');
  }
  if (a === 'investigation-agent') {
    const record = investigationState.response?.items?.find((entry) => entry.id === id);
    if (record) return showInvestigationRequest(record);
    return;
  }
  if (!view.snapshot) return openPath();
  if (item && ['select', 'select-graph', 'inspect-graph', 'locate', 'drill', 'drill-graph', 'investigation-locate'].includes(a)) {
    const sourceIndex = idx;
    item = await ensureItemDetails(item);
    if (generation !== actionGeneration || sourceIndex !== idx) return;
  }
  switch (a) {
    case 'page':
      if (id !== page && (cats.includes(id) || cats.includes(page))) beginMapHistoryNavigation();
      designEntryFocusId = id === designPage && page === mapPage ? focus?.id ?? 'repository' : '';
      lensPages = {};
      lensRuleId = '';
      if (!(cats.includes(page) && cats.includes(id))) filter = '';
      page = id;
      offset = 0;
      if (id === investigationPage) {
        await openInvestigationQueue();
      } else if (id === 'Rules') {
        render();
        await loadRuleMaintenance();
      } else {
        render();
      }
      document.querySelector('main h1')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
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
    case 'inspect-graph':
      if (item) {
        if (dialog.open) dialog.close();
        pendingMapFragment = '';
        brokenLink = null;
        lensRepositoryWide = false;
        if (a === 'select' && prefersSemanticMode(item, idx)) graphMode = 'semantic';
        selected = item;
        revealOnDraw = Boolean(el.closest('.connections'));
        const inspect = a === 'inspect-graph' || a === 'select-graph';
        const compact = inspect && window.matchMedia('(max-width: 1000px)').matches;
        if (compact) workbenchPane = 'details';
        connectionLimit = 8;
        render();
        if (inspect) {
          const heading = document.querySelector('.inspector-body h2');
          heading?.focus({ preventScroll: true });
          if (compact) document.querySelector('.workbench-views')?.scrollIntoView({ block: 'nearest' });
        }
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
      graphNodeLimit = defaultGraphNodes;
      graphTransform = null;
      render();
      break;
    case 'overview-areas':
      allAreas = !allAreas;
      graphTransform = null;
      graphNodeLimit = defaultGraphNodes;
      selected = focus;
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
    case 'expand-map': {
      const full = el.closest('.map-frame').classList.toggle('expanded');
      el.setAttribute('aria-pressed', String(full));
      el.textContent = full ? 'Collapse' : 'Expand';
      drawGraph();
      graphController?.fit();
      break;
    }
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
      graphNodeLimit = defaultGraphNodes;
      graphTransform = null;
      render();
      break;
    case 'show-omitted':
      graphNodeLimit = Math.min(200, graphNodeLimit + defaultGraphNodes);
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
    case 'contract-overflow':
      page = 'Static analysis';
      lensRepositoryWide = false;
      lensRuleId = '';
      lensPages = {};
      filter = '';
      render();
      {
        const heading = document.querySelector('[data-lens-list="relations"] h3');
        if (heading) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
          heading.scrollIntoView({ block: 'start' });
        }
      }
      break;
    case 'lens-context':
      beginMapHistoryNavigation();
      lensPages = {};
      lensRuleId = '';
      lensRepositoryWide = id === 'repository';
      render();
      break;
    case 'poteto-cell':
      if (!cats.includes(kind)) break;
      if (!cats.includes(page)) lensRepositoryWide = false;
      page = kind;
      lensRuleId = id;
      lensPages = {};
      filter = '';
      render();
      {
        const destination = id ? document.querySelector('.rule-focus') :
          document.querySelector(kind === 'Verification' ? '[data-lens-list="assertions"] h3' : '[data-lens-list="guidance"] h3');
        if (destination) {
          destination.tabIndex = -1;
          destination.focus({ preventScroll: true });
          destination.scrollIntoView({ block: 'start' });
        }
      }
      break;
    case 'clear-lens-rule':
      lensRuleId = '';
      filter = '';
      lensPages = {};
      render();
      break;
    case 'compare-guidance':
      await compareGuidance(id);
      break;
    case 'lens-page':
      lensPages[kind] = Number(id);
      render();
      document.querySelector(`[data-lens-list="${kind}"]`)?.scrollIntoView({ block: 'start' });
      break;
    case 'rule-dependency-page': {
      ruleDependencyPages[kind] = Number(id);
      render();
      const context = document.querySelector('[data-rule-dependency-context]');
      context?.focus({ preventScroll: true });
      context?.scrollIntoView({ block: 'start' });
      break;
    }
    case 'source':
      await displaySource(id, Number(el.dataset.line) || 1, Number(el.dataset.end) || 80);
      break;
    case 'refresh':
    case 'rescan':
      if (view.scannerVersion !== SCANNER_VERSION) {
        notice('Restart the local Cthru service to load the current scanner.');
        break;
      }
      if (busy || !allowWorkspaceChange()) break;
      busy = true;
      el.disabled = true;
      el.textContent = a === 'rescan' ? 'Rescanning…' : 'Loading updates…';
      try {
        if (a === 'refresh') {
          let next = await request('updates', { repositoryId: view.repositoryId, scannedAt: view.snapshot.scannedAt });
          if (!Object.hasOwn(next, 'snapshot')) {
            next = next.repositoryId === view.repositoryId && next.snapshotRevision === view.snapshot?.revision
              ? { ...next, snapshot: view.snapshot, browser: view.browser }
              : await request('browser-state');
          }
          const switched = next.repositoryId !== view.repositoryId;
          if (switched) {
            showCheckoutChange(next);
            if (!confirm(switchedCheckout + '\n\nSwitch this tab to the active checkout?')) break;
          }
          await accept(next, switched);
          notice(switched ? 'Now viewing ' + view.snapshot.root : 'Loaded saved analysis and workspace rules.');
        } else {
          await rescanActive();
          notice('Repository source rescanned.');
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
      if (ruleMaintenance.status === 'idle') await loadRuleMaintenance();
      break;
    case 'scope-map':
      page = mapPage;
      activeRule = id;
      locate(idx.root, true);
      break;
    case 'clear-scope':
      activeRule = '';
      graphNodeLimit = defaultGraphNodes;
      render();
      break;
    case 'rule-delivery': {
      const entry = view.rules.find(rule => rule.rule.id === id);
      if (entry) await openDeliveryPreview({ view, entry, dialog, showDialog, request });
      break;
    }
    case 'poteto-adoption-preview':
      await showPotetoAdoptionPreview(id || activeRule);
      break;
    case 'maintenance-page':
      if (!el.disabled) await loadRuleMaintenance(Number(id));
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
        selection: a === 'new-rule' ? ruleSelection(cats.includes(page) && lensRepositoryWide ? idx.root : selected, idx) : null,
        lens: cats.includes(page) ? page : 'Codebase',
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
  }
}
function setNavigation(open) {
  const sidebar = document.querySelector('#workspace-nav');
  const toggle = document.querySelector('.mobile-menu');
  if (!sidebar || !toggle) return;
  open = narrowNavigation.matches && open;
  app.classList.toggle('nav-open', open);
  document.querySelector('.main-shell').inert = open;
  toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    sidebar.setAttribute('role', 'dialog');
    sidebar.setAttribute('aria-modal', 'true');
    sidebar.querySelector('.nav-close').focus();
  } else {
    sidebar.removeAttribute('role');
    sidebar.removeAttribute('aria-modal');
    if (narrowNavigation.matches) toggle.focus();
  }
}
narrowNavigation.addEventListener('change', () => setNavigation(false));
window.addEventListener('scroll', scheduleMapHistoryState, { passive: true });
document.addEventListener('pointerup', (event) => {
  if (event.target.closest?.('.graph-viewport')) flushMapHistoryState();
});
document.addEventListener('keydown', event => {
  if (dialog.open) return;
  if (app.classList.contains('nav-open')) {
    if (event.key === 'Escape') setNavigation(false);
    if (event.key === 'Tab') {
      const buttons = [...document.querySelectorAll('#workspace-nav button:not(:disabled)')];
      const first = buttons[0], last = buttons.at(-1);
      if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    return;
  }
  if (view?.snapshot && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    showSearch();
  } else if (event.key === 'Escape') {
    document.querySelector('.map-frame.expanded [data-action="expand-map"]')?.click();
    const menu = document.querySelector('.workspace-menu[open]');
    if (menu) {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  }
});
document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  const menu = document.querySelector('.workspace-menu[open]');
  if (menu && (el || !menu.contains(event.target))) menu.open = false;
  if (!el) return;
  event.preventDefault();
  if (event.detail > 1 && el.closest('.arch-node')) return;
  const keyboard = event.detail === 0 && document.activeElement === el;
  act(el).then(() => {
    if (keyboard && !el.isConnected && !dialog.open && document.activeElement === document.body) {
      const selector = ['action', 'id', 'kind'].map(key => `[data-${key}="${CSS.escape(el.dataset[key] ?? '')}"]`).join('');
      const replacement = el.dataset.action === 'drill-graph'
        ? app.querySelector('.crumbs [aria-current="location"]')
        : [...app.querySelectorAll(selector)].find(button => button.offsetWidth);
      replacement?.focus({ preventScroll: true });
    }
  }).catch((error) => notice(error.message));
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
function allowWorkspaceChange() {
  return page !== designPage || dismissDesignForm();
}
function canCloseDialog() {
  const dirty = dialog.querySelector('[data-dirty="true"]');
  return !dirty || confirm('Discard your unsaved edits in this dialog?');
}
dialog.addEventListener('cancel', event => { if (!canCloseDialog()) event.preventDefault(); });
window.addEventListener('beforeunload', event => {
  if (dialog.open && dialog.querySelector('[data-dirty="true"]')) {
    event.preventDefault();
    event.returnValue = '';
  }
});
dialog.addEventListener('click', (e) => {
  const sectionId = e.target.closest('[data-guide-section]')?.dataset.guideSection;
  if (sectionId) {
    const heading = document.getElementById(sectionId);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
    return;
  }
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      if (canCloseDialog()) dialog.close();
  }
});
dialog.addEventListener('close', () => {
  if (!dialog.open && dialog.getAttribute('aria-label') === 'Review change') {
    reviewOpen = false;
    pendingReviewRequest = '';
    syncMapLink();
  }
  dialog.removeAttribute('aria-labelledby');
});
async function restoreMapFragment(generation) {
  if (!view?.snapshot) return;
  await restoreSelection(location.hash);
  if (generation !== actionGeneration) return;
  const sourceIndex = idx;
  try {
    const detailed = await ensureItemDetails(selected);
    if (generation !== actionGeneration || sourceIndex !== idx) return;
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
    } else {
      render();
      if (reviewOpen) await openCurrentReview({ requestId: pendingReviewRequest });
    }
  } catch (error) {
    if (generation !== actionGeneration || sourceIndex !== idx) return;
    notice(error.message);
    render();
  }
}

window.addEventListener('popstate', (event) => {
  if (!view?.snapshot) return;
  if (!allowWorkspaceChange()) {
    restoringMapHistory = true;
    syncMapLink();
    setTimeout(() => { restoringMapHistory = false; }, 0);
    return;
  }
  const generation = ++actionGeneration;
  clearTimeout(mapHistoryTimer);
  mapHistoryTimer = null;
  restoringMapHistory = true;
  const entry = mapHistoryEntry(event.state, mapHistorySession);
  const map = restorableMapState(entry, {
    session: mapHistorySession,
    repositoryId: view.repositoryId,
    snapshotRevision: view.snapshot.revision,
  });
  const pending = map
    ? restoreMapHistory(map, generation).then((restored) =>
        restored || generation !== actionGeneration ? restored : restoreMapFragment(generation)
      )
    : restoreMapFragment(generation);
  pending
    .catch((error) => notice(error.message))
    .finally(() =>
      setTimeout(() => {
        if (generation === actionGeneration) restoringMapHistory = false;
      }, 0)
    );
});

window.addEventListener('hashchange', () => {
  if (restoringMapHistory) return;
  if (!allowWorkspaceChange()) return syncMapLink();
  const generation = ++actionGeneration;
  clearTimeout(mapHistoryTimer);
  mapHistoryTimer = null;
  restoreMapFragment(generation);
});
async function openingState() {
  let data = await request('browser-state');
  while (data.initializing) {
    const message = document.querySelector('#app .startup');
    if (message) message.textContent = scanProgressLabel(data.scanProgress) + '…';
    await new Promise(resolve => setTimeout(resolve, 750));
    data = await request('browser-state');
  }
  return data;
}
openingState()
  .then((data) => accept(data, true, location.hash))
  .catch((error) => {
    app.innerHTML = `<main class="startup"><p>${esc(error.message)}</p>
      ${button('Open repository','open','folder-open')}${button('Retry','retry-start','refresh-cw')}</main>`;
  });

function nav(label, glyph, count) {
  return `<button class="nav-item ${page === label ? 'active' : ''}" ${page === label ? 'aria-current="page"' : ''} ${action('page', label)}>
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

function scannerNoticeGuidance(code) {
  if (['analysis-size-limit', 'file-limit-reached'].includes(code))
    return 'Increase the parsing budget or narrow the source scopes, then rescan.';
  if (code === 'parse-diagnostic')
    return 'Open the affected source and check whether its syntax is valid for the supported JavaScript or TypeScript parser.';
  if (['config-error', 'config-extends-skipped', 'config-reference-skipped'].includes(code))
    return 'Inspect the referenced TypeScript configuration. Missing package-based configuration remains an explicit coverage limit.';
  if (['workspace-config-error', 'package-json-error'].includes(code))
    return 'Repair or simplify the affected workspace declaration, then rescan to rebuild package boundaries.';
  if (['read-error', 'directory-read-error', 'stat-error', 'binary-source'].includes(code))
    return 'Check file access and format. Cthru leaves unreadable or binary source in the inventory without claiming it was parsed.';
  if (code === 'symlink-skipped')
    return 'The scanner does not follow this link. Add the real repository path to the scan scope when its source is required.';
  return '';
}

function workspaceNotices(s) {
  const rejected = view.validationErrors ?? [];
  const warnings = s?.warnings ?? [];
  const stale = staleExplanations();
  if (!rejected.length && !warnings.length && !stale) return '';
  const labels = [
    warnings.length ? `${warnings.length} scanner notice${warnings.length === 1 ? '' : 's'}` : '',
    rejected.length ? `${rejected.length} rejected update${rejected.length === 1 ? '' : 's'}` : '',
    stale ? 'Cached explanations need refresh' : '',
  ].filter(Boolean);
  const warningGroups = new Map();
  for (const warning of warnings) {
    const key = warning.code ?? warning.message ?? String(warning);
    const group = warningGroups.get(key) ?? { key, message: warning.message ?? String(warning), paths: [] };
    if (warning.path && group.paths.length < 5) group.paths.push(warning.path);
    warningGroups.set(key, group);
  }
  return `<details class="workspace-notices"><summary>${icon('info', 15)}<span>${esc(labels.join(' · '))}</span>${icon('chevron-down', 15)}</summary><div>
    ${[...warningGroups.values()].map(group => `<p><strong>${esc(group.key)}</strong> · ${esc(group.message)}${group.paths.length ? `<br><small>${esc(group.paths.join(' · '))}${warnings.filter(warning => (warning.code ?? warning.message ?? String(warning)) === group.key).length > group.paths.length ? ' · more affected files' : ''}</small>` : ''}${scannerNoticeGuidance(group.key) ? `<br><small>${esc(scannerNoticeGuidance(group.key))}</small>` : ''}</p>`).join('')}
    ${rejected.slice(-3).map(e => `<p><strong>Rejected update</strong> ${esc(e.code ?? '')} ${esc(e.error ?? e.message ?? e)}</p>`).join('')}
    ${stale}${warnings.length ? `<div class="dialog-actions">${button('Change scan coverage', 'scan-settings', 'settings-2', 'subtle-button')}</div>` : ''}</div></details>`;
}

function render(revealVerification = false) {
  resize.disconnect();
  const s = view.snapshot;
  document.title = [s?.name, page, 'Cthru'].filter(Boolean).join(' · ');
  const navOpen = app.classList.contains('nav-open');
  app.className = navOpen ? 'shell nav-open' : 'shell';
  const stamp = s ? revision(s.revision) : '';
  const sample = s?.name === 'cthru-checkout-example' && /[\\/]examples[\\/]checkout[\\/]subject$/.test(s.root);
  app.innerHTML = `<aside class="sidebar" id="workspace-nav" aria-label="Workspace navigation" ${navOpen ? 'role="dialog" aria-modal="true"' : ''}>
    <div class="brand"><img src="/favicon.svg" alt=""><strong>Cthru</strong><button class="icon-button nav-close" aria-label="Close navigation" ${action('mobile')}>${icon('x', 20)}</button></div>
    <div class="side-inner"><div class="nav-label">Repository</div>
    <button class="repo-switch" ${action('open')}><span class="repo-icon">${icon('folder-git-2', 18)}</span><strong>${esc(s?.name || 'Open repository')}</strong>${icon('chevrons-up-down', 14)}</button>
    <nav aria-label="Workspace"><div class="nav-label">Workspace</div>${nav(mapPage, 'network')}${nav(designPage, 'pencil-ruler')}${nav(investigationPage, 'list-todo')}${nav('Rules', 'notebook-tabs', view.rules?.length || 0)}
    <div class="nav-label views-label">Poteto lenses</div>${cats.map((c, i) => nav(c, catIcons[i])).join('')}</nav></div>
    <div class="side-bottom"><button ${action('agent')}><span class="tile violet">${icon('bot', 18)}</span><span><b>Use coding agent</b><small>${view.agentAnalysis?.roles?.length ?? 0} roles · ${view.agentAnalysis?.groups?.length ?? 0} groups</small></span>${icon('chevron-right', 14)}</button></div></aside>
    <button class="nav-scrim" tabindex="-1" aria-label="Dismiss navigation" ${action('mobile')}></button>
    <div class="main-shell" ${navOpen ? 'inert' : ''}><header class="topbar">
      <div class="row workspace-path"><button class="icon-button mobile-menu" aria-label="Open navigation" aria-controls="workspace-nav" aria-expanded="${navOpen}" ${action('mobile')}>${icon('menu', 20)}</button>${icon('panels-top-left', 16)}<span>Local workspace</span>${icon('chevron-right', 13)}<strong title="${esc(s?.root)}">${esc(s?.name || 'Repositories')}</strong></div>
      <div class="workspace-tools">${s ? `<button type="button" class="workspace-search" aria-label="Search repository" aria-keyshortcuts="Control+k Meta+k" ${action('search')}>${icon('search', 16)}<span>Search repository</span><kbd>${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd></button>` : ''}
        <button type="button" class="button" aria-haspopup="dialog" ${action('user-guide')}>${icon('book-open', 16)}User guide</button></div>
    </header>
    <main><div class="page-head"><div><h1 tabindex="-1">${esc(page)}${sample ? ' ' + badge('Sample', 'violet') : ''}</h1><p>${s && page === mapPage ? 'Scanned ' + esc(new Date(s.scannedAt).toLocaleString()) + ' · ' + esc(stamp) : esc(descriptions[page])}</p></div><div class="page-actions">${s && page === mapPage && investigationReturn ? button('Back to investigation', 'return-investigation', 'arrow-left') : ''}${s ? button('Reload analysis', 'refresh', 'refresh-cw') + button('Rescan code', 'rescan', 'scan-line') + `<details class="workspace-menu"><summary aria-label="More workspace actions" title="More workspace actions">${icon('ellipsis', 18)}</summary><div>${button('Scan settings', 'scan-settings', 'settings-2')}${button('Open repository', 'open', 'folder-open')}</div></details>` : button('Open repository', 'open', 'folder-open', 'button primary')}</div></div>
    <div id="checkout-change" class="alert" role="alert" ${switchedCheckout ? '' : 'hidden'}>${esc(switchedCheckout)}</div>
    ${brokenLink ? `<div class="alert" role="alert">This selection may have moved or been removed. Showing the closest available area. <code>${esc(brokenLink.id)}</code> ${button('Search repository','search','search')} ${button('Retry link','retry-link','refresh-cw')}</div>` : ''}
    ${view.initialError ? `<div class="alert">Scan needs attention · ${esc(view.initialError)}</div>` : ''}
    ${view.scannerVersion !== SCANNER_VERSION ? '<div class="alert">This map was served by a different scanner version. Restart the local Cthru service to load the current scanner.</div>' : ''}
    ${page === 'Rules' ? '' : (view.ruleErrors || []).map((e) => `<div class="alert">Rule needs attention · ${esc(e)}</div>`).join('')}
    ${workspaceNotices(s)}
    ${!s ? '<section class="panel welcome"><h2>What would you like to understand?</h2><p>Open a local JavaScript or TypeScript repository to trace dependencies, plan a change or check an implementation. Cthru reads files without running your application.</p><button type="button" class="button" data-action="open-sample">Try Checkout · Sample</button><p>Start with two operations. Route order submissions through a service and keep receipt retrieval direct.</p></section>' : page === mapPage ? mapContent(s) : page === designPage ? '<div id="design-host"></div>' : page === investigationPage ? renderInvestigations(investigationState, idx) : page === 'Rules' ? renderRules(view, ruleId, ruleMaintenance, { dependencyPages: ruleDependencyPages }) : renderLens(view, page, lensRepositoryWide ? idx.root : selected, idx, { filter, pages: lensPages, repositoryWide: lensRepositoryWide, ruleId: lensRuleId })}
    </main><footer><span>Cthru <b>/</b> Repository explorer</span>${s ? `<span>${icon('git-commit-horizontal', 14)} Snapshot <code>${esc(stamp)}</code></span>` : ''}</footer></div>`;
  if (page === designPage && s) {
    showDesignEditor(document.querySelector('#design-host'), {
      view, idx, focus, mode: graphMode, includeExternal, allAreas,
      selected: ['edge','relationship'].includes(selected.kind) ? { ...selected, refIds: [selected.id] } : selected,
      nodeLimit: graphNodeLimit, entryFocusId: designEntryFocusId,
      startModule: designStartModule,
      request: (key, data = {}) => request(key, { stateRevision: view.stateRevision, ...data }),
      rescan: () => rescanActive(true),
      revealVerification: revealVerification === true,
      onExplore: id => locate(idx.getAny(id?.id ?? id) || focus, false),
      onSource: (fileId, startLine, endLine) => displaySource(fileId, startLine, endLine),
      reviewDesign: (design, confirmRepository = false) => openCurrentReview({
        design,
        confirmRepository,
        selectionId: 'repository',
      }),
      onNotice: notice,
    });
    designEntryFocusId = '';
    designStartModule = false;
  }
  if (page === mapPage && s) {
    const canvas = document.querySelector('#map-window');
    observedWidth = Math.floor(canvas.getBoundingClientRect().width);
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
  const declarations = item.kind === 'symbol' ? ancestry(item, idx).filter((node) => node.kind === 'symbol') : [];
  return [idx.root, ...chain, file, ...declarations].filter(Boolean);
}

// Selection, lens and menu changes can redraw the same viewport. Retain only
// that projection and invalidate it when staged source detail arrives.
let lastProjection;
function projectCurrentGraph() {
  const options = {
    snapshot: view.snapshot,
    analysis: view.agentAnalysis,
    idx,
    focus,
    overview: allAreas ? 'all' : 'main',
    mode: graphMode,
    includeExternal,
    neighborhoodId,
    overlay: currentRuleEvaluation(),
    pinId: projectedSelectionId || selected?.id || '',
    maxNodes: graphNodeLimit,
  };
  if (!lastProjection || Object.keys(options).some(key => lastProjection.options[key] !== options[key]))
    lastProjection = { options, graph: projectGraph(options) };
  return lastProjection.graph;
}

function mapContent(s) {
  const canGoBack = (mapHistoryEntry(history.state, mapHistorySession)?.depth ?? 0) > 0;
  const architecturePath = architectureAncestry(focus);
  const crumbs = architecturePath
    .map(
      (item, position) =>
        `${position ? icon('chevron-right', 12) : ''}<button title="${esc(item.title)}" ${position === architecturePath.length - 1 ? 'aria-current="location"' : ''} ${action('drill-graph', item.id, item.kind)}>${esc(item.title)}</button>`
    )
    .join('');
  const scope = view.rules.find((entry) => entry.rule.id === activeRule);
  currentGraph = projectCurrentGraph();
  // Search and shared links can arrive at a supporting area before the user
  // has opened the overview filter. Reveal an explicitly requested selection.
  if (!allAreas && currentGraph.otherAreaIds.includes(selected?.id)) {
    allAreas = true;
    currentGraph = projectCurrentGraph();
  }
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
  const neighborhoodControl = `<button type="button" class="subtle-button ${neighborhoodId ? 'chosen' : ''}" aria-pressed="${Boolean(neighborhoodId)}" ${action('focus-neighborhood')}${neighborhoodAvailable ? ' title="Show dependencies and dependants of the selection"' : ' disabled title="Select a visible node or connection first"'}>${icon('focus')}${neighborhoodId ? 'Show all' : 'Neighbors'}</button>`;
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
  const startHere = focus?.kind === 'repository' && selected?.kind === 'repository'
    ? s.coverage?.parsedFiles
      ? `<section class="start-here quick-start">${button('Overview', 'start-understand', 'compass', 'subtle-button')}
          ${button('Trace a function', 'start-trace', 'route', 'subtle-button')}
          ${button(view.hasReviewBaseline ? 'Review my changes' : 'Set a baseline', 'review-change', 'list-checks', 'subtle-button')}</section>`
      : `<section class="start-here empty-project"><div><strong>${s.files.some(f=>f.supported) ? 'No source was parsed. Check scan settings.' : 'Plan your first boundary'}</strong></div>
          <div>${button('Design the first boundary', 'start-design', 'pencil-ruler', 'button primary')}${button('Draft a local rule', 'new-rule', 'notebook-tabs')}${button('Preview Poteto setup', 'poteto-adoption-preview', 'package-plus')}</div></section>`
    : '';
  return `${startHere}<button type="button" class="metrics-toggle" aria-controls="repo-totals" aria-expanded="${totalsExpanded}" ${action('toggle-totals')}>${icon('chart-no-axes-column', 16)}<strong>Repository totals</strong><span>${s.coverage?.parsedFiles ?? 0} parsed · ${s.files.length.toLocaleString()} inventoried</span>${icon('chevron-down', 14)}</button>
    <div class="metrics" id="repo-totals">${metric('Components', s.components.length, 'boxes', 'violet')}${metric('Files', s.files.length, 'files', 'blue')}${metric('Declarations', s.declarationCount ?? s.files.reduce((sum, file) => sum + (file.symbolCount ?? file.symbols.length), 0), 'braces', 'teal')}${metric('Imports & re-exports, including external', s.importReferenceCount ?? s.edges.length, 'git-pull-request', 'amber')}<small class="metric-detail">${s.coverage?.unsupportedFiles ?? 0} inventory only (manifests, docs and other formats) · ${s.coverage?.excludedFiles ?? 0} outside scope · ${(s.coverage?.skippedByLimit ?? 0) + (s.coverage?.skippedByError ?? 0)} skipped · ${s.coverage?.partialParsedFiles ?? 0} partial. Totals include off-screen files and references. Agent relationships are counted separately (${view.agentAnalysis?.relationships?.length ?? 0}).</small></div>
    ${scope ? `<div class="scope-strip">${icon('focus', 16)} Rule scope · ${esc(scope.rule.title)} ${button('Clear', 'clear-scope', 'x', 'subtle-button')}</div>` : ''}
    <div class="workbench" data-pane="${workbenchPane}"><div class="workbench-views" role="group" aria-label="Explorer panels">${[['map','Map','workflow'],['details','Details','panel-right'],['connections','Connections','git-pull-request']].map(([id, label, glyph]) => `<button type="button" aria-pressed="${id === workbenchPane}" ${action('workbench-pane', id)}>${icon(glyph, 15)}${label}</button>`).join('')}</div>
    <div class="map-column"><div class="map-work"><section class="panel map-panel"><header class="panel-head"><div class="map-location">${canGoBack ? `<button type="button" class="map-back" aria-label="Back to previous map view" title="Back to previous map view" ${action('map-back')}>${icon('arrow-left', 15)}<span>Back</span></button>` : ''}<nav class="crumbs" aria-label="Map location">${icon('layers', 16)}${crumbs}</nav></div><div class="switcher" role="group" aria-label="Map view"><button title="Browse directories and packages" aria-pressed="${graphMode === 'structural'}" ${action('graph-mode', 'structural')} class="${graphMode === 'structural' ? 'chosen' : ''}">Structure</button><button title="Browse agent-defined features and their connections" aria-pressed="${graphMode === 'semantic'}" ${action('graph-mode', 'semantic')} class="${graphMode === 'semantic' ? 'chosen' : ''}" ${hasSemantic ? '' : 'disabled'}>Features</button></div></header>
    <div class="map-toolbar"><span class="map-hint">Source → dependency</span><div class="graph-tools">${button('Review selection', 'review-change', 'list-checks', 'subtle-button', selected?.id, selected?.kind)}<button class="subtle-button ${includeExternal ? 'chosen' : ''}" aria-pressed="${includeExternal}" ${action('toggle-external')}>${icon('package-open')}${includeExternal ? 'Hide external' : 'Show external'}</button>${neighborhoodControl}</div></div>
    ${currentGraph.otherAreaCount ? `<div class="overview-filter"><span>${currentGraph.nodes.length} visible · ${allAreas ? 'All areas' : 'Main areas'}</span><button type="button" class="subtle-button" ${action('overview-areas')}>${allAreas ? 'Show main areas' : 'Show all areas (+' + currentGraph.otherAreaCount + ')'}</button></div>` : ''}
    <div class="map-frame"><div class="zoom">${button('', 'graph-zoom-out', 'minus', 'icon-button')}${button('Fit', 'graph-fit', null, 'subtle-button')}${button('', 'graph-zoom-in', 'plus', 'icon-button')}<button type="button" class="subtle-button" aria-pressed="false" ${action('expand-map')}>Expand</button></div>
    <div id="map-window" aria-label="Directed architecture graph"></div></div>
    <div class="map-foot"><span class="legend"><i class="dependency-line"></i>Extracted dependency <i class="agent-line"></i>Agent relationship ${scope ? '<b class="legend-node scope-key"></b>Rule coverage' : ''}</span></div></section>
    <div class="map-context-actions">${currentGraph.hiddenNodes ? button(`Browse hidden nodes (${currentGraph.hiddenNodes})`, 'inspect-omitted', 'list-tree', 'subtle-button') : ''}${currentGraph.hiddenNodes && graphNodeLimit < 200 ? button(`Show ${Math.min(200 - graphNodeLimit, defaultGraphNodes, currentGraph.hiddenNodes)} more`, 'show-omitted', 'plus', 'subtle-button') : ''}</div>
    ${summary ? `<details class="map-coverage"><summary>Map coverage and limits</summary><p>${esc(summary)}</p>${button('Change scan coverage', 'scan-settings', 'settings-2', 'subtle-button')}</details>` : ''}</div>${connections()}</div>${inspector(view, selected, idx)}</div>`;
}

function connections() {
  const related = graphConnectionsForSelection(currentGraph, selected, idx, focus);
  const shown = related.slice(0, connectionLimit);
  return `<section class="panel connections"><header class="panel-head"><span>${icon('git-pull-request', 17)} Connections for this selection <small>${related.length}</small></span>${button('Follow a workflow', 'trace-workflow', 'route', 'subtle-button')}</header>${
    shown.length
      ? `<div class="edge-rows">${shown
          .map((edge) => {
            const chosen = selected.id === edge.id || edge.members?.includes(selected.id);
            const operations = edge.origin === 'extracted' && edge.count === 1
              ? idx.get('edge', edge.members[0])?.record?.bindingNames?.length : 0;
            const unit = operations > 1 ? ' · 1 statement, ' + operations + ' imported names' : '';
            return `<article class="edge-row ${chosen ? 'chosen' : ''}"><button class="edge-row-main" ${action('select-graph', edge.id, 'connection')}><span class="edge-sentence">${esc(edge.sourceLabel ?? edge.source)} <span class="edge-verb">${esc(edge.verb)}</span> ${esc(edge.targetLabel ?? edge.target)}</span><small>${esc(edgeDisplayLabel(edge))}${unit}</small></button><div class="edge-row-actions" aria-label="Actions for ${esc(edge.sourceLabel ?? edge.source)} to ${esc(edge.targetLabel ?? edge.target)}">${button('Inspect', 'select-graph', 'panel-right', 'subtle-button', edge.id, 'connection')}${button('Trace', 'trace-workflow', 'route', 'subtle-button', edge.id, 'connection')}${button('Review', 'review-change', 'list-checks', 'subtle-button', edge.id, 'connection')}${button('Design', 'design-connection', 'pencil-ruler', 'subtle-button', edge.id, 'connection')}</div></article>`;
          })
          .join('')}</div>`
      : selected.kind === 'symbol' && selected.file
        ? `<div class="empty">No investigated connections shown for this declaration. Imports belong to its file and do not prove calls.
            ${button('See file dependencies','locate','file-code-2','subtle-button',selected.file.id,'file')}
            ${button('Ask about this function','contract-request','bot','subtle-button',selected.id,'symbol')}</div>`
        : '<p class="empty">No directed relationships at this level.</p>'
  }${related.length > connectionLimit ? button('Show more connections', 'more-edges', 'chevron-down', 'more') : ''}</section>`;
}

function drawGraph() {
  const host = document.querySelector('#map-window');
  if (!host?.clientWidth || !currentGraph) return;
  graphController = mountArchitectureGraph(host, currentGraph, {
    selectedId: graphSelectionId(currentGraph, selected, idx),
    transform: graphTransform,
    onTransform(next) {
      graphTransform = next;
      scheduleMapHistoryState();
    },
  });
  if (revealOnDraw) {
    graphController.revealSelection();
    revealOnDraw = false;
  }
}
