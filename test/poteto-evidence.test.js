import assert from 'node:assert/strict';
import test from 'node:test';

import { createAssertionOutcomeIndex } from '../src/assertion-outcomes.js';
import {
  matchingCaseResults,
  renderGuidanceCard,
  renderNamedCaseResults,
  renderTestAssertionCard,
} from '../src/web/poteto-evidence.js';

const currentRevision = 'snapshot:current';
const link = {
  id: 'evidence:returns-value',
  kind: 'test-assertion',
  nodeId: 'symbol:value',
  title: 'Returns the saved value',
  description: 'The assertion covers the documented return value.',
  testCase: 'returns the value',
  assertionRef: { fileId: 'file:test', startLine: 8, endLine: 12 },
  implementationRef: { fileId: 'file:source', startLine: 2, endLine: 5 },
  snapshotRevision: currentRevision,
  stale: false,
};
const run = (snapshotRevision, testCases, overrides = {}) => ({
  id: `verification:${snapshotRevision.replace(':', '-')}`,
  snapshotRevision,
  status: 'passed',
  command: 'npm test',
  scope: { kind: 'repository', label: 'Repository tests', ruleIds: [], fileIds: [] },
  importedAt: '2026-12-03T01:00:00.000Z',
  testCases,
  ...overrides,
});
const result = (overrides = {}) => ({
  id: 'case:returns-value',
  title: link.testCase,
  fileId: link.assertionRef.fileId,
  status: 'passed',
  evidenceLinkId: link.id,
  ...overrides,
});
const view = {
  snapshot: {
    revision: currentRevision,
    files: [
      { id: 'file:test', path: 'src/value.test.ts' },
      { id: 'file:source', path: 'src/value.ts' },
      { id: 'file:guide', path: 'docs/value.md' },
      { id: 'file:authority', path: 'AGENTS.md' },
    ],
  },
};

test('named outcomes match exact assertion identity while aggregate results remain separate', () => {
  const current = run(currentRevision, [result()]);
  const old = run('snapshot:old', [result({ status: 'failed' })]);
  const aggregate = run(currentRevision, []);
  const wrongTitle = run(currentRevision, [result({ title: 'returns something else' })]);
  const wrongLink = run(currentRevision, [result({ evidenceLinkId: 'evidence:other' })]);
  const unlinked = run(currentRevision, [result({ evidenceLinkId: undefined, status: 'skipped' })]);
  const matches = matchingCaseResults(link, [old, aggregate, wrongTitle, wrongLink, unlinked, current]);
  assert.deepEqual(matches.map(({ testCase }) => testCase.status), ['failed', 'skipped', 'passed']);
  const html = renderTestAssertionCard(link, [aggregate], view);
  assert.match(html, /aggregate suite result does not establish its outcome/);
  assert.doesNotMatch(html, />Passed</);
  const history = renderTestAssertionCard(link, [old, current], view);
  assert.match(history, /Older source snapshot/);
  assert.match(history, /Current source snapshot/);
  assert.match(history, /History · 1 older outcome/);
  assert.ok(history.indexOf('Current source snapshot') < history.indexOf('Older source snapshot'));
});

test('matching file and title alone cannot prove which same-named assertion passed', () => {
  const possible = run(currentRevision, [result({ evidenceLinkId: undefined })]);
  const html = renderTestAssertionCard(link, [possible], view, [link]);
  assert.match(html, /File and title match only · assertion unconfirmed/);
  assert.doesNotMatch(html, />Passed</);
  const other = { ...link, id: 'evidence:second', assertionRef: { ...link.assertionRef, startLine: 18, endLine: 20 } };
  assert.deepEqual(matchingCaseResults(link, [possible], [link, other]), []);
  const runs = Array.from({ length: 12 }, () => run(currentRevision, [result()]));
  assert.match(renderTestAssertionCard(link, runs, view), /2 more outcomes/);
});

test('an assertion with unloaded history reports an incomplete search, not no result', () => {
  const partialView = { ...view, verificationHistory: { hasMore: true } };
  const html = renderTestAssertionCard(link, [run(currentRevision, [])], partialView);
  assert.match(html, /No loaded execution names this exact test case/);
  assert.match(html, /Load earlier runs/);
  assert.doesNotMatch(html, /No recorded execution names/);
});

test('the shared outcome index preserves exact links and subset queries', () => {
  const current = run(currentRevision, [result()], { id: 'run:current' });
  const other = run(currentRevision,
    [result({ id: 'case:other', evidenceLinkId: 'link:other' })], { id: 'run:other' });
  const index = createAssertionOutcomeIndex([current, other], [link]);
  assert.deepEqual(
    matchingCaseResults(link, [current, other], [link], index).map(item => item.run.id),
    ['run:current'],
  );
  assert.deepEqual(
    matchingCaseResults(link, [other], [link], index).map(item => item.run.id),
    [],
  );
});

test('named case cards distinguish design requirements, Poteto links, and historical source lines', () => {
  const html = renderNamedCaseResults([
    result({ status: 'passed' }),
    result({ id: 'case:required', title: 'receipt lookup', evidenceLinkId: undefined,
      status: 'failed', startLine: 18, endLine: 20,
      expected: 'The saved <order> object.', observed: 'Only the numeric total.',
      assertion: 'assert.deepEqual(receipt, savedOrder)',
    }),
  ], view, {
    historical: true,
    sourceCommit: '0123456789abcdef0123456789abcdef01234567',
    requiredCaseIds: new Set(['case:required']),
  });
  assert.match(html, /Required by this design[\s\S]*receipt lookup/);
  assert.match(html, /No Poteto assertion link/);
  assert.match(html, /Poteto assertion linked/);
  assert.match(html, /evidence was recorded at commit 0123456789ab/);
  assert.match(html, /<details[^>]*open/);
  assert.match(html, /Expected outcome[\s\S]*The saved &lt;order&gt; object/);
  assert.match(html, /Observed outcome[\s\S]*Only the numeric total/);
  assert.match(html, /Reported assertion[\s\S]*assert\.deepEqual\(receipt, savedOrder\)/);
});

