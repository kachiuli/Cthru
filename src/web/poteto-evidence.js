import { matchingCaseResults, nameOnlyMatch } from '../assertion-outcomes.js';
export { matchingCaseResults };
import { verificationRecordIsStaleForRules } from '../verification-record.js';
import { action, badge, esc, icon, words } from './items.js';

function sourceButton(ref, view, label, historical = false, sourceCommit = '', sourceUrl = '') {
  if (!ref) return '';
  const file = view.snapshot.files.find((candidate) => candidate.id === ref.fileId);
  const path = file?.path ?? ref.fileId;
  // Only a recorded GitHub Actions URL establishes a repository for this link.
  // A local checkout or a commit hash alone gives us no remote location.
  if (historical && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sourceCommit)) {
    const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/\d+(?:[/?#]|$)/i.exec(sourceUrl)?.[1];
    let original = file?.path;
    if (!original && ref.fileId?.startsWith('file:')) {
      try { original = decodeURIComponent(ref.fileId.slice(5)); } catch { /* Legacy file identifier. */ }
    }
    if (repo && original && ![...repo.split('/'), ...original.split('/')].some(part => !part || part === '.' || part === '..')) {
      const url = 'https://github.com/' + repo + '/blob/' + sourceCommit + '/' +
        original.split('/').map(encodeURIComponent).join('/') + '#L' + ref.startLine + '-L' + ref.endLine;
      return `<a class="source-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open recorded source at ${esc(sourceCommit.slice(0, 12))} · ${esc(original)}:${esc(ref.startLine)}–${esc(ref.endLine)}</a>`;
    }
  }
  if (!file) return `<small>Source no longer available in this snapshot · ${esc(path)}:${esc(ref.startLine)}</small>`;
  const text = historical
    ? sourceCommit
      ? 'Compare current file · evidence was recorded at commit ' + sourceCommit.slice(0, 12)
      : 'Compare current file · historical lines may have moved'
    : label;
  return `<button type="button" class="source-link" ${action('source', ref.fileId)} data-line="${ref.startLine}" data-end="${ref.endLine}">${icon('code-xml', 14)}<span><strong>${esc(text)}</strong><small>${esc(path)}:${ref.startLine}–${ref.endLine}</small></span></button>`;
}

function caseTone(status) {
  if (status === 'passed') return 'teal';
  if (status === 'skipped' || status === 'todo') return 'slate';
  return 'amber';
}

function caseDetails(testCase) {
  const rows = [
    ['Expected outcome', testCase.expected],
    ['Observed outcome', testCase.observed],
    ['Reported assertion', testCase.assertion],
  ].filter(([, value]) => value);
  return rows.length
    ? '<dl class="poteto-case-details">' + rows.map(([label, value]) =>
      '<dt>' + label + '</dt><dd>' + esc(value) + '</dd>').join('') + '</dl>'
    : '';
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

export function renderTestAssertionCard(link, runs, view, allLinks = view.agentAnalysis?.evidenceLinks ?? [], index) {
  const results = matchingCaseResults(link, runs, allLinks, index).sort((a, b) => {
    const current = Number(b.run.snapshotRevision === view.snapshot.revision) -
      Number(a.run.snapshotRevision === view.snapshot.revision);
    if (current) return current;
    return (b.run.completedAt || b.run.importedAt || '').localeCompare(a.run.completedAt || a.run.importedAt || '');
  });
  const currentResults = results.filter(item => item.run.snapshotRevision === view.snapshot.revision);
  const historicResults = results.filter(item => item.run.snapshotRevision !== view.snapshot.revision);
  const resultRows = values => values.map(({ run, testCase }) => `<div><span>${nameOnlyMatch(testCase)
    ? badge('File and title match only · assertion unconfirmed', 'amber') + badge('Case ' + testCase.status, 'slate')
    : badge(words(testCase.status), caseTone(testCase.status))}${runFreshnessBadge(run, view, link.ruleIds ?? [])}${link.stale ? badge('Association needs review', 'amber') : ''}</span><strong>${esc(run.scope.label || run.command)}</strong><small>${esc(run.completedAt || run.importedAt)} · ${esc(run.command)}</small>${caseDetails(testCase)}</div>`).join('');
  const hidden = Math.max(0, currentResults.length - 10) + Math.max(0, historicResults.length - 10);
  const outcome = results.length
    ? `<div class="poteto-case-results">${resultRows(currentResults.slice(0, 10))}${historicResults.length
      ? `<details><summary>History · ${historicResults.length} older outcome${historicResults.length === 1 ? '' : 's'}</summary>${resultRows(historicResults.slice(0, 10))}</details>` : ''}${hidden ? `<p class="quiet">${hidden} more outcomes remain available in Recorded execution results.</p>` : ''}</div>`
    : link.stale
      ? '<p class="poteto-evidence-empty">This assertion evidence needs refresh. It cannot establish current verification coverage.</p>'
      : view.verificationHistory?.hasMore
        ? '<p class="poteto-evidence-empty">No loaded execution names this exact test case. Load earlier runs to search the remaining history.</p>'
        : '<p class="poteto-evidence-empty">No recorded execution names this exact test case. A discovered test or aggregate suite result does not establish its outcome.</p>';
  return `<article class="lens-card poteto-evidence-card ${link.stale ? 'stale' : ''}">
    <header>${badge('Behavior assertion', 'violet')}${link.stale ? badge('Needs refresh', 'amber') : badge('Source-backed', 'teal')}<strong>${esc(link.title)}</strong></header>
    <h3>${esc(link.testCase)}</h3><p>${esc(link.description)}</p>
    <div class="poteto-evidence-pair">${sourceButton(link.implementationRef, view, 'Behavior source')}${sourceButton(link.assertionRef, view, 'Test assertion')}</div>
    ${outcome}
  </article>`;
}

export function renderNamedCaseResults(cases, view, options = {}) {
  const current = options.historical !== true;
  const ordered = [...cases].sort((a, b) =>
    Number(a.status !== 'failed') - Number(b.status !== 'failed') || a.title.localeCompare(b.title));
  const total = options.total ?? ordered.length;
  return `<details class="poteto-named-cases" ${ordered.some(item => item.status === 'failed') ? 'open' : ''}><summary>${ordered.length === total ? total : ordered.length + ' of ' + total} named test ${total === 1 ? 'outcome' : 'outcomes'}</summary><div>${ordered.map((item) => {
    const file = options.files?.get(item.fileId) ??
      view.snapshot.files.find((candidate) => candidate.id === item.fileId);
    const source = item.startLine
      ? sourceButton({ fileId: item.fileId, startLine: item.startLine, endLine: item.endLine }, view,
        'Test case source', !current, options.sourceCommit, options.sourceUrl)
      : `<p class="quiet">${esc(file?.path ?? item.fileId)} · Exact case location was not recorded.</p>`;
    const required = options.requiredCaseIds?.has(item.id);
    return `<article><header>${badge(words(item.status), caseTone(item.status))}${required ? badge('Required by this design', 'violet') : ''}${item.evidenceLinkId ? badge('Poteto assertion linked', 'violet') : badge('No Poteto assertion link', 'slate')}<strong>${esc(item.title)}</strong></header>${caseDetails(item)}${source}</article>`;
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
