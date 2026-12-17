import './diagram-canvas.css';
import './diagrams.css';
import { diagramEditor } from './diagram-editor.js';
import { diagramLabels } from '../design/diagram-prompt.js';
import { badge, button, esc, icon, selectionTitle, words } from './items.js';
import { agentWorkspaceInstructions, cliCommand, isWindowsRepository, shellLiteral } from './agent-request.js';
import { diagramKinds, diagramSource } from '../diagram-sources.js';
import { diagramTypes, diagramPages, investigatedDiagrams, structuralDiagram, selectedFiles,
  importLabel, isolateImport } from './diagram-model.js';
import { renderDiagramCanvas } from './diagram-canvas.js';
import { sourcePurpose } from '../source-purpose.js';
import { isNodeEntry } from '../dependency-description.js';

const structural = new Set(['system', 'c4', 'component']);
const groups = [
  ['Architecture', ['system','c4','component','deployment']],
  ['Data and types', ['data-flow','entity','class']],
  ['Behavior and requirements', ['sequence','activity','state','use-case']],
];
const guidance = {
  'use-case':'Ask your coding agent to identify actors and their goals from requirements or user-facing code.',
  'data-flow':'Investigate an interaction and record its inputs or outputs. An import alone gives no direction for the data.',
  sequence:'On the map, follow and save a workflow with cited steps, or ask your coding agent to investigate an interaction.',
  state:'Choose a function with explicit switch cases and transitions, or ask your agent to trace the state changes.',
  activity:'Choose a file containing a function or method with a body.',
  class:'Choose a JavaScript or TypeScript file with class or interface declarations.',
  entity:'Open a Prisma schema or ask your agent to trace the database schema and its relationships.',
  deployment:'Open a Docker Compose manifest or ask your agent to investigate the deployment configuration.',
};

const option = (id, label, current) =>
  `<option value="${esc(id)}"${current === id ? ' selected' : ''}>${esc(label)}</option>`;
const control = (action, title, glyph, disabled = false) =>
  `<button type="button" class="button" data-dg="${action}" ${disabled ? 'disabled' : ''}>${icon(glyph)}${esc(title)}</button>`;

export function diagramPrompt(kind, selection, viewer, snapshot) {
  const windows = isWindowsRepository(snapshot.root);
  const cli = cliCommand(viewer, windows);
  return [
    `Prepare a source-backed ${diagramTypes[kind][0]} for ${snapshot.name} in Cthru. Leave the source and rules unchanged.`,
    agentWorkspaceInstructions(snapshot.root, viewer),
    `Check that the viewer has the intended checkout. Start with ${cli} context ${shellLiteral(selection, windows)} and focused source queries.`,
    `Use ${cli} query diagrams to check for existing work. Get a fresh ${cli} template. Populate its diagrams array and use ${cli} submit FILE.`,
    `Each diagram needs id (diagram:slug), kind "${kind}", title, basis (documented or inferred), evidence [{fileId,startLine,endLine}], nodes [{id,label,kind}] and edges [{id,source,target,label}]. Use unique lowercase local slugs for shapes and arrows. Link individual elements with a zero-based evidenceIndex. Record limitations in notes.`,
    kind === 'sequence' ? 'List messages in supported order. Do not infer timing from an import or a shared endpoint.' : '',
    kind === 'use-case' ? 'Use actor and use-case node kinds. Cite who can do what.' : '',
    'Use at most 40 nodes, 80 edges and 30 citations per diagram. If the evidence is insufficient, report the gap. Never invent an endpoint, actor, deployment or behavioral claim.',
  ].filter(Boolean).join('\n');
}

