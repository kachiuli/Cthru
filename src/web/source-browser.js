import { action, badge, endpointNames, esc, icon, words } from './items.js';

export function openSearch({ dialog, showDialog, request, idx, analysis }, options = {}) {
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
  const input = dialog.querySelector('#search-query');
  const results = dialog.querySelector('#search-results');
  const count = dialog.querySelector('#search-count');
  input.setAttribute('aria-controls', 'search-results');
  input.setAttribute('aria-describedby', 'search-count');
  let start = 0, searchGeneration = 0;
  const pageSize = 35;
  const areas = [
    ...(analysis?.groups ?? []).filter(group => group.parentId === 'repository').map(group => idx.get('group', group.id)),
    ...idx.physicalChildren(idx.root),
  ].filter(Boolean);
  const display = (hits, term, total = hits.length) => {
    if (!dialog.open) return;
    const end = Math.min(total, start + hits.length);
    count.textContent = total ? `${term ? 'Matches' : activeKind ? kinds.find(([kind]) => kind === activeKind)?.[1] : 'Top-level areas'} · ${start + 1}–${end} of ${total.toLocaleString()}` : 'No matches. Try a name, file path, or node ID.';
    results.innerHTML = hits.map((x) => {
      const title = x.title || (x.kind === 'edge' && x.description) || x.name || x.id;
      const source = x.sourceId && idx.getAny(x.sourceId);
      const file = idx.files.get(x.fileId ?? x.sourceId);
      const owner = idx.getAny(file?.componentId)?.title || source?.title;
      const path = x.sourcePath || x.path || x.filePath || file?.path || source?.record?.path;
      const line = x.startLine ?? x.line;
      let location = [owner, path && path + (line ? ':' + line : '')].filter(Boolean).join(' · ');
      if (x.kind === 'relationship') {
        const [from, to] = endpointNames(source, x.targetId && idx.getAny(x.targetId));
        location = (from || location || 'Unknown source') + ' → ' +
          (to || x.targetId?.replace(/^external:/, '') || 'receiver unknown');
      }
      const category = ({symbol:'Declaration', edge:'Source reference', relationship:'Investigated operation',
        component:'Area', directory:'Folder', group:'Feature'})[x.kind] || words(x.kind);
      const glyph = x.icon ?? ({ symbol: 'braces', file: 'file-code-2', directory: 'folder-tree', package: 'package', component: 'folder', group: 'shapes' })[x.kind] ?? 'box';
      return `<button class="record" ${action('locate', x.id, x.kind)}>${icon(glyph)}<span><strong>${esc(title)}</strong><small>${esc(category)}${location ? ' · ' + esc(location) : ''}</small></span></button>`;
    }).join('') + (total > pageSize ? `<div class="search-paging"><button class="button" type="button" data-shift="-1" ${start ? '' : 'disabled'}>Previous</button><button class="button" type="button" data-shift="1" ${end < total ? '' : 'disabled'}>Next</button></div>` : '');
  };
  let timer;
  let pending;
  const update = () => pending = search();
  async function search() {
    clearTimeout(timer);
    if (!input.isConnected || !dialog.open) return;
    const generation = ++searchGeneration;
    const term = input.value.trim().toLowerCase();
    results.removeAttribute('aria-busy');
    if (!term && !activeKind) return display(areas.slice(start, start + pageSize), '', areas.length);
    results.replaceChildren();
    results.setAttribute('aria-busy', 'true');
    count.textContent = 'Searching the repository…';
    try {
      const response = await request('query', {
        collection: 'nodes', query: term, offset: start, limit: pageSize,
        ...(activeKind ? { kind: activeKind } : {}),
      });
      if (generation !== searchGeneration || !dialog.open || !input.isConnected) return;
      display(response.items, term, response.total);
    } catch (error) {
      if (generation !== searchGeneration || !dialog.open || !input.isConnected) return;
      count.textContent = error.message;
      results.innerHTML = '';
    } finally {
      if (generation === searchGeneration) results.removeAttribute('aria-busy');
    }
  }
  results.addEventListener('click', async event => {
    const shift = event.target.closest('[data-shift]')?.dataset.shift;
    if (!shift) return;
    start += Number(shift) * pageSize;
    await update();
    results.querySelector('.record')?.focus();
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
  input.addEventListener('input', () => {
    ++searchGeneration;
    pending = null;
    results.removeAttribute('aria-busy');
    results.replaceChildren();
    count.textContent = 'Searching the repository…';
    start = 0;
    clearTimeout(timer);
    timer = setTimeout(update, 180);
  });
  input.addEventListener('keydown', async event => {
    if (!['ArrowDown', 'Enter'].includes(event.key) || event.isComposing) return;
    event.preventDefault();
    const current = pending ?? update();
    await current;
    if (current !== pending) return;
    const first = results.querySelector('.record');
    if (document.activeElement !== input || !first) return;
    first.focus();
    if (event.key === 'Enter') first.click();
  });
  update();
  input.focus();
}

export async function openSource({ dialog, showDialog, request, notice, root }, fileId, start = 1, end = 80) {
  const src = await request('source', { fileId, startLine: start, endLine: Math.min(end, start + 159) });
  let activeLine = src.startLine;
  const lines = src.text.split(/\r?\n/);
  const absolute = `${root.replace(/[\\/]+$/, '')}/${src.path}`.replace(/\\/g, '/');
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
      if (generation === searchGeneration && form.isConnected) output.textContent = error.message;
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
        const current = code.querySelector('[aria-current=line]');
        if (current) {
          current.tabIndex = -1;
          current.focus({ preventScroll: true });
          current.scrollIntoView({ block: 'nearest' });
        }
      } catch(error) { notice(error.message); }
      return;
    }
    const next = event.target.closest('[data-source-search-next]')?.dataset.sourceSearchNext;
    if (next) {
      await searchPage(Number(next));
      (output.querySelector('button') ?? form.elements.literal).focus();
    }
  });
}
