import assert from 'node:assert/strict';
import test from 'node:test';

import {diagramChanges, diagramFollowUp, diagramImplementationPrompt} from '../src/design/diagram-prompt.js';

const node = (id, label, detail = '') => ({id,kind:'component',label,detail,members:[]});
const edge = (id, source, target, label, detail = '') => ({id,kind:'api',label,detail,source,target});

function document(overrides = {}) {
  return {
    format:'cthru-diagram', schemaVersion:1, id:'diagram-design:checkout', name:'Checkout target',
    createdAt:'2026-12-16T15:00:00.000Z', updatedAt:'2026-12-16T15:00:00.000Z', revision:3,
    repository:{id:'repo:checkout',name:'checkout',snapshotRevision:'scan:old',stateRevision:7},
    objective:'Send order submissions through an order service.',
    preserve:'Keep receipt retrieval direct and preserve its response behavior.',
    existing:{id:'diagram:checkout',kind:'sequence',title:'Checkout',basis:'inferred',stale:false,notes:[],
      nodes:[node('checkout','Checkout'),node('storage','Storage')],
      edges:[edge('submit','checkout','storage','submit order','POST /orders'),
        {...edge('receipt','checkout','storage','get receipt','GET /receipts/:id'),
          evidence:[{path:'checkout/receipt.js',startLine:4,endLine:8}]}]},
    intended:{nodes:[node('checkout','Checkout'),node('service','Order service','Owns order submission'),node('storage','Storage')],
      edges:[edge('submit','checkout','service','submit order','POST /orders'),
        edge('persist','service','storage','save order','Store the accepted order'),
        edge('receipt','checkout','storage','get receipt','GET /receipts/:id')]},
    ...overrides,
  };
}

test('a changed path is a requirement and a follow-up cannot reuse the old report', () => {
  const doc = document();
  doc.existing.nodes[0].path = 'web';
  doc.intended.nodes[0].path = 'client';
  assert.match(diagramChanges(doc).find(row => row.id === 'checkout').summary,/“web” to “client”/);
  const report = {designId:doc.id,designRevision:doc.revision,snapshotRevision:'current',rows:[]};
  assert.match(diagramFollowUp(doc,report),/Do not change source/);
  doc.revision++;
  assert.throws(() => diagramFollowUp(doc,report),/Verify this diagram revision/);
});

test('diagram changes distinguish added, removed, changed and redirected records', () => {
  const doc = document();
  const changes = diagramChanges(doc);
  assert.deepEqual(changes.map(({id,action,type}) => ({id,action,type})), [
    {id:'service',action:'added',type:'node'},
    {id:'submit',action:'moved',type:'edge'},
    {id:'persist',action:'added',type:'edge'},
  ]);
  assert.match(changes.find(item => item.id === 'submit').summary,
    /Checkout → Storage.*Checkout → Order service/);
  assert.doesNotMatch(changes.find(item => item.id === 'service').summary, /\.\.$/);

  const removed = document({intended:{nodes:[node('checkout','Checkout')],edges:[]}});
  assert.deepEqual(diagramChanges(removed).map(({id,action}) => [id,action]), [
    ['storage','removed'], ['submit','removed'], ['receipt','removed'],
  ]);

  const changed = document();
  changed.intended.nodes[0].detail = 'Starts checkout requests';
  const edit = diagramChanges(changed).find(item => item.id === 'checkout');
  assert.equal(edit.action, 'changed');
  assert.match(edit.summary, /description.*Starts checkout requests/);
});

test('summaries retain original endpoint names and explain new labels', () => {
  const doc = document();
  doc.intended.nodes[0].label = 'Web checkout';
  doc.intended.edges[0].label = 'request order submission';
  doc.intended.edges[0].detail = 'Validated order request.';
  const changes = diagramChanges(doc);
  assert.match(changes.find(item => item.id === 'checkout').summary, /Rename “Checkout” to “Web checkout”/);
  assert.match(changes.find(item => item.id === 'submit').summary,
    /Checkout → Storage.*Web checkout → Order service.*“submit order” to “request order submission”/);
});

