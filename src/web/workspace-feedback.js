import { selectionFiles } from '../selection.js';
import { action, button, esc, selectionTitle } from './items.js';

export function browseWarnings(query, request, showDialog) {
  showDialog('Scanner notices', `<div class="dialog-pad"><label class="field">Filter by project, path or message<input type="search" autofocus></label>
    <div role="status"></div><div data-notices></div></div>`);
  const host = document.querySelector('[data-notices]');
  const filter = host.parentElement.querySelector('input');
  const count = host.previousElementSibling;
  filter.value = query;
  let generation = 0;
  async function show(offset = 0) {
    const current = ++generation;
    count.textContent = 'Loading notices…';
    host.replaceChildren();
    try {
      const result = await request('query', { collection: 'warnings', query: filter.value, offset, limit: 20 });
      if (current !== generation || !host.isConnected) return;
      count.textContent = result.total ? `${offset + 1}–${offset + result.items.length} of ${result.total} notices` : 'No matching notices';
      host.innerHTML = result.items.map(item => {
        const name = esc(item.path || item.code);
        const link = item.fileId ? `<button class="text-link" ${action('source', item.fileId)} data-line="${Number(item.line) || 1}">${name}</button>` : name;
        return `<p><strong>${link}</strong><br>${esc(item.message)}</p>`;
      }).join('') + (offset ? '<button class="button" data-page="' + Math.max(0, offset - 20) + '">Previous</button>' : '') +
        (result.nextOffset != null ? '<button class="button" data-page="' + result.nextOffset + '">Next</button>' : '');
    } catch (error) { if (current === generation) count.textContent = error.message; }
  }
  host.onclick = event => {
    if (event.target.dataset.page != null) show(Number(event.target.dataset.page));
  };
  let timer;
  filter.oninput = () => { ++generation; host.replaceChildren(); clearTimeout(timer); timer = setTimeout(show, 160); };
  show();
}

// Match answers by operation or endpoint, never by an unrelated state revision.
function answers(view, question) {
  if (question.goal === 'verification') {
    return (view.verificationRuns ?? []).filter(run => {
      if (run.snapshotRevision !== question.snapshot || run.stale || !run.scope) return false;
      if (run.scope.nodeId === question.id) return true;
      if (question.kind === 'repository') return run.scope.kind === 'repository';
      return run.scope.fileIds?.some(id => question.files.has(id)) ||
        run.caseFileIds?.some(id => question.files.has(id)) ||
        run.testCases?.some(item => question.files.has(item.fileId));
    }).map(run => ({ id: run.id }));
  }
  const analysis = view.agentAnalysis;
  const roles = (analysis?.roles ?? []).filter(role => !role.stale && role.nodeId === question.id);
  const relationships = (analysis?.relationships ?? []).filter(rel => !rel.stale &&
    (rel.id === question.id || question.routes.some(([from, to]) => from && to && from === rel.sourceId && to === rel.targetId)));
  return [...roles, ...relationships];
}

export function copiedRequest(view, item, idx, goal) {
  const records = item.record?.members?.map(id => idx.getAny(id)?.record) ?? [item.record];
  const question = {
    id: item.id, kind: item.kind, name: selectionTitle(item, idx), goal,
    routes: records.filter(Boolean).map(record => [record.sourceId, record.targetId]),
    files: goal === 'verification' && item.kind !== 'repository'
      ? new Set(selectionFiles(item, idx.filesForNode, view.snapshot, view.agentAnalysis).subjectFileIds)
      : new Set(),
    repository: view.repositoryId, snapshot: view.snapshot.revision,
  };
  const previous = new Set(answers(view, question).map(value => JSON.stringify(value)));
  return { ...question, previous, stateRevision: view.stateRevision };
}

export function requestProgress(view, question) {
  if (!question || question.repository !== view.repositoryId) return '';
  const changed = question.snapshot !== view.snapshot.revision;
  const updated = view.stateRevision !== question.stateRevision &&
    answers(view, question).find(value => !question.previous.has(JSON.stringify(value)));
  const verification = question.goal === 'verification';
  const status = changed ? 'Source changed · request fresh evidence' : updated
    ? verification ? 'New execution recorded · check its scope' : 'Answer saved'
    : 'Request copied · reload after your agent replies';
  const jump = updated && !changed ? verification
    ? button('Review results', 'page', '', 'subtle-button', 'Verification')
    : button('Review answer', 'locate', '', 'subtle-button', updated.nodeId ?? updated.id,
      updated.nodeId ? question.kind : 'relationship')
    : changed ? '' : button('Reload analysis', 'refresh', '', 'subtle-button');
  return `<div class="notice" role="status"><strong>${esc(question.name)}</strong> · ${status} ${jump}
    ${button('Dismiss', 'dismiss-request', '', 'subtle-button')}</div>`;
}
