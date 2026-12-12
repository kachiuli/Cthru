import { evidenceLinkRelevant } from '../selection.js';
import {
  verificationRecordApplies,
  verificationRecordIsStaleForRules,
} from '../verification-record.js';
import { createAssertionOutcomeIndex, matchingCaseResults, nameOnlyMatch } from '../assertion-outcomes.js';
import { action, cats, esc, proseFile, testFile } from './items.js';

const counted = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');
const cell = (label, detail = '', tone = '') => ({ label, detail, tone });

// A discovered test file and an imported repository run supply context.
// Neither establishes which assertion ran for a rule.
const testIndexes = new WeakMap();
export function discoverTests(view, idx, subjectIds) {
  let index = testIndexes.get(view.snapshot);
  if (!index) {
    const tests = new Map(view.snapshot.files.filter(file => testFile(file.path)).map((file, order) => [file.id, order]));
    const importers = new Map();
    for (const edge of view.snapshot.edges) {
      if (!tests.has(edge.sourceId) || !edge.targetId) continue;
      if (!importers.has(edge.targetId)) importers.set(edge.targetId, new Set());
      importers.get(edge.targetId).add(edge.sourceId);
    }
    index = { tests, importers };
    testIndexes.set(view.snapshot, index);
  }
  const related = new Set();
  for (const id of subjectIds) {
    if (index.tests.has(id)) related.add(id);
    for (const importer of index.importers.get(id) ?? []) related.add(importer);
  }
  return [...related].sort((a,b) => index.tests.get(a) - index.tests.get(b)).map(id => idx.files.get(id));
}

function staticCell(included, evaluations, findings, ruleStale = false) {
  if (ruleStale) {
    const prior = staticCell(included, evaluations, findings, false);
    return cell('Last valid check · rule needs repair', [prior.label, prior.detail].filter(Boolean).join(' · '), 'warning');
  }
  const violations = findings.filter(f => f.status === 'violation-found').length;
  const unresolved = findings.filter(f => f.status === 'unresolved').length;
  const evaluated = evaluations.filter(e => e.status !== 'not-evaluated').length;
  const detail = `${evaluated} of ${included.size} governed files evaluated`;
  if (violations || unresolved) return cell([
    violations && counted(violations, 'violation'),
    unresolved && `${unresolved} unresolved`,
  ].filter(Boolean).join(' · '), detail, violations ? 'danger' : 'warning');
  if (!evaluated) return cell('Not evaluated');
  if (evaluations.some(e => e.status !== 'no-violation-found' && e.status !== 'not-evaluated'))
    return cell('Review check results', detail, 'warning');
  return cell('No violation in evaluated scope', detail, evaluated === included.size ? 'current' : 'warning');
}

function verificationCell(links, runs, candidates, revision, ruleId, allLinks, outcomeIndex,
  ruleStale = false, historyIncomplete = false) {
  const statuses = new Map();
  const recorded = new Map();
  const possible = new Set();
  for (const link of links) {
    for (const { run, testCase } of matchingCaseResults(link, runs, allLinks, outcomeIndex)) {
      const key = JSON.stringify([run.id, testCase.fileId, testCase.id || testCase.title]);
      if (nameOnlyMatch(testCase)) {
        possible.add(key);
        continue;
      }
      const stale = ruleStale || link.stale ||
        verificationRecordIsStaleForRules(run, revision, [ruleId]);
      if (!recorded.has(key) || !stale) recorded.set(key, { status: testCase.status, stale });
    }
  }
  let older = 0;
  for (const result of recorded.values()) {
    if (result.stale) older++;
    else statuses.set(result.status, (statuses.get(result.status) ?? 0) + 1);
  }
  const scoped = runs.filter(r => r.scope.ruleIds?.includes(ruleId));
  const currentScoped = ruleStale ? [] : scoped.filter(run =>
    !verificationRecordIsStaleForRules(run, revision, [ruleId]));
  const olderScoped = scoped.length - currentScoped.length;
  const evidenceDetail = [
    links.length && counted(links.length, 'assertion link'),
    candidates.length && counted(candidates.length, 'test-file candidate'),
    older && counted(older, 'older or stale case result'),
    possible.size && `${possible.size} unconfirmed file and title match${possible.size === 1 ? '' : 'es'}`,
  ].filter(Boolean).join(' · ');
  const detail = [evidenceDetail, olderScoped && counted(olderScoped, 'older rule-linked run')]
    .filter(Boolean).join(' · ');
  const loadedOnly = historyIncomplete ? 'Earlier execution history is not loaded' : '';
  if (statuses.size) return cell(
    [...statuses].map(([status, n]) => `${n} ${status}`).join(' · ') + ' (named cases)',
    [detail, loadedOnly].filter(Boolean).join(' · '),
    statuses.has('failed') || statuses.has('errored') ? 'danger' : older || olderScoped || historyIncomplete ? 'warning' : '');
  const scopedDetail = [currentScoped.length ? detail : evidenceDetail,
    'No current named case result', loadedOnly].filter(Boolean).join(' · ');
  if (currentScoped.length) return cell(counted(currentScoped.length, 'current rule-linked run'), scopedDetail,
    olderScoped ? 'warning' : '');
  if (olderScoped) return cell(counted(olderScoped, 'older rule-linked run'), scopedDetail, 'warning');
  if (links.length) return cell(links.every(link => link.stale) ? 'Assertions need refresh' : 'Assertion linked',
    [detail, 'No current named case result', loadedOnly].filter(Boolean).join(' · '), 'warning');
  if (candidates.length) return cell('Test files discovered', [detail, loadedOnly].filter(Boolean).join(' · '),
    historyIncomplete ? 'warning' : '');
  if (runs.some(r => r.scope.kind === 'repository')) return cell('Repository run only',
    ['Individual behavior coverage unknown', loadedOnly].filter(Boolean).join(' · '), 'warning');
  return historyIncomplete
    ? cell('No linked result in loaded history', 'Load earlier runs to search the remaining evidence.', 'warning')
    : cell('No linked test result');
}

