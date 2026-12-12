import { esc } from './items.js';

function staleHistory(message) {
  return Object.assign(new Error(message), { code: 'STATE_STALE', status: 409 });
}

/**
 * Explain bounded execution history without implying that the visible page is
 * the complete evidence set.
 */
export function historyNotice(view) {
  const history = view?.verificationHistory;
  if (!history?.hasMore) return '';
  const shown = view.verificationRuns?.length ?? history.returned ?? 0;
  const total = Number.isSafeInteger(history.total) ? history.total : shown;
  const remaining = Math.max(0, total - shown);
  return `<p class="lens-caveat run-history-notice">Showing ${esc(shown)} of ${esc(total)} recorded executions. ` +
    `<button type="button" class="text-button" data-action="earlier-runs">Load earlier runs` +
    `${remaining ? ` (${esc(remaining)} remaining)` : ''}</button></p>`;
}

/**
 * Load the next immutable history page and prepend it to the chronological
 * browser collection. Both the response and the still-open view must match
 * the revisions captured before the request.
 */
export async function loadEarlierRuns(view, request) {
  const history = view?.verificationHistory;
  if (!history?.hasMore || history.nextOffset === null) return null;
  const pin = {
    repositoryId: view.repositoryId,
    snapshotRevision: view.snapshot?.revision,
    stateRevision: view.stateRevision,
    nextOffset: history.nextOffset,
  };
  const page = await request('verifications', {
    offset: pin.nextOffset,
    limit: history.limit ?? 20,
    stateRevision: pin.stateRevision,
  });
  if (
    view.repositoryId !== pin.repositoryId ||
    view.snapshot?.revision !== pin.snapshotRevision ||
    view.stateRevision !== pin.stateRevision ||
    view.verificationHistory?.nextOffset !== pin.nextOffset ||
    page.repositoryId !== pin.repositoryId ||
    page.snapshotRevision !== pin.snapshotRevision ||
    page.stateRevision !== pin.stateRevision
  ) {
    throw staleHistory('Recorded execution history changed. Reload the analysis before loading an earlier page.');
  }
  if (!Array.isArray(page.items)) throw new Error('The execution history page is invalid.');
  const existing = view.verificationRuns ?? [];
  const existingIds = new Set(existing.map(run => run.id));
  const older = [...page.items].reverse().filter(run => !existingIds.has(run.id));
  view.verificationRuns = [...older, ...existing];
  view.verificationHistory = {
    total: page.total,
    returned: view.verificationRuns.length,
    nextOffset: page.nextOffset,
    hasMore: page.hasMore,
    limit: page.limit,
  };
  return page;
}
