import { communicationTypes, contractEvidenceLabel, operationsOnImportRoute } from '../contract.js';
import { dependencyTypeLabel } from '../dependency-description.js';
import { badge, button, esc, words } from './items.js';

const pageSize = 8;

export function workflowStarts(records, selection, idx) {
  const steps = records.filter(record => communicationTypes.has(record.type));
  if (!selection || selection.kind === 'repository') return steps;
  if (selection.kind === 'relationship') return steps.filter(step => step.id === selection.id);
  if (selection.kind === 'edge' || selection.kind === 'connection' && selection.record.origin === 'extracted')
    return operationsOnImportRoute(selection, steps, idx);
  if (selection.kind === 'connection') {
    const members = new Set(selection.record.members);
    return steps.filter(step => members.has(step.id));
  }
  if (selection.kind === 'symbol') return steps.filter(step => step.sourceId === selection.id);
  const files = new Set(idx.filesForNode(selection.id));
  return steps.filter(step => {
    if (step.sourceId === selection.id) return true;
    const sourceFiles = idx.filesForNode(step.sourceId);
    return sourceFiles.length > 0 && sourceFiles.every(id => files.has(id));
  });
}

// The reader chooses each step. Sharing an endpoint is a way to find related
// evidence, not proof that the two operations run in sequence.
export function workflowChoices(records, path) {
  const steps = records.filter(record => communicationTypes.has(record.type));
  const last = path.at(-1);
  if (!last) return { choices: steps, reason: steps.length ? '' : 'No communication steps have been investigated.' };
  if (last.stale) return { choices: [], reason: 'The evidence for this step needs a refresh.' };
  if (!last.evidence?.length || last.basis === 'unresolved')
    return { choices: [], reason: 'The evidence leaves this step unresolved.' };
  if (!last.targetId || (last.contractSides?.source && !last.contractSides?.target))
    return { choices: [], reason: 'The receiving side has not been established.' };
  const seen = new Set(path.map(step => step.id));
  const choices = steps.filter(record => record.sourceId === last.targetId && !seen.has(record.id));
  return { choices, reason: choices.length ? '' : 'No further investigated step starts at this endpoint.' };
}