function proseCell(links, citations, declaredEvidence, ruleStale = false) {
  if (ruleStale) {
    const prior = proseCell(links, citations, declaredEvidence, false);
    return cell('Last valid prose evidence · rule needs repair', prior.label, 'warning');
  }
  if (!links.length) {
    if (citations.length) {
      const stale = citations.filter(ref => ref.stale).length;
      return cell(stale === citations.length ? 'Citations need refresh' : 'Cited guidance',
        stale ? `Authority unclassified · ${stale} needing refresh` : 'Authority unclassified', stale ? 'warning' : '');
    }
    return declaredEvidence?.length ? cell('Rule lists evidence references', 'No classified passage linked') : cell('No cited guidance');
  }
  const classes = { 'current-requirement': 'current requirement', proposal: 'proposal', historical: 'historical passage', unclassified: 'unclassified passage' };
  const labels = new Set(links.filter(link => !link.stale).map(link => classes[link.classification] ?? 'unclassified passage'));
  const stale = links.filter(link => link.stale).length;
  if (stale) labels.add(`${stale} needing refresh`);
  const conflicts = links.filter(link => !link.stale && link.disagreement).length;
  const detail = [...labels].join(' · ');
  return conflicts ? cell('Disagreement recorded', detail, 'warning') : cell(detail[0].toUpperCase() + detail.slice(1), '', stale ? 'warning' : '');
}

export function selectionEvidence(view, target, idx, subjectFileIds) {
  const subjects = new Set(subjectFileIds);
  return (view.agentAnalysis?.evidenceLinks ?? []).filter(link => evidenceLinkRelevant(link, target, subjects, idx.filesForNode));
}

