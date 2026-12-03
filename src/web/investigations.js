import { action, badge, button, esc, icon, words } from './items.js';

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

const psQuoted = (value) => `'${String(value).replaceAll("'", "''")}'`;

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

export function prepareInvestigationRequest(record, scope, snapshot) {
  const evidence = (record.evidence ?? []).slice(0, 5);
  const pins = scope.snapshotRevision && scope.stateRevision
    ? ` --snapshot ${psQuoted(scope.snapshotRevision)} --state ${psQuoted(scope.stateRevision)}`
    : '';
  const commands = [
    `cthru query investigations --selection ${psQuoted(scope.id)} --limit 20${pins}`,
    `cthru context ${psQuoted(record.selectionId || scope.id)}`,
    ...evidence.map((reference) => {
      const endLine = Math.min(reference.endLine, reference.startLine + 39);
      const snapshotPin = scope.snapshotRevision ? ` --snapshot ${psQuoted(scope.snapshotRevision)}` : '';
      return `cthru source ${psQuoted(reference.fileId)} --start ${reference.startLine} --end ${endLine}${snapshotPin}`;
    }),
  ];
  return `Use Cthru to investigate one bounded queue item in ${snapshot.root}.

Queue item: ${record.title}
Category: ${words(record.category)}
Reason: ${record.reason}
Scope: ${scope.id}
${record.guidance ? `Guidance: ${record.guidance}\n` : ''}
Run these supported Cthru commands:
${commands.join('\n')}

Read only the source needed to establish the answer. Submit source-backed roles, groups, relationships, contracts, or rule assessments with cthru submit. If no supported relationship exists, record that conclusion in the selected role with the evidence inspected. Refresh the structure first if the repository changed.`;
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
    <div class="investigation-copy"><div class="investigation-title"><div>${badge(words(record.category), tone)}${record.priority ? `<small>${esc(words(record.priority))} priority</small>` : ''}</div><h3>${esc(record.title)}</h3></div>
      <p>${esc(record.reason)}</p>${record.guidance ? `<p class="quiet">${esc(record.guidance)}</p>` : ''}
      ${record.evidence?.length ? `<div class="investigation-evidence"><span>Starting evidence</span>${evidenceButtons(record, idx)}</div>` : ''}
      <div class="investigation-actions">${target ? button('Inspect', 'investigation-locate', 'map-pin', 'button', target.id, target.kind) : ''}${button('Prepare agent request', 'investigation-agent', 'bot', 'button primary', record.id)}</div>
    </div>
  </article>`;
}

export function renderInvestigations(state, idx) {
  const title = state.scopeTitle || 'Current selection';
  const top = `<section class="panel investigation-context"><div><span class="eyebrow">Investigation scope</span><h2>${esc(title)}</h2><p>Prioritized gaps derived from current structure, saved interpretations, rules, and evidence status.</p></div><div>${button('Return to map', 'return-map', 'network')}</div></section>`;
  if (state.status === 'loading')
    return `${top}<section class="panel investigation-empty"><p>Checking this area for unresolved evidence and missing explanations…</p></section>`;
  if (state.status === 'error')
    return `${top}<section class="panel investigation-empty"><h3>Queue unavailable</h3><p>${esc(state.error)}</p>${button('Retry', 'investigation-retry', 'refresh-cw')}</section>`;
  const result = state.response;
  if (!result)
    return `${top}<section class="panel investigation-empty"><p>Open the queue to inspect this selection.</p></section>`;
  const from = result.returned ? result.offset + 1 : 0;
  const to = result.offset + result.returned;
  const remaining = Math.max(0, result.total - to);
  const status = `${from}–${to} of ${result.total} shown · ${remaining} remaining`;
  const list = result.items.map((record) => investigationCard(record, idx)).join('');
  return `${top}<section class="panel investigation-queue"><div class="panel-head"><div><span class="eyebrow">Needs investigation</span><h2>${result.total} ${result.total === 1 ? 'item' : 'items'}</h2></div><span class="quiet">${esc(status)}</span></div>
    <nav class="investigation-filters" aria-label="Investigation categories">${categories.map(([id, label]) => `<button type="button" class="${(state.category ?? '') === id ? 'chosen' : ''}" aria-pressed="${(state.category ?? '') === id}" ${action('investigation-category', id)}>${esc(label)}</button>`).join('')}</nav>
    ${list || '<div class="investigation-empty"><h3>No items meet the current queue criteria</h3><p>Review structural coverage and saved evidence directly when a broader investigation is needed.</p></div>'}
    ${result.total ? `<div class="investigation-pagination"><span class="quiet">${esc(status)}</span><div><button type="button" class="button" ${action('investigation-page', String(Math.max(0, result.offset - result.limit)), 'previous')}${result.offset === 0 ? ' disabled' : ''}>${icon('chevron-left')}Previous</button><button type="button" class="button" ${action('investigation-page', String(result.nextOffset ?? result.offset), 'next')}${result.nextOffset === null ? ' disabled' : ''}>Next${icon('chevron-right')}</button></div></div>` : ''}
  </section>`;
}
