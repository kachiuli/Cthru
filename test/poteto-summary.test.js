import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIndex } from '../src/web/items.js';
import { potetoRows, renderPotetoSummary } from '../src/web/poteto-summary.js';
import { renderLens } from '../src/web/lenses.js';

function fixture() {
  const file = (id, path, symbols = []) => ({ id, path, symbols, exports: [], supported: true });
  const left = file('file:a', 'src/a.js', [
    { id:'symbol:a', name:'read', kind:'function', startLine:1, endLine:3 },
    { id:'symbol:b', name:'reset', kind:'function', startLine:4, endLine:6 },
  ]);
  const right = file('file:b', 'src/b.js');
  const subject = { id:'group:read', title:'Read feature', parentId:'repository', fileIds:[left.id,right.id], evidence:[] };
  const evidence = [{fileId:left.id,startLine:1,endLine:3}];
  const assertion = {id:'evidence:test',kind:'test-assertion',title:'Read once',description:'Reads once',ruleIds:['read-rule'],nodeId:'symbol:a',testCase:'reads once',assertionRef:{fileId:'file:test',startLine:2,endLine:3},evidence};
  const snapshot = {name:'review',revision:'rev',files:[left,right,file('file:test','test/read.test.js'),file('file:guide','docs/guide.md')],components:[],packages:[],edges:[]};
  const rules = [{rule:{id:'read-rule',title:'Read safely',requirement:'Read through the interface.',categories:['Codebase','Static analysis','Verification','Prose']},evaluation:{scope:[
    {fileId:left.id,status:'applies',reason:'Included by src/a.js.'},{fileId:right.id,status:'excluded',reason:'Explicit exclusion.'}
  ],findings:[{fileId:left.id,status:'unresolved',message:'Missing target'}],evaluations:[{fileId:left.id,path:left.path,status:'unresolved',reason:'Unknown target.'}]}}];
  const guidance = {id:'evidence:guide',kind:'guidance',nodeId:'symbol:a',ruleIds:['read-rule'],title:'Accepted read path',description:'Compare the two passages.',classification:'current-requirement',disagreement:'Implementation differs.',passageRef:{fileId:'file:guide',startLine:3,endLine:4},implementationRef:evidence[0],authorityRef:{fileId:'file:guide',startLine:1,endLine:1},evidence};
  const analysis = {groups:[subject],roles:[],relationships:[],assessments:[],evidenceLinks:[assertion,guidance]};
  const run = {id:'verification:suite',snapshotRevision:'rev',status:'passed',command:'node --test',scope:{kind:'repository',fileIds:[],ruleIds:[]}};
  const view = {snapshot,rules,agentAnalysis:analysis,verificationRuns:[run]};
  const idx = buildIndex(snapshot,analysis);
  return {view,idx,assertion,run,subjects:[left.id,right.id]};
}

test('Poteto summary uses governed members, exact behavior evidence, and independent statuses for each lens', () => {
  const {view,idx,assertion,run,subjects}=fixture();
  const rows = id => potetoRows(view, idx.getAny(id), idx, idx.filesForNode(id));
  const row=rows('group:read')[0];
  assert.equal(row.coverage, '1 of 2 files governed');
  assert.match(row.cells['Static analysis'].label, /1 unresolved/);
  assert.match(row.cells.Verification.label, /Assertion linked/);
  assert.match(row.cells.Prose.label, /Disagreement/);
  assert.equal(rows('symbol:b')[0].cells.Verification.label, 'Repository run only');
  assert.equal(rows('file:b')[0].cells.Prose.label, 'Excluded');
  assert.match(renderPotetoSummary(rows('symbol:a'),idx.getAny('symbol:a')), /containing file/);
  run.testCases=[{id:'case:read',fileId:assertion.assertionRef.fileId,title:assertion.testCase,status:'skipped'}];
  const possible = rows('symbol:a')[0].cells.Verification;
  assert.doesNotMatch(possible.label, /skipped/);
  assert.match(possible.detail, /unconfirmed file and title match/);
  run.testCases[0].evidenceLinkId = assertion.id;
  assert.match(rows('symbol:a')[0].cells.Verification.label,/1 skipped/);
  run.snapshotRevision='older';
  assert.doesNotMatch(rows('symbol:a')[0].cells.Verification.label,/skipped|passed/);
  run.scope.ruleIds=['read-rule'];
  const olderRun = rows('symbol:a')[0].cells.Verification;
  assert.equal(olderRun.label, '1 older rule-linked run');
  assert.equal(olderRun.tone, 'warning');
  assert.match(olderRun.detail, /No current named case result/);
  assert.doesNotMatch(olderRun.detail, /older rule-linked run/);
  view.rules[0].rule.categories=['Static analysis'];
  assert.equal(potetoRows(view,idx.getAny('group:read'),idx,subjects)[0].cells.Verification.label,'Not requested');
});

