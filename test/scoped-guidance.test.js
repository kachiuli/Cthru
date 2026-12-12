import test from 'node:test';
import assert from 'node:assert/strict';
import { temporarySubject } from '../scripts/temporary-subject.mjs';
import { createWorkspace } from '../src/server/workspace.js';

async function setup(t) {
  const subject = await temporarySubject(t);
  for (const path of ['a.js', 'b.js', 'demo.js']) await subject.write(path, 'export const x = 1;');
  const app = createWorkspace(subject.workspace);
  const initial = await app.scan(subject.repository);
  const state = await app.saveRule(`id: no-secrets
title: No secrets
requirement: Keep secrets outside the repository
categories: [Codebase]
include: ['*.js']
exclude: [demo.js]
rationale: Fixtures use synthetic values.`, null, null, initial.stateRevision);
  const id = path => state.snapshot.files.find(f => f.path === path).id;
  const update = body => {
    const current = app.state();
    return app.submitAnalysis({schemaVersion: 1, repositoryId: current.repositoryId,
      stateRevision: current.stateRevision, snapshotRevision: current.snapshot.revision, ...body});
  };
  return { app, id, subject, update };
}

test('a file exception reaches the agent without turning it into a governed subject', async t => {
  const {app, id} = await setup(t);
  const selection = {kind:'file', id:id('demo.js')};
  const context = await app.context(selection);
  assert.equal(context.applicableRules.length, 0);
  assert.match(context.excludedRules[0].reason, /demo.js/);
  const result = app.query({collection:'rules', selection});
  assert.equal(result.items[0].applicability, 'excluded');
  assert.match(result.items[0].exclusion.reason, /demo.js/);
});

test('a whole-rule review follows governed membership and ignores excluded edits', async t => {
  const {app, id, subject, update} = await setup(t);
  await update({assessments:[{ruleId:'no-secrets', fileIds:[id('a.js'),id('b.js')],
    reasoning:'Only numeric literals.', assessment:'no-violation-found',
    evidence:[{fileId:id('a.js'),startLine:1,endLine:1}]}]});
  await subject.write('demo.js', 'export const x = 2;');
  await app.refresh();
  assert.equal(app.state().agentAnalysis.assessments[0].stale,false);
  await subject.write('c.js','export const y = 3;');
  await app.refresh();
  assert.equal(app.state().agentAnalysis.assessments[0].stale,true);
});

test('bounded assessments stay separate, survive unrelated edits and go stale on relevant edits', async t => {
  const {app, id, subject, update} = await setup(t);
  const assessment = fileId => ({ruleId:'no-secrets', scope:'files', fileIds:[fileId],
    reasoning:'Only a numeric literal.', assessment:'no-violation-found', evidence:[{fileId,startLine:1,endLine:1}]});
  await assert.rejects(update({assessments:[assessment(id('demo.js'))]}), /scope/);
  await update({assessments:[assessment(id('a.js')),assessment(id('b.js'))]});
  await subject.write('b.js', 'export const x = 2;');
  await subject.write('c.js', 'export const y = 3;');
  await app.refresh();
  const [a,b] = app.state().agentAnalysis.assessments;
  assert.equal(a.stale,false);
  assert.equal(b.stale,true);
  assert.notEqual(a.id,b.id);
  assert.equal(app.query({collection:'rules',ruleId:'no-secrets'}).items[0].assessedCount,1);
  assert.equal(app.query({collection:'assessments',ruleId:'no-secrets'}).items.length,2);
  assert.throws(() => app.query({collection:'assessments',ruleId:'missing'}),/Unknown rule/);
  await update({remove:{assessments:[b.id]}});
  assert.deepEqual(app.state().agentAnalysis.assessments.map(r => r.id),[a.id]);
});
