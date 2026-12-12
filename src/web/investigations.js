import { action, badge, button, esc, icon, words } from './items.js';
import { agentWorkspaceInstructions, cliCommand, isWindowsRepository, shellLiteral } from './agent-request.js';

const categoryTone = {
  dependency: ['git-pull-request', 'amber'],
  contract: ['arrow-right-left', 'violet'],
  explanation: ['message-square-text', 'blue'],
  refresh: ['refresh-cw', 'amber'],
  coverage: ['scan-search', 'slate'],
  'rule-assessment': ['notebook-tabs', 'teal'],
  verification: ['list-checks', 'teal'],
};
const categories = [
  ['', 'All'],
  ['dependency', 'Dependencies'],
  ['contract', 'Contracts'],
  ['explanation', 'Explanations'],
  ['refresh', 'Refresh'],
  ['coverage', 'Coverage'],
  ['rule-assessment', 'Rule assessments'],
  ['verification', 'Verification'],
];

export function investigationChoices(item, idx, currentGraph) {
  if (item?.kind !== 'connection') return [];
  const choices = [];
  const seen = new Set();
  for (const memberId of item.record?.members ?? []) {
    const member = idx.getAny(memberId) ?? currentGraph?.items?.get(memberId);
    if (member && !seen.has(member.id)) {
      seen.add(member.id);
      choices.push(member);
    }
  }
  return choices;
}

export function investigationQuerySelection(item, idx, currentGraph) {
  if (!item) return { kind: 'repository', id: 'repository' };
  if (item.kind === 'connection') {
    const choices = investigationChoices(item, idx, currentGraph);
    if (choices.length > 1) return null;
    if (choices.length === 1) return { kind: choices[0].kind, id: choices[0].id };
    const endpoint = idx.getAny(item.record?.source) ?? idx.getAny(item.record?.target);
    return endpoint ? { kind: endpoint.kind, id: endpoint.id } : { kind: 'repository', id: 'repository' };
  }
  if (['external', 'unresolved'].includes(item.kind)) {
    const edge = idx.get('edge', item.record?.id);
    if (edge) return { kind: 'edge', id: edge.id };
    const source = idx.getAny(item.record?.sourceId);
    return source ? { kind: source.kind, id: source.id } : { kind: 'repository', id: 'repository' };
  }
  return { kind: item.kind, id: item.id };
}

export function investigationNeedsWorkspaceRefresh(error) {
  if (['STATE_STALE', 'SNAPSHOT_STALE', 'WORKTREE_STALE'].includes(error?.code)) return true;
  return /active snapshot changed|workspace state changed/i.test(error?.message ?? '');
}

export function prepareInvestigationRequest(record, scope, snapshot, viewer = {}) {
  const windows = isWindowsRepository(snapshot.root);
  const quote = (value) => shellLiteral(value, windows);
  const cli = cliCommand(viewer, windows);
  const evidence = (record.evidence ?? []).slice(0, 5);
  const pins = scope.snapshotRevision && scope.stateRevision
    ? ` --snapshot ${quote(scope.snapshotRevision)} --state ${quote(scope.stateRevision)}`
    : '';
  const commands = [
    `${cli} query investigations --selection ${quote(scope.id)} --limit 20${pins} --category ${quote(record.category)}`,
    `${cli} context ${quote(record.selectionId || scope.id)}`,
    ...evidence.map((reference) => {
      const endLine = Math.min(reference.endLine, reference.startLine + 39);
      const snapshotPin = scope.snapshotRevision ? ` --snapshot ${quote(scope.snapshotRevision)}` : '';
      return `${cli} source ${quote(reference.fileId)} --start ${reference.startLine} --end ${endLine}${snapshotPin}`;
    }),
  ];
  return `Use Cthru to investigate one bounded queue item in ${snapshot.root}.

Queue item: ${record.title}
Queue item ID: ${record.id}
Category: ${words(record.category)}
Reason: ${record.reason}
Scope: ${scope.id}
${record.guidance ? `Guidance: ${record.guidance}\n` : ''}
Run these supported Cthru commands:
${agentWorkspaceInstructions(snapshot.root, viewer)}${commands.join('\n')}

Read only the source needed to establish the answer. Submit source-backed roles, groups, relationships, contracts, or rule assessments with ${cli} submit. If no supported relationship exists, record that conclusion in the selected role with the evidence inspected. Refresh the structure first if the repository changed.`;
}

function evidenceButtons(record, idx) {
  return (record.evidence ?? []).slice(0, 4).map((reference) => {
    const file = idx.get('file', reference.fileId);
    const label = `${file?.record?.path ?? reference.fileId}:${reference.startLine}`;
    return `<button type="button" class="text-link" ${action('source', reference.fileId)} data-line="${reference.startLine}" data-end="${reference.endLine}">${icon('file-search', 13)}${esc(label)}</button>`;
  }).join('');
}