test('Poteto summary labels older rule-linked runs alongside a current named result', () => {
  const {view, idx, assertion, run} = fixture();
  run.testCases = [{id:'case:read', fileId:assertion.assertionRef.fileId,
    title:assertion.testCase, startLine:2, endLine:3, status:'passed'}];
  view.verificationRuns.push({
    id:'verification:older', snapshotRevision:'older', status:'passed', command:'node --test',
    scope:{kind:'repository', fileIds:[], ruleIds:['read-rule']},
  });
  const cell = potetoRows(view, idx.getAny('symbol:a'), idx, idx.filesForNode('symbol:a'))[0].cells.Verification;
  assert.match(cell.label, /1 passed \(named cases\)/);
  assert.match(cell.detail, /1 older rule-linked run/);
  assert.equal(cell.tone, 'warning');
});

test('paged execution history never turns unloaded evidence into a complete absence', () => {
  const { view, idx } = fixture();
  view.verificationRuns = [];
  view.verificationHistory = { total: 80, returned: 20, nextOffset: 20, hasMore: true, limit: 20 };
  view.agentAnalysis.evidenceLinks = [];
  const target = idx.getAny('symbol:a');
  const cell = potetoRows(view, target, idx, idx.filesForNode(target.id))[0].cells.Verification;
  assert.equal(cell.label, 'No linked result in loaded history');
  assert.match(cell.detail, /Load earlier runs/);
  const html = renderLens(view, 'Verification', target, idx);
  assert.match(html, /No recorded result in loaded history/);
  assert.match(html, /Load earlier runs above/);
});

test('stale rules and rule-changed executions never render as current evidence', () => {
  const {view, idx, run} = fixture();
  const entry = view.rules[0];
  entry.stale = true;
  entry.evaluation.findings = [];
  entry.evaluation.evaluations = [{
    fileId: 'file:a', path: 'src/a.js', status: 'no-violation-found',
    reason: 'No prohibited import found.',
  }];
  run.scope.ruleIds = ['read-rule'];
  run.staleRuleIds = ['read-rule'];
  run.untrackedRuleIds = [];
  const row = potetoRows(view, idx.getAny('symbol:a'), idx, idx.filesForNode('symbol:a'))[0];
  assert.equal(row.cells['Static analysis'].tone, 'warning');
  assert.match(row.cells['Static analysis'].label, /Last valid check/);
  assert.equal(row.cells.Verification.label, '1 older rule-linked run');
  assert.equal(row.cells.Verification.tone, 'warning');
  const html = renderPotetoSummary([row], idx.getAny('symbol:a'));
  assert.match(html, /Last valid rule/);
  assert.doesNotMatch(html, /class="poteto-cell current"/);
});