function exportPage(page, pageIndex, total) {
  const template = document.createElement('template');
  template.innerHTML = renderDiagramCanvas(page);
  const svg = template.content.querySelector('svg');
  const description = document.createElementNS(svg.namespaceURI, 'desc');
  description.textContent = [page.title, page.basis || 'Extracted', page.stale && 'Stale evidence',
    `Page ${pageIndex + 1} of ${total}`, ...page.notes ?? []].filter(Boolean).join(' · ');
  svg.prepend(description);
  const link = document.createElement('a');
  link.download = 'cthru-' + page.kind + '-' + (pageIndex + 1) + '.svg';
  link.href = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], {type:'image/svg+xml'}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function paragraph(label, list) {
  return list?.length ? `<p><strong>${esc(label)}</strong><br>${list.map(esc).join('<br>')}</p>` : '';
}

export function mountDiagrams(host, options) {
  const {view, idx, selected, settings:s, request, onChange, onNotice} = options;
  const area = selectedFiles(selected,idx);
  const name = selectionTitle(selected, idx);
  if (!diagramKinds.includes(s.kind)) s.kind = 'component';
  let revision = 0, diagrams, diagram, pages, selectedItem, sourceList, citations, fileLimit = 50;
  let notices = [], zoom = 1, manualZoom = false;
  const scope = () => s.whole ? null : area;
  const find = selector => host.querySelector(selector);
  const active = () => pages[s.page];
  const currentFile = () => sourceList.find(file => file.id === s.fileId);
  const heading = (kind) => diagramTypes[kind][0];
  const editor = diagramEditor({...options,visible:() => host.isConnected}, present, () => {
    s.page = 0;
    s.item = '';
    load();
  });

  function present(id) {
    if (!host.isConnected) return;
    revision++;
    diagram = editor.projection();
    diagrams = [diagram];
    notices = [];
    s.item = id || '';
    host.innerHTML = editor.header() + '<div class="dg-content"></div>';
    show(true);
  }

  function toolbar() {
    return `<div class="dg-bar">
      <label>Diagram<select id="diagram-kind">${groups.map(([title, kinds]) =>
        `<optgroup label="${title}">${kinds.map(kind => option(kind,heading(kind),s.kind)).join('')}</optgroup>`).join('')}</select></label>
      <label>Scope<select id="diagram-scope">${area ? option('area',name,s.whole ? '' : 'area') : ''}
        ${option('repository','Entire repository',s.whole || !area ? 'repository' : '')}</select></label>
      ${structural.has(s.kind) ? `<label class="dg-check"><input id="diagram-support" type="checkbox" ${s.support ? 'checked' : ''}> Include tests and tools</label>` : ''}
      ${editor.launch()}
      ${control('agent','Prepare agent request','bot')}
    </div>`;
  }

  async function load() {
    manualZoom = false;
    const token = ++revision;
    const kind = s.kind;
    const files = scope();
    sourceList = view.snapshot.files.filter(file => (!files || files.has(file.id)) && diagramSource(kind,file));
    if (!currentFile()) s.fileId = (sourceList.find(file => file.id === selected.file?.id) ??
      sourceList.find(file => (file.purpose ?? sourcePurpose(file.path)) === 'application') ?? sourceList[0])?.id;
    const file = currentFile();
    host.innerHTML = toolbar() + `<div class="dg-subhead">${esc(diagramTypes[kind][1])}</div>
      ${file ? `<div class="dg-files"><label>Source file <select id="diagram-file"></select></label>
        ${sourceList.length > 12 ? '<input type="search" aria-label="Filter diagram files" id="diagram-search" placeholder="Find a file…">' : ''}
        <small id="diagram-matches"></small></div>` : ''}
      <div class="dg-content" aria-live="polite"><p>Reading diagram evidence…</p></div>`;
    if (file) fileOptions();
    onChange();
    try {
      const symbolId = files && selected.kind === 'symbol' && ['activity','state'].includes(kind)
        ? selected.id : undefined;
      const result = kind === 'sequence' || file ? await request('diagram',{kind,fileId:file?.id,symbolId}) : {};
      if (!host.isConnected || revision !== token) return;
      const saved = investigatedDiagrams(kind, view.agentAnalysis ?? {}, idx, files, result.workflows);
      notices = result.notice ? [result.notice,...saved.notices] : saved.notices;
      const auto = structural.has(kind) ? [structuralDiagram(kind, view, idx, files, s.support)] :
        (result.diagrams ?? []).map(d => ({...d,sourcePath:file?.path}));
      diagrams = [...auto.filter(d => d.nodes.length), ...saved.diagrams];
      diagram = diagrams.find(d => d.id === s.diagramId) ?? diagrams[0];
      show();
    } catch (error) {
      if (token === revision && host.isConnected)
        find('.dg-content').innerHTML = '<p role="alert" class="alert">' + esc(error.message) + '</p>';
    }
  }

  function fileOptions() {
    const query = find('#diagram-search')?.value.trim().toLowerCase() ?? '';
    const matches = sourceList.filter(file => file.path.toLowerCase().includes(query));
    const shown = matches.slice(0,fileLimit);
    const pinned = !shown.includes(currentFile()) ? option(s.fileId,currentFile().path + ' (current)',s.fileId) : '';
    find('#diagram-file').innerHTML = pinned + shown.map(f => option(f.id,f.path,s.fileId)).join('');
    find('#diagram-matches').innerHTML = shown.length + ' of ' + matches.length + (matches.length === 1 ? ' candidate' : ' candidates') +
      (shown.length < matches.length ? control('more-files','Show more','plus') : '');
  }

  function show(locate = false) {
    if (!diagram) {
      selectedItem = null;
      find('.dg-content').innerHTML = `<div class="dg-empty panel">${icon('scan-search',30)}
        <h2>${notices.length ? 'Diagram unavailable' : 'No supported ' + esc(heading(s.kind).toLowerCase()) + ' here'}</h2>
        <p>${esc(guidance[s.kind] || 'Include supporting files or check the scan settings.')}</p>
        ${notices.map(n => '<p>' + esc(n) + '</p>').join('')}
        ${scope() ? control('whole','Look across the repository','network') : ''}
        ${control('agent','Prepare agent request','bot')}
        <button type="button" class="button primary" data-plan="start">Start blank intended diagram</button></div>`;
      return;
    }
    const editing = editor.editing();
    if (!editing) s.diagramId = diagram.id;
    pages = diagramPages(diagram);
    if (!pages.length) pages = [diagram];
    if (locate && s.item) {
      const contains = page => page?.nodes.some(i => i.id === s.item) || page?.edges.some(i => i.id === s.item);
      if (!contains(active())) s.page = Math.max(0,pages.findIndex(contains));
    }
    s.page = Math.min(s.page || 0, pages.length - 1);
    const part = active();
    const badgeText = (diagram.agent ? 'Agent · ' : '') + words(diagram.basis || 'extracted');
    const options = diagrams.map(d => option(d.id, (d.agent ? 'Agent · ' : '') + d.title + (d.stale ? ' · Stale' : ''),diagram.id));
    const labels = diagramLabels(diagram.nodes);
    const label = item => item.source ? labels.get(item.source) + ' → ' + labels.get(item.target) + ' · ' + item.label : labels.get(item.id);
    const items = [...part.nodes,...part.edges];
    selectedItem = items.find(item => item.id === s.item);
    find('.dg-content').innerHTML = `<section class="dg-board panel">
      <header class="dg-heading">
        ${options.length > 1 ? '<select aria-label="Choose diagram" id="diagram-choice">' + options.join('') + '</select>' : '<h2>' + esc(diagram.title) + '</h2>'}
        ${badge(badgeText, diagram.agent ? 'violet' : 'blue')}
        ${diagram.stale ? badge('Stale · needs review','amber') : ''}
        ${!editing ? '<button type="button" class="button primary" data-plan="start">' + icon('pencil') + 'Edit intended diagram</button>' : ''}
        <span>${diagram.nodes.length} ${diagram.nodes.length === 1 ? 'shape' : 'shapes'} · ${diagram.edges.length} ${diagram.edges.length === 1 ? 'link' : 'links'}</span>
      </header>
      <div class="dg-grid">
        <div class="dg-body">
          <div class="dg-tools">
            ${control('minus','Zoom out','minus')}<output aria-label="Zoom"></output>${control('plus','Zoom in','plus')}
            ${control('fit','Fit','maximize-2')}
            ${control('download',pages.length > 1 ? 'Save page SVG' : 'Save SVG','download')}
          </div>
          ${editor.tools()}
          ${part.nodes.length ? '' : '<p class="dg-empty-hint">' + (diagram.basis === 'user intent' ?
            'Add your first shape to start drawing.' : 'This draft started without an existing diagram.') + '</p>'}
          ${renderDiagramCanvas(part, s.item)}
          ${pages.length > 1 ? `<div class="dg-pager">${control('prev','Previous','chevron-left',s.page===0)}
              <span>Page <input id="diagram-page" aria-label="Go to diagram page" type="number" min="1" max="${pages.length}" value="${s.page+1}"> of ${pages.length} · ${part.nodes.length} shapes, ${part.edges.length} links shown</span>
              ${control('next','Next','chevron-right',s.page===pages.length-1)}</div>` : ''}
        </div>
        <aside class="dg-inspector" aria-label="Diagram details">
          ${pages.length > 1 ? '<label>Find across pages<input type="search" id="diagram-find" placeholder="Shape, path or arrow"></label>' : ''}
          <label>Inspect<select id="diagram-item">${option('','Select a shape or arrow',s.item)}
            ${items.map(i => option(i.id,label(i),s.item)).join('')}</select></label>
          <div id="diagram-details"></div>
        </aside>
      </div>
      <div class="dg-notes">${[...notices,...diagram.notes ?? []].map(n => '<p>' + esc(n) + '</p>').join('')}</div>
    </section>`;
    resize('initial');
    const search = find('#diagram-find');
    if (search) search.oninput = () => {
      const term = search.value.trim().toLowerCase();
      const matches = term ? [...diagram.nodes,...diagram.edges].filter(i =>
        (label(i) + ' ' + (i.path || '')).toLowerCase().includes(term)) : items;
      const hint = matches.length > 60 ? 'First 60 of ' + matches.length + ' · refine search'
        : matches.length ? 'Select a shape or arrow' : 'No matches';
      find('#diagram-item').innerHTML = option('',hint,'') +
        matches.slice(0,60).map(i => option(i.id,label(i),'')).join('');
    };
    inspect(selectedItem?.id);
    if (locate && selectedItem) reveal();
  }
  function reveal() {
    const selected = find('[data-diagram-item].selected');
    (selected?.querySelector('.diagram-edge-label') || selected)?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function resize(action) {
    const svg = find('svg.diagram-svg');
    const box = svg.viewBox.baseVal;
    const frame = find('.diagram-scroll');
    const fit = Math.min(1,(frame.clientWidth - 4)/box.width,(frame.clientHeight - 4)/box.height);
    if (action !== 'initial') {
      manualZoom = true;
      zoom = action === 'fit' ? fit : Math.min(3,Math.max(Math.min(.12,fit),zoom * (action === 'plus' ? 1.25 : .8)));
    } else if (!manualZoom) zoom = Math.max(.9,fit);
    find('.dg-tools output').textContent = Math.round(zoom * 100) + '%';
    svg.style.width = Math.round(box.width * zoom) + 'px';
    svg.style.height = Math.round(box.height * zoom) + 'px';
  }

  function inspect(id) {
    selectedItem = [...active().nodes,...active().edges].find(item => item.id === id);
    const item = selectedItem ?? diagram;
    s.item = selectedItem?.id || '';
    find('#diagram-item').value = s.item;
    find('.dg-inspector').scrollTop = 0;
    for (const element of host.querySelectorAll('[data-diagram-item]')) {
      const chosen = element.dataset.diagramItem === s.item;
      element.classList.toggle('selected',chosen);
      element.setAttribute('aria-pressed',String(chosen));
    }
    citations = [];
    const role = item.role;
    const record = item.contract;
    const target = item.refId && (idx.getAny(item.refId) || item.refId.startsWith('symbol:')) ? item.refId : null;
    const subject = item.source ? active().nodes.find(node => node.id === item.source) : null;
    const destination = item.target ? active().nodes.find(node => node.id === item.target) : null;
    const mapButton = (id,title) => button(title,'locate','network','subtle-button',id,idx.getAny(id)?.kind || 'symbol');
    find('#diagram-details').innerHTML = `
      ${item.kind && selectedItem ? badge(words(item.kind),'slate') : ''}
      <h3>${esc(item.label || item.title || 'Connection')}</h3>
      ${subject ? '<p>' + esc(subject.label) + ' → ' + esc(destination.label) + '</p>' : ''}
      ${editor.inspector(selectedItem)}
      ${item.detail && item.detail !== item.label ? '<p class="dg-detail">' + esc(item.detail) + '</p>' : ''}
      ${!selectedItem ? '<p>' + (editor.editing() && diagram.basis === 'user intent'
        ? 'Select a shape or arrow to edit it. Switch to Existing to check the saved evidence.'
        : 'Choose a shape or arrow to inspect the source and its meaning.') + '</p>' : ''}
      ${item.basis && selectedItem ? badge(words(item.basis),'blue') : ''}
      ${diagram.stale ? '<p class="dg-stale">Earlier analysis. Source links show the current snapshot. Ask your agent to recheck these claims.</p>' : ''}
      ${role ? '<p><strong>' + esc(role.title) + '</strong> · ' + esc(role.stale ? 'Stale role' : words(role.basis)) + '</p><p>' + esc(role.responsibility) + '</p>' : ''}
      ${paragraph('Members',item.members)}
      ${paragraph('Inputs',record?.inputs)}${paragraph('Outputs',record?.outputs)}
      ${paragraph('Effects',record?.effects)}${paragraph('Errors',record?.errors)}
      ${target ? mapButton(target, 'Show on map') : ''}
      ${[...item.evidence ?? [], ...role?.evidence ?? []].map(ref => cite(ref)).join('')}
      ${item.refs ? '<div class="dg-refs"></div>' : ''}
    `;
    if (item.refs) referenceRows(0);
  }

  function cite(ref, label) {
    const file = ref.path ? view.snapshot.files.find(f => f.path === ref.path) : idx.files.get(ref.fileId);
    if (!file) return '<p>Source missing from this snapshot</p>';
    const index = citations.push({...ref,fileId:file.id}) - 1;
    return `<button type="button" class="dg-cite" data-cite="${index}">${icon('file-code-2')}
      <span>${esc(label || file.path)} · L${Number(ref.startLine)}${ref.endLine !== ref.startLine ? '–' + Number(ref.endLine) : ''}</span></button>`;
  }

  function referenceRows(offset) {
    citations = [];
    const refs = selectedItem.refs;
    const noun = isNodeEntry(selectedItem.kind) ? 'entry' : 'import';
    const html = refs.slice(offset,offset+10).map((r,i) => {
      const file = idx.files.get(r.sourceId);
      const label = [importLabel(r,''), file.path + ' → ' + r.specifier].filter(Boolean).join(' · ');
      return cite({fileId:r.sourceId,startLine:r.line,endLine:r.line},label) +
        button('Inspect ' + noun,'locate','arrow-up-right','subtle-button',r.id,'edge') +
        (refs.length > 1 ? `<button type="button" class="subtle-button" data-plan="reference" data-index="${offset+i}">Plan this ${noun}</button>` : '');
    }).join('');
    find('.dg-refs').innerHTML = (refs.length > 1 ? `<p>Use <strong>Plan this ${noun}</strong> to separate one statement for editing.</p>` : '') + html +
      (refs.length > 10 ? `<p>${offset+1}–${Math.min(offset+10,refs.length)} of ${refs.length}</p>
        <button type="button" class="button" data-refs="${offset-10}" ${offset ? '' : 'disabled'}>Previous</button>
        <button type="button" class="button" data-refs="${offset+10}" ${offset+10 >= refs.length ? 'disabled' : ''}>Next</button>` : '');
  }

  host.onchange = ({target}) => {
    if (target.id === 'diagram-item') {
      if (target.value && find('#diagram-find')?.value) { s.item = target.value; return show(true); }
      inspect(target.value);
      return reveal();
    }
    if (target.id === 'diagram-page') {
      if (!target.value || !target.validity.valid) { target.value = s.page+1; return; }
      s.page = Number(target.value)-1;
      s.item = '';
      return show();
    }
    if (target.id === 'diagram-search' || target.id === 'diagram-find') return;
    s.page = 0;
    s.item = '';
    if (target.id === 'diagram-choice') {
      diagram = diagrams.find(d => d.id === target.value);
      return show();
    }
    s.diagramId = '';
    if (target.id === 'diagram-scope') s.whole = target.value === 'repository';
    if (target.id === 'diagram-file') s.fileId = target.value;
    if (target.id === 'diagram-kind') s.kind = target.value;
    if (target.id === 'diagram-support') s.support = target.checked;
    load();
  };
  host.oninput = ({target}) => { if (target.id === 'diagram-search') fileOptions(); };
  host.onkeydown = event => {
    if (event.key === 'Enter' && event.target.id === 'diagram-page') return event.target.blur();
    if (event.key === 'Escape' && find('.dg-menu[open]')) {
      find('.dg-menu').open = false;
      return find('.dg-menu summary').focus();
    }
    if (['Enter',' '].includes(event.key) && event.target.hasAttribute('data-diagram-item')) {
      event.preventDefault();
      inspect(event.target.dataset.diagramItem);
    }
  };
  host.onclick = async event => {
    const target = event.target.closest('[data-diagram-item],[data-dg],[data-cite],[data-refs],[data-plan]');
    const menu = find('.dg-menu[open]');
    if (menu && (!menu.contains(event.target) || target)) menu.open = false;
    if (!target) return;
    const {diagramItem, dg, cite, refs, plan} = target.dataset;
    try {
      if (plan === 'reference') {
        const ref = selectedItem.refs[Number(target.dataset.index)];
        const separate = d => isolateImport(d,selectedItem,ref);
        return await editor.act('start', separate(diagram), ref, () => separate(active()));
      }
      if (plan) return await editor.act(plan, diagram, selectedItem, active);
      if (diagramItem) {
        inspect(diagramItem);
        if (matchMedia('(max-width: 1120px)').matches)
          find('.dg-inspector').scrollIntoView({block:'nearest'});
        return;
      }
      if (refs !== undefined) return referenceRows(Number(refs));
      if (cite !== undefined) {
        const {fileId,startLine,endLine} = citations[Number(cite)];
        return await options.onSource(fileId,startLine,endLine);
      }
      if (dg === 'agent') {
        const viewer = await options.currentAgentViewer();
        if (!viewer || !host.isConnected) return;
        const selection = selected.kind === 'connection' ? selected.record.members?.[0] : selected.id;
        const focus = scope() && selected.kind === 'symbol' ? selection : currentFile()?.id ?? (scope() ? selection : null);
        const prompt = diagramPrompt(s.kind, focus ?? 'repository', viewer, view.snapshot);
        options.showDialog('Prepare a diagram request',`<div class="dialog-pad"><p>Paste this into your coding-agent chat. After submission, choose Reload analysis.</p>
          <textarea readonly id="agent-request-text" class="agent-request-text">${esc(prompt)}</textarea>
          <div class="dialog-actions">${button('Copy request','copy-agent','copy','button primary')}</div></div>`);
      } else if (dg === 'whole') { s.whole = true; load(); }
      else if (dg === 'more-files') { fileLimit += 50; fileOptions(); }
      else if (dg === 'download') exportPage(active(),s.page,pages.length);
      else if (dg === 'prev' || dg === 'next') { s.page += dg === 'next' ? 1 : -1; s.item = ''; show(); }
      else resize(dg);
    } catch (error) { onNotice(error.message); }
  };
  if (editor.editing()) present(s.item);
  else load();
}
