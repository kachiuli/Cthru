import './diagram-editor.css';
import { badge, button, esc, icon, revision, words } from './items.js';
import { diagramTypes } from './diagram-model.js';
import { dependencyTypeLabel, isNodeEntry } from '../dependency-description.js';
import { createDiagramFiles } from './design-files.js';
import { diagramFits, newDiagramDesign, structuralPlan } from '../design/diagram-document.js';
import { diagramChanges, diagramFollowUp, diagramImplementationPrompt, diagramLabels } from '../design/diagram-prompt.js';
import { reviewDiagram } from './diagram-review.js';

// Keep each checkout's in-progress document across map navigation and rescans.
const sessions = new Map();
const control = (action, label, glyph, attrs = '') =>
  `<button type="button" data-plan="${action}" class="button" ${attrs}>${glyph ? icon(glyph) : ''}${esc(label)}</button>`;
const option = (id, label, selected) =>
  `<option value="${esc(id)}"${id === selected ? ' selected' : ''}>${esc(label)}</option>`;

const kinds = {
  system: ['system service database actor package component', 'uses api event data-access import type re-export'],
  component: ['component service module package file', 'import type re-export call api event data-access'],
  c4: ['component container system actor database', 'uses api event data-access import type re-export'],
  deployment: ['service deployment-node database', 'depends-on connects-to deployed-on'],
  'data-flow': ['process data-store actor', 'flow return input output'],
  entity: ['entity', 'relation one-to-one one-to-many many-to-many'],
  class: ['class interface', 'extends implements association composition'],
  activity: ['activity decision start end', 'flow'],
  state: ['state start end', 'transition'],
  sequence: ['participant', 'call api event return response'],
  'use-case': ['actor use-case', 'uses includes extends'],
};

function editForm(showDialog, title, fields, save) {
  showDialog(title, `<form class="dialog-pad dg-form">
    ${fields}
    <p class="form-error" role="alert"></p>
    <div class="dialog-actions">${button('Cancel','close')}
      <button type="submit" class="button primary">Apply</button></div>
  </form>`);
  const form = document.querySelector('dialog[open] .dg-form');
  form.oninput = form.onchange = () => { form.dataset.dirty = 'true'; };
  form.onsubmit = event => {
    event.preventDefault();
    try {
      save(Object.fromEntries(new FormData(form)));
      form.closest('dialog').close();
    } catch (error) { form.querySelector('[role=alert]').textContent = error.message; }
  };
  form.querySelector('input,select,textarea')?.focus();
}

function itemForm(showDialog, doc, edge, item, selectedId, apply) {
  const {nodes,edges} = doc.intended;
  const sequence = edge && doc.existing.kind === 'sequence';
  const structural = structuralPlan(doc.existing);
  const original = edge && doc.existing.edges.find(e => e.id === item?.id);
  const collection = edge ? edges : nodes;
  const type = edge ? sequence ? 'message' : 'arrow' : 'shape';
  const choices = new Set(kinds[doc.existing.kind][edge ? 1 : 0].split(' '));
  if (edge && structural) choices.add('process').add('worker').add('stylesheet');
  if (item) choices.add(item.kind);
  const labels = diagramLabels(nodes);
  const endpoints = id => nodes.map(n => option(n.id, labels.get(n.id), id)).join('');
  const from = item?.source ?? nodes.find(n => n.id === selectedId)?.id ?? nodes[0]?.id;
  const to = item?.target ?? nodes.find(n => n.id !== from)?.id;
  editForm(showDialog, (item ? 'Edit ' : 'Add ') + type, `
    <label class="field">Label<input name="label" value="${esc(item?.label)}" ${edge ? '' : 'required'}></label>
    <label class="field">Type<select name="kind">${[...choices].map(k => option(k,edge && isNodeEntry(k) ? dependencyTypeLabel({kind:k}) : words(k),item?.kind)).join('')}</select></label>
    ${edge ? `<div class="dg-endpoints"><label class="field">From<select name="source">${endpoints(from)}</select></label>
      <label class="field">To<select name="target">${endpoints(to)}</select></label></div>` :
      structural ? `<label class="field">Repository path (optional)<input name="path" placeholder="e.g. src/order-service" value="${esc(item?.path)}">
        <small>Give a file or folder relative to the repository so Cthru can check the proposed location.</small></label>` :
      '<label class="field">Members or fields · one per line<textarea rows="3" name="members">' + esc(item?.members.join('\n')) + '</textarea></label>'}
    ${sequence ? `<label class="field">Message number<input type="number" name="position" min="1" required
      max="${edges.length + (item ? 0 : 1)}" value="${item ? collection.indexOf(item) + 1 : edges.length + 1}"></label>` : ''}
    <label class="field">Intended ${edge ? 'behavior or contract' : 'responsibility'}<textarea name="detail" rows="4">${esc(item?.detail)}</textarea></label>
    ${original?.referenceCount > 1 ? '<p class="dg-stale">This edit covers all ' + original.referenceCount +
      ' references. To redirect only one, select its statement in Live diagrams first.</p>' : ''}`,
  data => {
    const next = {id:item?.id ?? crypto.randomUUID(),label:data.label.trim(),kind:data.kind,detail:data.detail};
    if (edge) Object.assign(next, {source:data.source,target:data.target});
    else {
      next.members = data.members === undefined ? item?.members ?? [] : data.members.split('\n').filter(Boolean);
      const path = (data.path ?? item?.path)?.trim();
      if (path) next.path = path;
    }
    apply(draft => {
      const items = edge ? draft.intended.edges : draft.intended.nodes;
      const at = item ? collection.indexOf(item) : items.length;
      if (item) items.splice(at, 1);
      items.splice(sequence ? Number(data.position) - 1 : at,0,next);
    }, next.id);
  });
}