export function openWorkflowTrace({ records, idx, selection, showDialog, readSource, saveWorkflow }) {
  const byId = new Map(records.filter(record => communicationTypes.has(record.type)).map(record => [record.id, record]));
  const path = byId.has(selection?.id) ? [byId.get(selection.id)] : [];
  const starts = workflowStarts(records, selection, idx);
  const incoming = [...byId.values()].filter(step => step.targetId && step.targetId === selection?.id);
  let exploreIncoming = !starts.length && incoming.length > 0;
  const draft = { title:'', gap:'', open:false };
  const expanded = new Set();
  let scoped = Boolean(selection && selection.kind !== 'repository');
  const name = id => idx.getAny(id)?.title || id || 'Unknown endpoint';
  const sourcePath = id => idx.files.get(id)?.path || id;
  let offset = 0, query = '';

  showDialog('Follow a workflow', '<div class="dialog-pad workflow-trace"></div>', true);
  const host = document.querySelector('.workflow-trace');
  function render() {
    const last = path.at(-1);
    const previous = host.querySelector('[data-save-trace]');
    if (previous) {
      draft.title = previous.elements.title.value;
      draft.gap = previous.elements.gap.value;
      draft.open = previous.closest('details').open;
    }
    for (const detail of host.querySelectorAll('.trace-source[open]')) expanded.add(detail.dataset.key);
    const source = scoped && !path.length ? (exploreIncoming ? incoming : starts) : records;
    const { choices, reason } = workflowChoices(source, path);
    const matches = choices.filter(record =>
      [record.operation, record.description, name(record.sourceId), name(record.targetId)].join(' ').toLowerCase().includes(query.toLowerCase()));
    const page = matches.slice(offset, offset + pageSize);
    const next = page.map(record => '<button type="button" class="trace-choice" data-step="' + esc(record.id) + '"><strong>' +
      esc(record.operation || record.description) + '</strong><span>' + esc(name(record.sourceId)) + ' → ' + esc(name(record.targetId)) +
      ' · ' + esc(dependencyTypeLabel(record)) + (record.stale ? ' · Needs refresh' : '') + '</span></button>').join('');
    const timeline = path.map((record, i) => '<li><strong>' + esc(record.operation || record.description) + '</strong>' +
      '<div>' + esc(name(record.sourceId)) + ' → ' + esc(name(record.targetId)) + ' · ' + esc(dependencyTypeLabel(record)) + '</div>' +
      '<p>' + esc(record.description) + '</p>' + badge(record.stale ? 'Needs refresh' : words(record.basis), record.stale ? 'amber' : 'blue') +
      (contractEvidenceLabel(record) ? ' ' + badge(contractEvidenceLabel(record), 'slate') : '') +
      (record.evidence ?? []).map((ref, j) => '<details class="trace-source" data-key="' + esc(record.id + '/' + j) + '"><summary data-source-step="' + i + '" data-citation="' + j +
        '">Source · ' + esc(sourcePath(ref.fileId)) + ' · lines ' + Number(ref.startLine) + '–' + Number(ref.endLine ?? ref.startLine) +
        '</summary><pre></pre></details>').join('') + '</li>').join('');
    host.innerHTML = (timeline ? '<ol class="trace-path">' + timeline + '</ol>' : '') +
      (last ? '<button type="button" class="subtle-button" data-trace-back>Back one step</button>' : '') +
      '<h3>' + (last && choices.length ? 'Continue from ' + esc(name(last.targetId)) : last ? 'Evidence ends here' :
        scoped ? (exploreIncoming ? 'How do we get to ' : 'Investigated steps for ') + esc(selection.title) : 'Choose a starting operation') + '</h3>' +
      (scoped && !last && incoming.length && starts.length
        ? '<button type="button" class="button" data-trace-direction>' + (exploreIncoming ? 'What happens next?' : 'How do we get here?') + '</button>' : '') +
      (reason ? '<p>' + esc(scoped && !last ? 'No investigated starting step for this selection.' : reason) + '</p>' +
        button('Prepare investigation request', 'contract-request', 'copy', 'button',
          last?.id || (scoped ? selection.id : 'repository'), last ? 'relationship' : scoped ? selection.kind : 'repository') :
        '<p>' + (last ? 'Choose a related operation to inspect. A shared endpoint alone does not establish execution order.' :
          'Follow the calls, requests, events and data access investigated by your coding agent.') + '</p>' +
        (choices.length > pageSize || query ? '<label>Find an operation<input type="search" data-trace-search value="' + esc(query) + '"></label>' : '') +
        '<div class="trace-choices">' + (next || '<p>No matching operation.</p>') + '</div>' +
        (matches.length > pageSize ? '<div class="dialog-actions"><button type="button" data-prev ' + (offset ? '' : 'disabled') +
          '>Previous</button><span>' + (offset + 1) + '–' + (offset + page.length) + ' of ' + matches.length +
          '</span><button type="button" data-next ' + (offset + page.length < matches.length ? '' : 'disabled') + '>Next</button></div>' : '')) +
      (scoped ? '<button type="button" class="subtle-button" data-trace-all>Browse all workflows</button>' : '') +
      (timeline && saveWorkflow ? '<details><summary>Save this workflow</summary><form data-save-trace><label>Workflow name<input name="title" maxlength="300" required></label>'+
        '<label>Gap or open question (optional)<textarea name="gap" maxlength="1000"></textarea></label>'+
        '<p>This saves the steps you selected. Each step keeps its evidence and freshness.</p><button class="button">Save workflow</button></form><p role="status" data-save-status></p></details>' : '');
    const form = host.querySelector('[data-save-trace]');
    if (form) {
      form.elements.title.value = draft.title;
      form.elements.gap.value = draft.gap;
      form.closest('details').open = draft.open;
    }
    for (const detail of host.querySelectorAll('.trace-source')) {
      if (expanded.delete(detail.dataset.key)) detail.querySelector('summary').click();
    }
  }
  host.addEventListener('submit', async event => {
    if (!event.target.hasAttribute('data-save-trace')) return;
    event.preventDefault();
    const fields = new FormData(event.target);
    const status = host.querySelector('[data-save-status]'), submit = event.target.querySelector('button');
    submit.disabled=true;
    try {
      const gap=String(fields.get('gap')).trim();
      await saveWorkflow({title:fields.get('title'),steps:path.map(step=>step.id),gaps:gap?[gap]:[]});
      host.dataset.dirty = 'false';
      status.textContent='Workflow saved. Open Review change to see it after reopening.';
    } catch(error) {status.textContent=error.message;submit.disabled=false;}
  });
  host.addEventListener('input', event => {
    if (event.target.closest('[data-save-trace]')) host.dataset.dirty = 'true';
    if (!event.target.matches('[data-trace-search]')) return;
    query = event.target.value; offset = 0;
    render();
    host.querySelector('[data-trace-search]')?.focus();
  });
  host.addEventListener('click', async event => {
    const control = event.target.closest('button,summary');
    if (!control) return;
    if (control.hasAttribute('data-source-step')) {
      const output = control.nextElementSibling;
      if (output.textContent) return;
      output.textContent = 'Loading source…';
      const ref = path[Number(control.dataset.sourceStep)].evidence[Number(control.dataset.citation)];
      try {
        const end = Math.min(ref.endLine || ref.startLine, ref.startLine + 39);
        const result = await readSource(ref.fileId, ref.startLine, end);
        output.textContent = result.text + (end < ref.endLine || result.byteTruncated ? '\n… Excerpt limited to the first part of this citation.' : '');
      } catch (error) { output.textContent = error.message; }
      return;
    }
    if (control.dataset.step && byId.has(control.dataset.step)) path.push(byId.get(control.dataset.step));
    else if (control.hasAttribute('data-trace-back')) path.pop();
    else if (control.hasAttribute('data-trace-direction')) exploreIncoming = !exploreIncoming;
    else if (control.hasAttribute('data-trace-all')) { scoped = false; path.length = 0; }
    else if (control.hasAttribute('data-prev')) { offset -= pageSize; render(); return; }
    else if (control.hasAttribute('data-next')) { offset += pageSize; render(); return; }
    else return;
    offset = 0; query = '';
    render();
    host.querySelector('h3')?.scrollIntoView({ block: 'nearest' });
  });
  render();
}