export function potetoRows(view, target, idx, subjectFileIds, relevant = selectionEvidence(view, target, idx, subjectFileIds)) {
  const subjects = new Set(subjectFileIds);
  const analysis = view.agentAnalysis ?? {};
  const allRuns = view.verificationRuns ?? [];
  const allLinks = analysis.evidenceLinks ?? [];
  const outcomeIndex = createAssertionOutcomeIndex(allRuns, allLinks);
  return (view.rules ?? []).flatMap(entry => {
    const { rule, evaluation } = entry;
    const scope = evaluation.scope.filter(item => subjects.has(item.fileId));
    if (!scope.length) return [];
    const included = new Set(scope.filter(item => item.status === 'applies').map(item => item.fileId));
    const excluded = scope.filter(item => item.status === 'excluded').length;
    const applies = included.size > 0;
    const links = relevant.filter(link => link.ruleIds?.includes(rule.id) && idx.filesForNode(link.nodeId).some(id => included.has(id)));
    const requested = new Set(rule.categories);
    const assertions = requested.has('Verification') ? links.filter(link => link.kind === 'test-assertion') : [];
    const guidance = requested.has('Prose') ? links.filter(link => link.kind === 'guidance') : [];
    const evaluations = requested.has('Static analysis')
      ? (evaluation.evaluations ?? []).filter(e => included.has(e.fileId)) : [];
    const findings = requested.has('Static analysis')
      ? (evaluation.findings ?? []).filter(f => included.has(f.fileId)) : [];
    const assertionRunIds = requested.has('Verification')
      ? new Set(assertions.flatMap(link => matchingCaseResults(link, allRuns, allLinks, outcomeIndex)
        .map(item => item.run.id))) : new Set();
    const runs = requested.has('Verification') ? allRuns.filter(run =>
      verificationRecordApplies(run, included, false, new Set([target.id]), idx.filesForNode) ||
      assertionRunIds.has(run.id)) : [];
    const candidates = requested.has('Verification') && applies ? discoverTests(view, idx, included) : [];
    const assessments = requested.has('Prose')
      ? (analysis.assessments ?? []).filter(a => a.ruleId === rule.id && a.fileIds?.some(id => included.has(id))) : [];
    const citations = assessments.flatMap(a => (a.evidence ?? [])
      .filter(ref => proseFile(idx.files.get(ref.fileId)?.path ?? '')).map(ref => ({ ...ref, stale: a.stale })));
    const coverage = applies ? `${included.size} of ${counted(subjects.size, 'file')} governed` : 'Excluded from this rule';
    const cells = {
      Codebase: entry.stale
        ? cell(applies ? 'Last valid scope · rule needs repair' : 'Last valid exclusion · rule needs repair', excluded ? `${excluded} explicitly excluded` : '', 'warning')
        : cell(applies ? (included.size === subjects.size ? 'Applies' : 'Partial coverage') : 'Excluded', excluded ? `${excluded} explicitly excluded` : ''),
      'Static analysis': requested.has('Static analysis')
        ? staticCell(included, evaluations, findings, entry.stale) : cell('Not requested'),
      Verification: requested.has('Verification')
        ? verificationCell(assertions, runs, candidates, view.snapshot.revision, rule.id, allLinks,
          outcomeIndex, entry.stale, view.verificationHistory?.hasMore === true)
        : cell('Not requested'),
      Prose: requested.has('Prose')
        ? proseCell(guidance, citations, rule.evidence, entry.stale) : cell('Not requested'),
    };
    for (const lens of cats) {
      if (!rule.categories.includes(lens)) cells[lens] = cell('Not requested');
      else if (!applies) cells[lens] = entry.stale
        ? cell('Last valid exclusion · rule needs repair', '', 'warning')
        : cell('Excluded');
    }
    return [{ entry, coverage, scope, included, assertions, guidance, evaluations, findings, runs, candidates, assessments, citations, cells }];
  });
}

export function renderPotetoSummary(rows, target, compact = false, links = []) {
  if (!rows.length && !links.length) return compact ? '' : '<p class="quiet">No rule governs or explicitly excludes this selection.</p>';
  const shortcuts = [['test-assertion', 'Verification', 'assertion'], ['guidance', 'Prose', 'guidance passage']].map(([kind,lens,noun]) => {
    const count = links.filter(link => link.kind === kind).length;
    return count ? `<button type="button" class="text-link" ${action('poteto-cell','',lens)}>${counted(count, noun)}</button>` : '';
  }).join('');
  return `<section class="poteto-summary ${compact ? 'compact' : 'panel'}" aria-label="Poteto summary"><h3>Poteto summary</h3>${target.kind === 'symbol' ? '<p>Rule scope comes from the containing file. Assertion links can identify this exact function.</p>' : ''}
    ${!rows.length ? '<p>No saved rule covers this selection.</p>' : ''}
    ${rows.map(({ entry, coverage, cells }) => `<article><header><button type="button" class="text-link" ${action('rule', entry.rule.id, 'rule')}>${esc(entry.rule.title)}</button><small>${esc(coverage)}${entry.stale ? ' · Last valid rule' : ''}</small></header><div class="poteto-cells">
    ${cats.map(lens => `<button type="button" class="poteto-cell ${cells[lens].tone}" ${action('poteto-cell', entry.rule.id, lens)} aria-label="${esc(entry.rule.title + ', ' + lens + ', ' + cells[lens].label)}"><span>${esc(lens)}</span><strong>${esc(cells[lens].label)}</strong>${cells[lens].detail ? `<small>${esc(cells[lens].detail)}</small>` : ''}</button>`).join('')}</div></article>`).join('')}${shortcuts ? `<div class="poteto-shortcuts"><span>Selection evidence</span>${shortcuts}</div>` : ''}</section>`;
}