export function diagramEditor(options, render, browse) {
  const {view, settings, showDialog, onNotice, request} = options;
  const key = view.repositoryId;
  for (const [id,entry] of sessions) {
    if (id === key) continue;
    entry.finish = null;
    entry.checked = null;
    if (entry.files.doc) continue;
    entry.files.dispose();
    sessions.delete(id);
  }
  if (!sessions.has(key)) {
    const entry = {side:null};
    entry.files = createDiagramFiles(key,{currentRepository:() => entry.repository});
    sessions.set(key,entry);
  }
  const session = sessions.get(key);
  const {files} = session;
  const intended = () => session.side === 'intended';
  const editing = () => Boolean(session.side && files.doc);
  const open = control('open','Open intended','folder-open');
  const apply = (mutator, id) => { files.edit(mutator); render(id); };
  const checked = () => session.checked?.doc === files.doc && session.checked?.snapshot === view.snapshot &&
    session.checked?.report.stateRevision === view.stateRevision ? session.checked.report : null;
  // Keep the current mount responsible for presenting results after a rescan.
  session.finish = (doc,report) => {
    if (!editing()) return;
    if (files.doc !== doc || report?.repositoryId !== key ||
        report.snapshotRevision !== view.snapshot.revision || report.stateRevision !== view.stateRevision)
      return render(settings.item);
    session.checked = {doc,report,snapshot:view.snapshot};
    render(settings.item);
    if (options.visible() && !document.querySelector('dialog[open]')) results(report);
  };

  function launch() {
    if (files.doc) return control('resume','Resume intended','pencil') + open;
    return (files.recoveryCopies.length ? control('recover','Recover diagram','history') : '') + open;
  }

  function projection() {
    const {existing,intended:target,name,repository} = files.doc;
    if (intended()) return {...target, id:files.doc.id, kind:existing.kind, title:name, basis:'user intent'};
    return {...existing, agent:existing.origin === 'agent', basis:'saved baseline · ' + existing.basis,
      stale:existing.stale || repository.snapshotRevision !== view.snapshot.revision};
  }

  function header() {
    const doc = files.doc;
    const saved = doc.repository;
    const warning = doc.existing.stale ? 'The original diagram already had stale evidence. Recheck it before implementation.'
      : view.snapshot.revision !== saved.snapshotRevision ? 'Source changed since the baseline. Verify against code to compare the intended diagram with this checkout.'
      : view.stateRevision !== saved.stateRevision ? 'The source snapshot matches. Check for updated agent analysis or rules in the live workspace.' : '';
    const changes = diagramChanges(doc);
    const report = checked();
    const scope = doc.existing.notes.find(note => note.startsWith('Partial baseline with only '));
    const tab = (side,label) => control(side,label,null,'aria-pressed="' + (session.side === side) + '"');
    return `<div class="dg-plan">
      <div class="dg-line">
        ${control('browse','Live diagrams','arrow-left')}
        <strong>${esc(diagramTypes[doc.existing.kind][0])}</strong>
        <span class="dg-status" role="status">${esc(files.saveLabel)}</span>
        ${control('save','Save intended','save')}
        <details class="dg-menu"><summary>File ${icon('chevron-down')}</summary><div>
          ${open}${control('as','Save as…','copy')}${control('export','Download JSON','download')}
          ${control('close','Close diagram','x')}
        </div></details>
      </div>
      <div class="dg-line">
        <div role="group" aria-label="Compare diagram">${tab('existing','Existing')}${tab('intended','Intended')}</div>
        ${control('changes','Changes (' + changes.length + ')','list')}
        ${control('intent','Goal and constraints','target')}
        ${control('verify',session.checking ? 'Checking…' : 'Verify against code','list-checks',session.checking ? 'disabled' : '')}
        ${report ? control('results',report.summary.total ? 'Results · ' + report.summary.remaining + ' to review' : 'Results · No checks','list') : ''}
        ${control('prompt','Implementation prompt','bot')}
      </div>
      <p>${intended() ? 'Edit this proposal without changing the repository.' :
        'Read-only baseline captured at ' + esc(revision(saved.snapshotRevision)) + '. Switch to Intended to edit.'}
        ${doc.objective ? '<strong>' + esc(doc.objective.slice(0,150)) + (doc.objective.length > 150 ? '…' : '') + '</strong>' : ''}</p>
      ${scope ? '<p class="dg-stale">' + esc(scope) + '</p>' : ''}
      ${warning ? '<p class="dg-stale">' + warning + '</p>' : ''}
      ${files.recoveryWarning ? '<p role="alert">' + esc(files.recoveryWarning) + '</p>' : ''}
    </div>`;
  }

  function tools() {
    if (!editing() || !intended()) return '';
    return `<div class="dg-line dg-edit-tools">
      ${control('node','Add shape','plus')}${control('edge',files.doc.existing.kind === 'sequence' ? 'Add message' : 'Add arrow',
        'move-right',files.doc.intended.nodes.length ? '' : 'disabled')}
      ${control('undo','Undo','undo-2',files.canUndo ? '' : 'disabled')}${control('redo','Redo','redo-2',files.canRedo ? '' : 'disabled')}
    </div>`;
  }

  function inspector(item) {
    if (!editing()) return '';
    const {objective,preserve} = files.doc;
    if (!item) return (objective ? '<h4>Goal</h4><p>' + esc(objective) + '</p>' : '') +
      (preserve ? '<h4>Keep unchanged</h4><p>' + esc(preserve) + '</p>' : '');
    const change = diagramChanges(files.doc).find(c => c.id === item.id);
    const original = item.source && files.doc.existing.edges.find(edge => edge.id === item.id);
    return (item.path && item.path !== item.detail ? '<p>' + esc(item.path) + '</p>' : '') +
      (change ? badge(words(change.action),'violet') : '') +
      (original?.references?.length ? '<p>Saved baseline · ' + original.referenceCount + (original.referenceCount === 1 ? ' reference' : ' references') +
        '</p>' + original.references.slice(0,3).map(ref => '<p>' + esc(ref.bindings.join(', ') || dependencyTypeLabel(original)) + ' · ' + esc(ref.specifier) + '</p>').join('') +
        (original.referenceCount > 3 ? '<p>Showing 3 examples.</p>' : '') : '') + (intended()
      ? '<div class="dg-line dg-item-tools">' + control('edit',item.source ? 'Edit arrow' : 'Edit shape','pencil') +
        control('remove','Remove','trash-2') + '</div>' : '');
  }

  function review() {
    const changes = diagramChanges(files.doc);
    showDialog('Review diagram changes', `<div class="dialog-pad dg-review">
      ${changes.map((c,i) => `<button type="button" data-show-change="${i}">${badge(words(c.action),'violet')}${esc(c.summary)}</button>`).join('')
        || '<p>No shapes or arrows have changed. Edit the intended diagram to see the differences here.</p>'}
      <p>Removed items open in Existing. Other changes open in Intended.</p></div>`);
    document.querySelector('.dg-review').onclick = event => {
      const button = event.target.closest('[data-show-change]');
      if (!button) return;
      const change = changes[Number(button.dataset.showChange)];
      button.closest('dialog').close();
      session.side = change.action === 'removed' ? 'existing' : 'intended';
      render(change.id);
    };
  }

  function prompt(title, text) {
    showDialog(title,`<div class="dialog-pad">
      <p>Review the request and attach your saved diagram to the agent chat. Generating this prompt runs nothing.</p>
      ${files.dirty ? '<p class="dg-stale">This includes unsaved changes. Save intended before sharing the file.</p>' : ''}
      <textarea readonly aria-label="${esc(title)}" id="agent-request-text" class="agent-request-text">${esc(text)}</textarea>
      <div class="dialog-actions">${button('Copy prompt','copy-agent','copy','button primary')}</div></div>`,true);
  }

  function results(report) {
    reviewDiagram(report,{...options,preserve:files.doc.preserve},row => {
      session.side = row.action === 'removed' ? 'existing' : 'intended';
      render(row.id);
    }, () => prompt('Follow-up prompt',diagramFollowUp(files.doc,report)));
  }

  async function verify(doc) {
    if (session.checking) return;
    session.checking = true;
    session.checked = null;
    render(settings.item);
    const check = () => request('diagram-verify',{design:doc,confirmRepository:files.repoConfirmed});
    let report;
    try {
      try { report = await check(); }
      catch (error) {
        if (!['WORKTREE_STALE','RULES_STALE'].includes(error.code) || !options.visible()) throw error;
        await options.rescan();
        if (files.doc === doc && editing()) report = await check();
      }
    } finally {
      session.checking = false;
      session.finish?.(doc,report);
    }
  }

  async function act(action, diagram, item, active) {
    const doc = files.doc;
    if (session.loading) return;
    if (['open','recover','start'].includes(action)) {
      session.loading = true;
      try { session.repository = await request('diagram-repository',{}); }
      finally { session.loading = false; }
      if (!options.visible() || files.doc !== doc) return;
    }
    switch (action) {
      case 'browse': session.side = null; return browse();
      case 'close': if (files.close()) { session.side = null; browse(); } return;
      case 'open': if (!await files.open()) return; break;
      case 'recover': if (!files.recover()) { if (files.recoveryError) onNotice(files.recoveryError); return; } break;
      case 'start': {
        const blank = {id:'blank',title:diagramTypes[settings.kind][0],kind:settings.kind,nodes:[],edges:[],basis:'blank'};
        if (!diagram && ['class','entity','deployment'].includes(settings.kind))
          blank.sourcePath = view.snapshot.files.find(file => file.id === settings.fileId)?.path;
        if (diagram && !diagramFits(diagram)) {
          const page = 'page ' + (settings.page + 1);
          if (!confirm('This diagram exceeds the editor limit. Start a proposal for ' + page + ' only? Cancel to narrow the scope on the map.')) return;
          diagram = {...active(), title:diagram.title + ' · ' + page,
            notes:['Partial baseline with only ' + page + '. Preserve everything outside this scope.', ...diagram.notes ?? []]};
        }
        if (!files.replace(newDiagramDesign(diagram ?? blank,view,session.repository),'')) return;
        break;
      }
      case 'resume': break;
      case 'existing': case 'intended': session.side = action; return render(item?.id);
      case 'save': case 'as': if (await files.save(action === 'as')) render(item?.id); return;
      case 'export': files.exportFile(); return;
      case 'undo': case 'redo': if (files[action]()) render(item?.id); return;
      case 'intent':
        return editForm(showDialog,'Goal and constraints',`
          <label class="field">Diagram name<input name="name" required value="${esc(doc.name)}"></label>
          <label class="field">What should change?<textarea name="objective" rows="4">${esc(doc.objective)}</textarea></label>
          <label class="field">Keep unchanged<textarea name="preserve" rows="3">${esc(doc.preserve)}</textarea></label>`,
        data => apply(draft => Object.assign(draft, data),item?.id));
      case 'node': case 'edge': case 'edit':
        return itemForm(showDialog, doc, action === 'edge' || (action === 'edit' && !!item.source),
          action === 'edit' ? item : null, item?.id, apply);
      case 'remove': {
        const links = doc.intended.edges.filter(e => e.source === item.id || e.target === item.id).length;
        const related = links ? ' and ' + links + ' connected ' + (links === 1 ? 'arrow' : 'arrows') : '';
        const name = diagramLabels(doc.intended.nodes).get(item.id) ?? (item.label || item.kind);
        if (!confirm('Remove “' + name + '”' + related + ' from the intended diagram?')) return;
        return apply(({intended}) => {
          intended.nodes = intended.nodes.filter(n => n.id !== item.id);
          intended.edges = intended.edges.filter(e => ![e.id,e.source,e.target].includes(item.id));
        });
      }
      case 'changes': return review();
      case 'results': return checked() ? results(checked()) : verify(doc);
      case 'verify': return verify(doc);
      case 'prompt': return prompt('Implementation prompt',diagramImplementationPrompt(doc,
        {snapshotRevision:view.snapshot.revision,stateRevision:view.stateRevision}));
    }
    session.side = 'intended';
    render(action === 'start' ? item?.id : undefined);
  }
  return {editing, launch, header, projection, tools, inspector, act};
}