test('a multi-rule run stays current for an unchanged rule attribution', () => {
  const {view, idx, run} = fixture();
  run.scope.ruleIds = ['read-rule', 'other-rule'];
  run.staleRuleIds = ['other-rule'];
  run.untrackedRuleIds = [];
  const cell = () => potetoRows(view, idx.getAny('symbol:a'), idx, idx.filesForNode('symbol:a'))[0].cells.Verification;
  assert.equal(cell().label, '1 current rule-linked run');
  run.staleRuleIds = ['read-rule'];
  assert.equal(cell().label, '1 older rule-linked run');
});

test('click-through lenses filter findings and citations by the exact rule and selected subject', () => {
  const {view,idx}=fixture();
  const original = view.rules[0];
  view.rules.push({...original,rule:{...original.rule,id:'other',title:'Unrelated requirement'},evaluation:{...original.evaluation,findings:[{fileId:'file:a',status:'violation-found',message:'Another rule finding'}]}});
  const options={ruleId:'read-rule'};
  const show = lens => renderLens(view,lens,idx.getAny('symbol:a'),idx,options);
  assert.match(show('Static analysis'),/Missing target/);
  assert.doesNotMatch(show('Static analysis'),/Another rule finding|Unrelated requirement/);
  assert.match(show('Codebase'),/Included by src\/a.js/);
  assert.match(show('Prose'),/data-action="compare-guidance"/);
  assert.match(show('Verification'),/reads once/);
  assert.match(show('Verification'),/Show all rules/);
});

test('case-title search renders matching outcomes without expanding every sibling case', () => {
  const { view, idx } = fixture();
  view.verificationRuns = Array.from({ length: 40 }, (_, runIndex) => ({
    id: 'verification:run-' + runIndex,
    snapshotRevision: view.snapshot.revision,
    status: 'failed',
    command: 'node check.mjs --run ' + runIndex,
    scope: { kind: 'repository', fileIds: [], ruleIds: [] },
    importedAt: '2026-12-11T20:00:00Z',
    testCases: Array.from({ length: 200 }, (_, caseIndex) => ({
      id: 'case:' + runIndex + '-' + caseIndex,
      title: caseIndex === 199 ? 'receipt lookup ' + runIndex : 'unrelated behavior ' + caseIndex,
      fileId: 'file:test',
      status: caseIndex === 199 ? 'failed' : 'passed',
    })),
  }));
  const html = renderLens(view, 'Verification', idx.root, idx, { filter: 'receipt' });
  assert.equal((html.match(/receipt lookup/g) ?? []).length, 80,
    'each of 40 matching cases appears once as the failure lead and once in its case detail');
  assert.equal((html.match(/class="poteto-named-cases"/g) ?? []).length, 40,
    'render one bounded named-case group per matching run, not one group per sibling case');
  assert.doesNotMatch(html, /unrelated behavior/);
  assert.ok(Buffer.byteLength(html) < 100_000, 'search should not render all 8,000 sibling cases');
});

test('named outcomes beyond the first 40 remain reachable on run-specific pages', () => {
  const { view, idx } = fixture();
  view.verificationRuns = [{
    id: 'verification:many-cases', snapshotRevision: view.snapshot.revision,
    status: 'failed', command: 'node check.mjs', importedAt: '2026-12-11T20:00:00Z',
    scope: { kind: 'repository', fileIds: [], ruleIds: [] },
    testCases: Array.from({ length: 90 }, (_, index) => ({
      id: 'case:' + index, title: 'behavior ' + String(index).padStart(3, '0'),
      fileId: 'file:test', status: index === 89 ? 'failed' : 'passed',
    })),
  }];
  const first = renderLens(view, 'Verification', idx.root, idx);
  assert.match(first, /behavior 089 failed/);
  assert.match(first, /Next cases/);
  assert.doesNotMatch(first, /behavior 079/);
  const last = renderLens(view, 'Verification', idx.root, idx, {
    pages: { 'cases-verification%3Amany-cases': 2 },
  });
  assert.match(last, /behavior 079/);
  assert.match(last, /Previous cases/);
});
