import { verificationRecordIsStaleForRules } from '../verification-record.js';
import { action, badge, esc, icon, words } from './items.js';

function sourceButton(ref, view, label) {
  if (!ref) return '';
  const file = view.snapshot.files.find((candidate) => candidate.id === ref.fileId);
  const path = file?.path ?? ref.fileId;
  return `<button type="button" class="source-link" ${action('source', ref.fileId)} data-line="${ref.startLine}" data-end="${ref.endLine}">${icon('code-xml', 14)}<span><strong>${esc(label)}</strong><small>${esc(path)}:${ref.startLine}–${ref.endLine}</small></span></button>`;
}

/**
 * Return only named case outcomes that can be tied to this exact assertion.
 * Aggregate suite status is intentionally excluded.
 */
export function matchingCaseResults(link, runs = [], allLinks = []) {
  if (!link || link.kind !== 'test-assertion') return [];
  const sameAssertions = allLinks.filter(
    (candidate) =>
      candidate.kind === 'test-assertion' &&
      !candidate.stale &&
      candidate.testCase === link.testCase &&
      candidate.assertionRef?.fileId === link.assertionRef?.fileId
  );
  const ranges = new Set(
    sameAssertions.map(
      (candidate) => `${candidate.assertionRef.startLine}:${candidate.assertionRef.endLine}`
    )
  );
  const ambiguous = ranges.size > 1;
  const overlaps = (item) =>
    item.startLine === undefined ||
    (item.endLine >= link.assertionRef?.startLine &&
      item.startLine <= link.assertionRef?.endLine);
  return runs.flatMap((run) =>
    link.stale && run.snapshotRevision !== link.snapshotRevision
      ? []
      : (run.testCases ?? [])
          .filter(
            (item) =>
              item.fileId === link.assertionRef?.fileId &&
              item.title === link.testCase &&
              ((item.evidenceLinkId === link.id && overlaps(item)) ||
                (!item.evidenceLinkId &&
                  overlaps(item) &&
                  (!ambiguous ||
                    (item.startLine === link.assertionRef?.startLine &&
                      item.endLine === link.assertionRef?.endLine))))
          )
          .map((testCase) => ({ run, testCase }))
  );
}

function caseTone(status) {
  if (status === 'passed') return 'teal';
  if (status === 'skipped' || status === 'todo') return 'slate';
  return 'amber';
}

function runFreshnessBadge(run, view, ruleIds) {
  if (run.snapshotRevision !== view.snapshot.revision) return badge('Older source snapshot', 'amber');
  const linkedRuleIds = ruleIds.filter((ruleId) => (run.scope.ruleIds ?? []).includes(ruleId));
  if (verificationRecordIsStaleForRules(run, view.snapshot.revision, linkedRuleIds)) {
    const untracked = new Set(run.untrackedRuleIds ?? []);
    return badge(linkedRuleIds.some((ruleId) => untracked.has(ruleId))
      ? 'Rule version untracked'
      : 'Linked rule changed', 'amber');
  }
  return badge(linkedRuleIds.length ? 'Current source and rule' : 'Current source snapshot', 'blue');
}

export function renderTestAssertionCard(link, runs, view, allLinks = view.agentAnalysis?.evidenceLinks ?? []) {
  const results = matchingCaseResults(link, runs, allLinks).sort((a, b) =>
    (b.run.completedAt || b.run.importedAt || '').localeCompare(a.run.completedAt || a.run.importedAt || '')
  );
  const outcome = results.length
    ? `<div class="poteto-case-results">${results.slice(0, 10).map(({ run, testCase }) => `<div><span>${badge(words(testCase.status), caseTone(testCase.status))}${runFreshnessBadge(run, view, link.ruleIds ?? [])}${link.stale ? badge('Association needs review', 'amber') : ''}</span><strong>${esc(run.scope.label || run.command)}</strong><small>${esc(run.completedAt || run.importedAt)}</small></div>`).join('')}${results.length > 10 ? `<p class="quiet">${results.length - 10} older outcomes remain available in Recorded execution results.</p>` : ''}</div>`
    : link.stale
      ? '<p class="poteto-evidence-empty">This assertion evidence needs refresh. It cannot establish current verification coverage.</p>'
      : '<p class="poteto-evidence-empty">No recorded execution names this exact test case. A discovered test or aggregate suite result does not establish its outcome.</p>';
  return `<article class="lens-card poteto-evidence-card ${link.stale ? 'stale' : ''}">
    <header>${badge('Behavior assertion', 'violet')}${link.stale ? badge('Needs refresh', 'amber') : badge('Source-backed', 'teal')}<strong>${esc(link.title)}</strong></header>
    <h3>${esc(link.testCase)}</h3><p>${esc(link.description)}</p>
    <div class="poteto-evidence-pair">${sourceButton(link.implementationRef, view, 'Behavior source')}${sourceButton(link.assertionRef, view, 'Test assertion')}</div>
    ${outcome}
  </article>`;
}

export function renderNamedCaseResults(cases, view) {
  return `<details class="poteto-named-cases"><summary>${cases.length} named test ${cases.length === 1 ? 'outcome' : 'outcomes'}</summary><div>${cases.map((item) => {
    const file = view.snapshot.files.find((candidate) => candidate.id === item.fileId);
    const source = item.startLine
      ? sourceButton({ fileId: item.fileId, startLine: item.startLine, endLine: item.endLine }, view, 'Test case source')
      : `<p class="quiet">${esc(file?.path ?? item.fileId)} · Exact case location was not recorded.</p>`;
    return `<article><header>${badge(words(item.status), caseTone(item.status))}${item.evidenceLinkId ? badge('Linked behavior', 'violet') : badge('Unlinked case', 'slate')}<strong>${esc(item.title)}</strong></header>${source}</article>`;
  }).join('')}</div></details>`;
}

const classificationTone = {
  'current-requirement': 'teal',
  proposal: 'blue',
  historical: 'slate',
  unclassified: 'amber',
};

export function renderGuidanceCard(link, view) {
  const paired = link.passageRef && link.implementationRef;
  return `<article class="lens-card poteto-evidence-card ${link.stale ? 'stale' : ''}">
    <header>${badge(words(link.classification), classificationTone[link.classification] ?? 'slate')}${link.stale ? badge('Needs refresh', 'amber') : ''}<strong>${esc(link.title)}</strong></header>
    <p>${esc(link.description)}</p>
    ${link.disagreement ? `<div class="poteto-disagreement">${badge('Disagreement', 'amber')}<p>${esc(link.disagreement)}</p></div>` : ''}
    <div class="poteto-evidence-pair">${sourceButton(link.passageRef, view, 'Guidance passage')}${sourceButton(link.implementationRef, view, 'Implementation evidence')}${sourceButton(link.authorityRef, view, 'Authority declaration')}</div>
    ${paired ? `<button type="button" class="button" ${action('compare-guidance', link.id)}>${icon('columns-2', 15)}Compare guidance with code</button>` : ''}
  </article>`;
}