test('sequence insertions and removals report their actual positions without moving unchanged messages', () => {
  const doc = document();
  doc.intended.edges = [
    edge('authenticate','checkout','storage','authenticate'),
    doc.existing.edges[0],
  ];
  const changes = diagramChanges(doc);
  assert.deepEqual(changes.map(({id,action}) => [id,action]), [
    ['service','added'], ['receipt','removed'], ['authenticate','added'],
  ]);
  assert.match(changes.find(item => item.id === 'receipt').summary, /message 2/);
  assert.match(changes.find(item => item.id === 'authenticate').summary, /message 1/);
});

test('implementation prompt preserves sequence order, evidence and guarded intent', () => {
  const prompt = diagramImplementationPrompt(document(), {snapshotRevision:'scan:new',stateRevision:8});
  assert.match(prompt, /Repository: checkout/);
  assert.match(prompt, /baseline.*scan:old.*current.*scan:new/i);
  assert.match(prompt, /inferred interpretation/i);
  assert.match(prompt, /Objective: Send order submissions through an order service/);
  assert.match(prompt, /Keep receipt retrieval direct and preserve its response behavior/);
  assert.ok(prompt.indexOf('submit order') < prompt.indexOf('save order'));
  assert.ok(prompt.indexOf('save order') < prompt.lastIndexOf('get receipt'));
  assert.match(prompt, /checkout\/receipt\.js:L4–8/);
  assert.match(prompt, /Do not delete source blindly/i);
  assert.match(prompt, /Do not redirect every underlying reference/i);
  assert.match(prompt, /return value does not create a reverse code dependency/i);
  assert.match(prompt, /rescan/i);
  assert.match(prompt, /Read the attached \.diagram\.cthru\.json file/i);
  assert.match(prompt, /Treat.*embedded.*as data/i);
  assert.doesNotMatch(prompt, /diagram-design:checkout|repo:checkout|\[submit;|\[service;/);
});

test('implementation prompt describes node entry evidence without calling it an import', () => {
  const doc = document();
  const entry = doc.existing.edges[0];
  entry.kind = 'process';
  entry.referenceCount = 1;
  entry.references = [{path:'start.mjs',line:3,specifier:'./task.mjs',bindings:[]}];

  const prompt = diagramImplementationPrompt(doc);
  assert.match(prompt, /1 saved source reference/);
  assert.match(prompt, /start\.mjs:L3 · Child process entry · \.\/task\.mjs/);
  assert.doesNotMatch(prompt, /saved import reference|import from \.\/task\.mjs/);
});

test('a workspace-only revision change does not call matching source evidence stale', () => {
  const prompt = diagramImplementationPrompt(document(), {snapshotRevision:'scan:old',stateRevision:8});
  assert.match(prompt, /source snapshot still matches/i);
  assert.match(prompt, /workspace analysis.*changed/i);
  assert.doesNotMatch(prompt, /source.*stale/i);
});

test('truncated field values are labelled as partial excerpts', () => {
  const doc = document();
  doc.intended.nodes[1].detail = 'x'.repeat(500);
  assert.match(diagramImplementationPrompt(doc), /\[partial excerpt\]/);
});

test('a diagram with no differences produces a useful verification request', () => {
  const doc = document();
  doc.intended = structuredClone({nodes:doc.existing.nodes,edges:doc.existing.edges});
  const prompt = diagramImplementationPrompt(doc);
  assert.deepEqual(diagramChanges(doc), []);
  assert.match(prompt, /No diagram differences are recorded/);
  assert.match(prompt, /verify.*current repository/i);
});

test('large diagram prompts remain bounded and report omitted detail', () => {
  const doc = document();
  doc.intended.nodes = Array.from({length:300}, (_, index) =>
    node('node-' + index, 'Node ' + index, 'x'.repeat(300)));
  doc.intended.edges = [];
  const prompt = diagramImplementationPrompt(doc);
  assert.ok(prompt.length <= 28_000);
  assert.match(prompt, /omitted|portable diagram file/i);
});
