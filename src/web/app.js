import './style.css';
import { layoutMap } from './map.ts';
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
  edgeLabel,
  testFile,
  proseFile,
  buildIndex,
  childrenOf,
  ancestry,
  memberIds,
} from './items.js';
import { inspector } from './inspector.js';
import { renderRules, openRuleEditor } from './rule-view.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const mapPage = 'Architecture map';
let view, idx, focus, selected;
let page = mapPage,
  tab = 'structure',
  offset = 0,
  zoom = 1,
  filter = '',
  activeRule = '',
  ruleId = '';
let connectionLimit = 8,
  busy = false,
  noticeTimer,
  observedWidth = 0;
const resize = new ResizeObserver((entries) => {
  const width = Math.floor(entries[0].contentRect.width);
  if (width && width !== observedWidth) {
    observedWidth = width;
    drawMap();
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
          body: JSON.stringify({ root: view?.snapshot?.root, revision: view?.snapshot?.revision, ...data }),
        }
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request failed.');
  return result;
}

function accept(next, reset = false) {
  view = next;
  if (view.snapshot) {
    idx = buildIndex(view.snapshot);
    focus = (!reset && focus && idx.get(focus.kind, focus.id)) || idx.root;
    selected = (!reset && selected && idx.get(selected.kind, selected.id)) || focus;
  }
  if (reset) {
    page = mapPage;
    activeRule = '';
    ruleId = '';
    offset = 0;
    zoom = 1;
    filter = '';
    tab = 'structure';
  }
  render();
}

function modelEvidence() {
  const rows = [];
  for (const entry of Object.values(view.explanations ?? {})) {
    for (const evidence of entry.result.evidence ?? []) {
      if (evidence.category !== page) continue;
      const related = idx.get(entry.selection.kind, entry.selection.id);
      rows.push(
        `<div class="rule-ref">${badge(entry.stale ? 'Needs refresh' : 'Model · ' + evidence.status, 'violet')}<p>${esc(evidence.description)}</p>${related ? button(related.title, 'locate', related.icon, 'text-link', related.id, related.kind) : ''}</div>`
      );
    }
  }
  return rows.length
    ? '<section class="detail-section"><h4>Model evidence</h4>' + rows.join('') + '</section>'
    : '';
}

function layerContent(s) {
  const rules = view.rules.filter((entry) => entry.rule.categories.includes(page));
  let records, heading, sub;
  if (page === 'Static analysis') {
    records = s.edges.map((edge) => ({
      item: idx.get('edge', edge.id),
      label: edge.specifier,
      sub: idx.files.get(edge.sourceId)?.path + ':' + edge.line,
      tag: edge.resolution,
    }));
    heading = 'Import references';
    sub = 'Static references extracted from the current snapshot.';
  } else {
    const files = s.files.filter((f) =>
      page === 'Codebase' ? f.supported : page === 'Verification' ? testFile(f.path) : proseFile(f.path)
    );
    records = files.map((file) => ({
      item: idx.get('file', file.id),
      label: file.path,
      sub: page === 'Verification' ? 'Discovered by file name or test directory' : words(file.language),
      tag: page === 'Verification' ? 'Execution unknown' : file.supported ? 'Parsed' : 'Source',
    }));
    heading =
      page === 'Codebase'
        ? 'Source files'
        : page === 'Verification'
          ? 'Test files'
          : 'Documentation & guidance';
    sub =
      page === 'Verification'
        ? 'Cthru discovered these files by path. Test execution results are unavailable.'
        : page === 'Prose'
          ? 'Open guidance in the source viewer. Compatible YAML can be copied into workspace rules.'
          : 'Select a file to inspect its declarations and source.';
  }
  const matched = records.filter((x) => (x.label + ' ' + x.sub).toLowerCase().includes(filter.toLowerCase()));
  return `<div class="layer-layout"><section class="panel"><header class="panel-head"><span>${icon(catIcons[cats.indexOf(page)])} ${esc(heading)} <small>${records.length}</small></span></header><div class="layer-pad"><p>${esc(sub)}</p><label class="searchbox">${icon('search')}<input id="layer-search" placeholder="Filter records…" value="${esc(filter)}"></label></div>
    <div class="record-list">${
      matched
        .slice(offset, offset + 40)
        .map(
          ({ item, label, sub, tag }) =>
            `<button class="record" ${action('locate', item.id, item.kind)}><span class="tile ${item.color}">${icon(item.icon)}</span><span><strong>${esc(label)}</strong><small>${esc(sub)}</small></span>${badge(tag)}</button>`
        )
        .join('') || '<p class="empty">No matching records in this snapshot.</p>'
    }</div>${matched.length > 40 ? `<div class="pager">${offset > 0 ? button('Previous', 'prev-layer', 'chevron-left', 'subtle-button') : ''}${offset + 40 < matched.length ? button('Next', 'next-layer', 'chevron-right', 'subtle-button') : ''}</div>` : ''}</section>
    <aside class="panel layer-rules"><header class="panel-head"><span>${icon('notebook-tabs')} Requirements</span></header><div class="layer-pad">${rules.map((r) => `<div class="rule-ref">${button(r.rule.title, 'rule', 'notebook-tabs', 'text-link', r.rule.id)}<small>${esc(r.stale ? 'Stale evidence' : r.evaluation.statusLabel)}</small></div>`).join('') || '<p>No requirements assigned to this view.</p>'}${button('New rule', 'new-rule', 'plus', 'button')}${modelEvidence()}</div></aside></div>`;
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

function showSearch() {
  showDialog(
    'Search snapshot',
    `<div class="dialog-pad"><label class="searchbox">${icon('search')}<input id="search-query" autofocus placeholder="Find a component, file, or declaration…"></label><div id="search-results"></div></div>`
  );
  const input = document.querySelector('#search-query');
  const update = () => {
    const term = input.value.trim().toLowerCase();
    const hits = [...idx.items.values()].filter(
      (x) =>
        x.kind !== 'edge' &&
        x.kind !== 'repository' &&
        (x.title + ' ' + (x.file?.path ?? '')).toLowerCase().includes(term)
    );
    document.querySelector('#search-results').innerHTML =
      hits
        .slice(0, 35)
        .map(
          (x) =>
            `<button class="record" ${action('locate', x.id, x.kind)}>${icon(x.icon)}<span><strong>${esc(x.title)}</strong><small>${esc(x.file?.path || x.kind)}</small></span></button>`
        )
        .join('') || '<p>No matches.</p>';
  };
  input.addEventListener('input', update);
  update();
  input.focus();
}

function showModel() {
  showDialog(
    'Model enrichment',
    `<div class="dialog-pad">${badge(view.model.configured ? 'Configured' : 'Not configured', view.model.configured ? 'teal' : 'amber')}<p>On-demand explanations use OpenAI. Generating one sends the selected structure and relevant source excerpts to the provider.</p><div class="kv"><span>Model</span><strong>${esc(view.model.model)}</strong></div><p>Set these variables in the terminal that runs Cthru, then restart the server.</p><h4>PowerShell</h4><pre class="signature">$env:OPENAI_API_KEY = "your-key"
$env:OPENAI_MODEL = "${esc(view.model.model)}"
npm start</pre><p>The API key stays on the local server.</p></div>`
  );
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
      accept(next, true);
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
  if (dialog.open) dialog.close();
  const parents = ancestry(item, idx);
  focus =
    drill && ['file', 'component', 'repository'].includes(item.kind) ? item : parents.at(-2) || idx.root;
  selected = item;
  page = mapPage;
  tab = 'structure';
  zoom = 1;
  connectionLimit = 8;
  const pos = childrenOf(focus, idx, view.snapshot).findIndex((x) => x.id === item.id);
  offset = Math.max(0, Math.floor(pos / 6) * 6);
  render();
}

async function act(el) {
  const { action: a, id, kind } = el.dataset;
  if (a === 'close') {
    if (dialog.open) dialog.close();
    return;
  }
  if (a === 'open') return openPath();
  if (a === 'mobile') {
    app.classList.toggle('nav-open');
    return;
  }
  if (a === 'model') return showModel();
  if (!view.snapshot) return openPath();
  const item = idx.get(kind, id);
  switch (a) {
    case 'page':
      page = id;
      offset = 0;
      filter = '';
      app.classList.remove('nav-open');
      render();
      break;
    case 'search':
      showSearch();
      break;
    case 'select':
      if (item) {
        selected = item;
        connectionLimit = 8;
        render();
      }
      break;
    case 'locate':
      locate(item, false);
      break;
    case 'drill':
      locate(item, true);
      break;
    case 'tab':
      tab = id;
      offset = 0;
      render();
      break;
    case 'more-edges':
      connectionLimit += 20;
      render();
      break;
    case 'prev':
    case 'next':
      offset += a === 'prev' ? -6 : 6;
      drawMap();
      break;
    case 'prev-layer':
    case 'next-layer':
      offset += a === 'prev-layer' ? -40 : 40;
      render();
      break;
    case 'zoom-in':
    case 'zoom-out':
    case 'zoom-reset':
      zoom =
        a === 'zoom-reset'
          ? 1
          : Math.max(0.65, Math.min(1.75, Math.round((zoom + (a === 'zoom-in' ? 0.15 : -0.15)) * 100) / 100));
      render();
      break;
    case 'source':
      await displaySource(id, Number(el.dataset.line) || 1, Number(el.dataset.end) || 80);
      break;
    case 'refresh':
      if (busy) break;
      busy = true;
      el.disabled = true;
      el.textContent = 'Refreshing…';
      try {
        accept(await request('refresh', {}));
        notice('Snapshot and workspace rules refreshed.');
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
            : entry?.raw;
      await openRuleEditor({
        dialog,
        view,
        entry,
        raw,
        request,
        notice,
        onSave(next, savedId) {
          page = 'Rules';
          ruleId = typeof savedId === 'string' ? savedId : next.rules.at(-1)?.rule.id;
          activeRule = ruleId;
          if (dialog.open) dialog.close();
          accept(next);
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
        if (view === original) accept(await request('state'));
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
  const el = event.target.closest('.map-node');
  if (el) locate(idx.get(el.dataset.kind, el.dataset.id), true);
});
app.addEventListener('input', (event) => {
  if (event.target.id === 'layer-search') {
    filter = event.target.value;
    offset = 0;
    render();
    const input = document.querySelector('#layer-search');
    input.focus();
    input.setSelectionRange(filter.length, filter.length);
  }
});
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  }
});
request('state')
  .then((data) => accept(data, true))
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
    <div class="nav-label">Workspace</div>${nav(mapPage, 'network')}${nav('Rules', 'notebook-tabs', null, view.rules?.length || 0)}
    <div class="nav-label views-label">Poteto views</div>${cats.map((c, i) => nav(c, catIcons[i])).join('')}</div>
    <div class="side-bottom"><button ${action('model')}><span class="tile violet">${icon('sparkles', 17)}</span><span><b>Model enrichment</b><small>${view.model.configured ? esc(view.model.model) : 'Not configured'}</small></span>${icon('chevron-right', 14)}</button></div></aside>
    <div class="main-shell"><header class="topbar"><div class="row"><button class="icon-button mobile-menu" aria-label="Toggle navigation" ${action('mobile')}>${icon('menu')}</button>${icon('panels-top-left', 16)}<span>Workspace</span><b>/</b><strong>${esc(s?.name || 'Repositories')}</strong></div><span class="local-status"><i></i> Local workspace</span></header>
    <main><div class="page-head"><div><h1>${esc(page)}</h1><p>${esc(descriptions[page])}</p></div><div class="page-actions">${s ? button('Refresh', 'refresh', 'refresh-cw') : ''}${button('Open repository', 'open', 'folder-open', 'button primary')}</div></div>
    ${view.initialError ? `<div class="alert">Scan needs attention · ${esc(view.initialError)}</div>` : ''}
    ${(view.ruleErrors || []).map((e) => `<div class="alert">Rule needs attention · ${esc(e)}</div>`).join('')}
    ${staleExplanations()}
    ${s?.warnings?.length ? `<details class="warning-details"><summary>${s.warnings.length} scanner notice(s)</summary>${s.warnings.map((x) => `<p>${esc(x.path || '')} ${esc(x.message ?? x)}</p>`).join('')}</details>` : ''}
    ${!s ? '<section class="panel empty">Open a local JavaScript or TypeScript repository to start a map.</section>' : page === mapPage ? mapContent(s) : page === 'Rules' ? renderRules(view, ruleId) : layerContent(s)}
    </main><footer><span>Cthru <b>/</b> Repository explorer</span>${s ? `<span>${icon('git-commit-horizontal', 14)} Snapshot <code>${esc(stamp)}</code></span>` : ''}</footer></div>`;
  if (page === mapPage && s) {
    const canvas = document.querySelector('#map-window');
    observedWidth = 0;
    resize.observe(canvas);
    drawMap();
  }
}

function metric(label, value, glyph, tone) {
  return `<div class="metric"><span class="metric-icon ${tone}">${icon(glyph, 19)}</span><div><small>${esc(label)}</small><strong>${Number(value).toLocaleString()}</strong></div></div>`;
}
function mapContent(s) {
  const crumbs = ancestry(focus, idx)
    .map(
      (a, i) =>
        `${i ? icon('chevron-right', 12) : ''}<button ${action('drill', a.id, a.kind)}>${esc(a.title)}</button>`
    )
    .join('');
  const scope = view.rules.find((x) => x.rule.id === activeRule);
  return `<div class="metrics">${metric('Components', s.components.length, 'boxes', 'violet')}${metric('Files', s.files.length, 'files', 'blue')}${metric(
    'Declarations',
    s.files.reduce((sum, f) => sum + f.symbols.length, 0),
    'braces',
    'teal'
  )}${metric('Import references', s.edges.length, 'git-pull-request', 'amber')}</div>
    ${scope ? `<div class="scope-strip">${icon('focus', 16)} Scope · ${esc(scope.rule.title)} ${button('Clear', 'clear-scope', 'x', 'subtle-button')}</div>` : ''}
    <div class="workbench"><div class="map-column"><section class="panel map-panel"><header class="panel-head"><span>${icon('workflow', 17)} Repository map</span><div class="switcher"><button ${action('tab', 'structure')} class="${tab === 'structure' ? 'chosen' : ''}">Structure</button><button ${action('tab', 'imports')} class="${tab === 'imports' ? 'chosen' : ''}">Imports</button></div></header>
    <div class="map-toolbar"><div class="crumbs">${icon('layers', 14)}${crumbs}</div><button class="icon-button" aria-label="Search snapshot" title="Search snapshot" ${action('search')}>${icon('search')}</button></div>
    <div id="map-window" aria-label="Architecture diagram"></div>
    <div class="map-foot"><span class="legend"><i></i>${tab === 'structure' ? 'Contains' : 'Imports'}${tab === 'structure' ? `<b class="legend-node ${activeRule ? 'scope-key' : ''}"></b>${activeRule ? 'Rule subject' : 'Selected'}` : ''}</span>${tab === 'structure' ? `<div class="zoom">${button('', 'zoom-out', 'minus', 'icon-button')}<button ${action('zoom-reset')} title="Reset zoom">${Math.round(zoom * 100)}%</button>${button('', 'zoom-in', 'plus', 'icon-button')}</div>` : '<small>Source → target</small>'}</div></section>
    ${connections(s)}</div>${inspector(view, selected, idx)}</div>`;
}

function connections(s) {
  const context = selected.kind === 'edge' ? focus : selected;
  const ids = new Set(memberIds(context, s));
  const edges = s.edges
    .filter((e) => ids.has(e.sourceId) || ids.has(e.targetId))
    .sort((a, b) => (a.resolution !== 'internal') - (b.resolution !== 'internal'));
  return `<section class="panel connections"><header class="panel-head"><span>${icon('git-pull-request', 17)} Connections <small>${edges.length}</small></span></header>
  ${
    edges.length
      ? `<div class="edge-rows">${edges
          .slice(0, connectionLimit)
          .map(
            (e) =>
              `<button class="edge-row ${selected.id === e.id ? 'chosen' : ''}" ${action('select', e.id, 'edge')}><span>${esc(idx.files.get(e.sourceId)?.path)}</span>${icon('arrow-right', 14)}<span>${esc(idx.files.get(e.targetId)?.path || e.specifier)}</span><small>${esc(edgeLabel(e))}</small></button>`
          )
          .join('')}</div>`
      : '<p class="empty">No import references for this selection.</p>'
  }
  ${edges.length > connectionLimit ? button('Show more connections', 'more-edges', 'chevron-down', 'more') : ''}</section>`;
}

function graphData() {
  if (tab === 'structure') return childrenOf(focus, idx, view.snapshot).map((item) => ({ item }));
  const s = view.snapshot;
  if (focus.kind === 'repository') {
    // Each entry represents a real, directed file import, grouped by its component pair.
    const pairs = new Map();
    for (const e of s.edges) {
      const source = idx.files.get(e.sourceId),
        target = idx.files.get(e.targetId);
      if (!source || !target || source.componentId === target.componentId) continue;
      const key = JSON.stringify([source.componentId, target.componentId]);
      if (!pairs.has(key))
        pairs.set(key, {
          item: idx.get('component', target.componentId),
          from: idx.get('component', source.componentId),
          edge: e,
          count: 0,
        });
      pairs.get(key).count++;
    }
    return [...pairs.values()];
  }
  const ids = new Set(memberIds(focus, s));
  return s.edges
    .filter((e) => ids.has(e.sourceId))
    .map((edge) => ({ item: idx.get('edge', edge.id), edge, from: idx.get('file', edge.sourceId) }));
}

function drawMap() {
  const host = document.querySelector('#map-window');
  if (!host || !view.snapshot) return;
  const data = graphData();
  const pageSize = 6;
  offset = Math.min(Math.max(0, offset), Math.max(0, Math.floor((data.length - 1) / pageSize) * pageSize));
  const shown = data.slice(offset, offset + pageSize);
  const g = layoutMap((host.clientWidth || 620) / zoom, shown.length);
  const scope = view.rules.find((x) => x.rule.id === activeRule)?.evaluation.included;
  function node(item, x, y, parent = false) {
    const inScope = scope && memberIds(item, view.snapshot).some((id) => scope.includes(id));
    return `<button style="left:${x}px;top:${y}px;width:${g.cardWidth}px" class="map-node ${parent ? 'parent' : ''} ${selected.id === item.id && selected.kind === item.kind ? 'selected' : ''} ${inScope ? 'in-scope' : ''}" ${action('select', item.id, item.kind)} title="${esc(item.title)}"><span class="tile ${item.color}">${icon(item.icon, 18)}</span><span class="node-copy"><strong>${esc(item.title)}</strong><small>${esc(item.subtitle)}</small></span></button>`;
  }
  if (tab === 'imports') {
    host.innerHTML = `<div class="import-graph">${shown.length ? shown.map(({ item, from, edge, count }) => `<button class="pair" ${action('select', edge.id, 'edge')} title="Inspect import source"><span>${icon(from.icon)}${esc(from.title)}</span><i>${icon('arrow-right', 16)}<small>${count ? count + ' ref' + (count > 1 ? 's' : '') : edgeLabel(edge)}</small></i><span>${icon(item.icon)}${esc(item.title)}</span></button>`).join('') : '<p class="empty">No outgoing imports at this level.</p>'}</div>${pager()}`;
    return;
  }
  const nodes = shown.map(({ item }, i) => node(item, g.children[i].x, g.children[i].y)).join('');
  const paths = g.children
    .map((c) => `<path d="${c.path}"/><circle cx="${c.x}" cy="${c.y + 28}" r="2.5"/>`)
    .join('');
  host.innerHTML = `<div class="diagram-scroll"><div style="width:${g.width * zoom}px;height:${g.height * zoom}px"><div class="diagram" style="width:${g.width}px;height:${g.height}px;transform:scale(${zoom})">
    <svg width="${g.width}" height="${g.height}" aria-hidden="true">${paths}</svg>${node(focus, g.parent.x, g.parent.y, true)}${nodes}${!shown.length ? '<div class="no-children">No child declarations</div>' : ''}</div></div></div>${pager()}`;
  function pager() {
    if (data.length <= pageSize) return '';
    return `<div class="pager">${offset > 0 ? button('Previous', 'prev', 'chevron-left', 'subtle-button') : ''}<span>${offset + 1}–${offset + shown.length} of ${data.length}</span>${offset + pageSize < data.length ? button('Next', 'next', 'chevron-right', 'subtle-button') : ''}</div>`;
  }
}