test('A GitHub Actions run links an old assertion to the recorded revision even after the test file moves', () => {
  const cases = [result({ fileId: 'file:tests%2Fold%20name.ts', startLine: 6, endLine: 8 })];
  const sourceCommit = 'a'.repeat(40);
  const render = sourceUrl => renderNamedCaseResults(cases, view, { historical: true, sourceCommit, sourceUrl });
  const pinned = render('https://github.com/shop/example/actions/runs/23/job/2');
  assert.ok(pinned.includes('https://github.com/shop/example/blob/' + sourceCommit + '/tests/old%20name.ts#L6-L8'));
  assert.doesNotMatch(pinned, /data-action="source"/);
  const unknown = render('https://github.com.example.org/shop/example/actions/runs/23');
  assert.match(unknown, /Source no longer available/);
  assert.doesNotMatch(unknown, /href=|data-action="source"/);
});

test('historical cases without a commit label their line as a current-file comparison', () => {
  const html = renderNamedCaseResults([
    result({ status: 'failed', startLine: 8, endLine: 12 }),
  ], view, { historical: true });
  assert.match(html, /Compare current file · historical lines may have moved/);
});

test('same-title assertions require a link ID or exact source range when ranges differ', () => {
  const other = {
    ...link,
    id: 'evidence:returns-other-value',
    assertionRef: { ...link.assertionRef, startLine: 18, endLine: 22 },
  };
  const unqualified = run(currentRevision, [result({ evidenceLinkId: undefined })]);
  assert.equal(matchingCaseResults(link, [unqualified], [link, other]).length, 0);
  const ranged = run(currentRevision, [
    result({ evidenceLinkId: undefined, startLine: 8, endLine: 12 }),
  ]);
  assert.equal(matchingCaseResults(link, [ranged], [link, other]).length, 1);
  assert.equal(matchingCaseResults(other, [ranged], [link, other]).length, 0);
});

test('unique names accept enclosing test ranges but never disjoint source ranges', () => {
  const enclosing = run(currentRevision, [
    result({ evidenceLinkId: undefined, startLine: 1, endLine: 20 }),
  ]);
  const disjoint = run(currentRevision, [
    result({ evidenceLinkId: undefined, startLine: 30, endLine: 35 }),
  ]);
  const explicitlyDisjoint = run(currentRevision, [
    result({ startLine: 30, endLine: 35 }),
  ]);
  assert.equal(matchingCaseResults(link, [enclosing], [link]).length, 1);
  assert.equal(matchingCaseResults(link, [disjoint], [link]).length, 0);
  assert.equal(matchingCaseResults(link, [explicitlyDisjoint], [link]).length, 0);
});

test('stale assertion evidence never adopts a current run but retains its older result', () => {
  const stale = { ...link, stale: true, snapshotRevision: 'snapshot:old' };
  const old = run('snapshot:old', [result({ status: 'failed' })]);
  const current = run(currentRevision, [result()]);
  assert.deepEqual(
    matchingCaseResults(stale, [old, current]).map(({ testCase }) => testCase.status),
    ['failed']
  );
  const html = renderTestAssertionCard(stale, [old], view);
  assert.match(html, /Older source snapshot/);
  assert.match(html, /Needs refresh/);
});

test('semantic staleness labels a same-snapshot execution as an association needing review', () => {
  const stale = { ...link, stale: true };
  const current = run(currentRevision, [result()]);
  const html = renderTestAssertionCard(stale, [current], view);
  assert.match(html, /Current source snapshot/);
  assert.match(html, /Association needs review/);
  assert.match(html, /Needs refresh/);
});

test('assertion execution freshness follows its own rule in a multi-rule run', () => {
  const governed = { ...link, ruleIds: ['rule-a'] };
  const multiRule = run(currentRevision, [result()], {
    scope: {
      kind: 'files', fileIds: [link.assertionRef.fileId],
      ruleIds: ['rule-a', 'rule-b'], label: 'Governed behavior',
    },
    staleRuleIds: ['rule-b'],
    untrackedRuleIds: [],
  });

  assert.match(renderTestAssertionCard(governed, [multiRule], view), /Current source and rule/);
  multiRule.staleRuleIds = ['rule-a'];
  assert.match(renderTestAssertionCard(governed, [multiRule], view), /Linked rule changed/);
});

test('guidance card keeps classification, authority, disagreement, and paired source actions visible', () => {
  const html = renderGuidanceCard({
    id: 'evidence:value-guidance',
    kind: 'guidance',
    title: 'Value persistence requirement',
    description: 'Saved values must be returned to callers.',
    classification: 'current-requirement',
    passageRef: { fileId: 'file:guide', startLine: 10, endLine: 14 },
    implementationRef: { fileId: 'file:source', startLine: 2, endLine: 5 },
    authorityRef: { fileId: 'file:authority', startLine: 1, endLine: 3 },
    disagreement: 'The implementation returns a default instead.',
    stale: false,
  }, view);
  assert.match(html, /Current requirement/);
  assert.match(html, /Disagreement/);
  assert.match(html, /Guidance passage/);
  assert.match(html, /Implementation evidence/);
  assert.match(html, /Authority declaration/);
  assert.match(html, /data-action="compare-guidance"/);
});