function investigationCard(record, idx) {
  const [glyph, tone] = categoryTone[record.category] ?? ['circle-help', 'slate'];
  const target = idx.get(record.selectionKind, record.selectionId) ?? idx.getAny(record.selectionId);
  return `<article class="investigation-card" data-investigation-id="${esc(record.id)}">
    <div class="investigation-icon ${tone}">${icon(glyph, 18)}</div>
    <div class="investigation-copy">
      <div class="investigation-meta">${badge(words(record.category), tone)}${record.priority ? `<span class="investigation-priority">${icon('flag', 12)}${esc(words(record.priority))} priority</span>` : ''}</div>
      <h3>${esc(record.title)}</h3>
      <p class="investigation-reason">${esc(record.reason)}</p>
      ${record.guidance ? `<div class="investigation-guidance"><span>Next step</span><p>${esc(record.guidance)}</p></div>` : ''}
      ${record.evidence?.length ? `<div class="investigation-evidence"><span class="investigation-evidence-label">Starting evidence${record.evidence.length > 4 ? ` <small>4 of ${record.evidence.length}</small>` : ''}</span><div>${evidenceButtons(record, idx)}</div></div>` : ''}
      <div class="investigation-actions">${target ? button('Open in map', 'investigation-locate', 'map-pin', 'button', target.id, target.kind) : ''}${button('Prepare agent request', 'investigation-agent', 'bot', 'button primary', record.id)}</div>
    </div>
  </article>`;
}

export function renderInvestigations(state, idx) {
  const title = state.scopeTitle || 'Current selection';
  const top = `<section class="panel investigation-context"><div class="investigation-context-copy"><span class="eyebrow">Current scope</span><h2>${esc(title)}</h2></div><div>${button('Return to map', 'return-map', 'network')}</div></section>`;
  if (state.status === 'loading')
    return `${top}<section class="panel investigation-empty investigation-loading" aria-live="polite">${icon('loader-circle', 20)}<h3>Checking this scope</h3><p>Looking for unresolved evidence and missing explanations…</p></section>`;
  if (state.status === 'error')
    return `${top}<section class="panel investigation-empty"><h3>Queue unavailable</h3><p>${esc(state.error)}</p>${button('Retry', 'investigation-retry', 'refresh-cw')}</section>`;
  const result = state.response;
  if (!result)
    return `${top}<section class="panel investigation-empty"><p>Open the queue to inspect this selection.</p></section>`;
  const from = result.returned ? result.offset + 1 : 0;
  const to = result.offset + result.returned;
  const remaining = Math.max(0, result.total - to);
  const status = result.total
    ? `${from}–${to} of ${result.total} shown · ${remaining} remaining`
    : 'No open items';
  const activeCategory = categories.find(([id]) => id === (state.category ?? ''))?.[1] ?? 'All';
  const list = result.items.map((record) => investigationCard(record, idx)).join('');
  return `${top}<section class="panel investigation-queue" aria-labelledby="investigation-queue-title"><div class="panel-head"><div><h2 id="investigation-queue-title">${result.total} open ${result.total === 1 ? 'item' : 'items'}</h2></div><span class="quiet" role="status">${esc(status)}</span></div>
    <div class="investigation-filter-bar"><span class="investigation-filter-label">Filter by category</span><div class="investigation-filters" role="group" aria-label="Investigation categories">${categories.map(([id, label]) => `<button type="button" class="${(state.category ?? '') === id ? 'chosen' : ''}" aria-pressed="${(state.category ?? '') === id}" ${action('investigation-category', id)}>${esc(label)}</button>`).join('')}</div></div>
    ${list || `<div class="investigation-empty"><div class="investigation-empty-icon">${icon('list-checks', 20)}</div><h3>No matching items in this scope</h3><p>${state.category ? `The ${esc(activeCategory)} filter has no open items here. Choose another category or return to the complete queue.` : 'This scope has no queued gaps in the current workspace state.'}</p>${state.category ? button('Show all items', 'investigation-category', 'list-filter', 'button', '') : ''}</div>`}
    ${result.total ? `<div class="investigation-pagination"><span class="quiet">${esc(status)}</span><div><button type="button" class="button" ${action('investigation-page', String(Math.max(0, result.offset - result.limit)), 'previous')}${result.offset === 0 ? ' disabled' : ''}>${icon('chevron-left')}Previous</button><button type="button" class="button" ${action('investigation-page', String(result.nextOffset ?? result.offset), 'next')}${result.nextOffset === null ? ' disabled' : ''}>Next${icon('chevron-right')}</button></div></div>` : ''}
  </section>`;
}
