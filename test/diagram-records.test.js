import assert from 'node:assert/strict';
import test from 'node:test';

import {
  emptyAgentAnalysis,
  markAgentAnalysisStale,
  repositoryId,
  validateAndMergeAgentAnalysis,
  verifyAgentAnalysisEvidence,
} from '../src/server/agent-analysis.js';
import { queryWorkspace } from '../src/server/query.js';

const file = (hash = 'hash:one') => ({
  id:'file:src%2Fcheckout.ts', path:'src/checkout.ts', hash, lineCount:12,
  supported:true, readable:true, symbols:[], exports:[], imports:[],
});
const snapshot = (revision = 'snapshot:one', hash = 'hash:one') => ({
  root:'C:/fixture', name:'fixture', revision, inventoryRevision:revision,
  scannedAt:'2026-12-16T12:00:00.000Z', files:[file(hash)], components:[], packages:[],
  edges:[], warnings:[], coverage:{},
});
const expected = snapshot => ({repositoryId:repositoryId(snapshot), stateRevision:'state:one'});
const diagram = (evidenceIndex = 0) => ({
  id:'diagram:checkout-flow', kind:'sequence', title:'Place an order', basis:'inferred',
  evidence:[{fileId:'file:src%2Fcheckout.ts',startLine:1,endLine:4}],
  nodes:[
    {id:'checkout',label:'Checkout',kind:'participant',evidenceIndex},
    {id:'storage',label:'Storage',kind:'participant'},
  ],
  edges:[{id:'submit',source:'checkout',target:'storage',label:'submit order',kind:'call',evidenceIndex}],
  notes:['Message order follows cited source.'],
});
const update = (snapshot, values = {}) => ({
  schemaVersion:1, repositoryId:repositoryId(snapshot), snapshotRevision:snapshot.revision,
  stateRevision:'state:one', ...values,
});

test('diagram records validate local references, evidence, bounds and diagram types', () => {
  const source = snapshot();
  const analysis = validateAndMergeAgentAnalysis({
    snapshot:source, rules:[], current:emptyAgentAnalysis(),
    update:update(source,{diagrams:[diagram()]}), expected:expected(source),
  });
  assert.equal(analysis.diagrams[0].nodes.length,2);
  assert.equal(analysis.diagrams[0].sourceHashes[source.files[0].id],'hash:one');

  for (const [value, message] of [
    [{...diagram(),kind:'unknown'}, /kind is unsupported/],
    [{...diagram(),edges:[{id:'lost',source:'checkout',target:'absent',label:'lost'}]}, /node IDs/],
    [{...diagram(),nodes:[...diagram().nodes,{id:'submit',label:'Duplicate'}]}, /duplicate local ID/],
    [diagram(2), /evidence reference/],
  ]) assert.throws(() => validateAndMergeAgentAnalysis({
    snapshot:source, rules:[], current:emptyAgentAnalysis(),
    update:update(source,{diagrams:[value]}), expected:expected(source),
  }), message);
});

test('diagram evidence is read, queried by selection, refreshed and retracted atomically', async () => {
  const before = snapshot();
  let analysis = validateAndMergeAgentAnalysis({
    snapshot:before, rules:[], current:emptyAgentAnalysis(),
    update:update(before,{diagrams:[diagram()]}), expected:expected(before),
  });
  const calls = [];
  await verifyAgentAnalysisEvidence(analysis,before,async (fileId,startLine,endLine) => {
    calls.push([fileId,startLine,endLine]);
    return {fileId,startLine,endLine,text:'source'};
  },{diagrams:[diagram()]});
  assert.deepEqual(calls,[['file:src%2Fcheckout.ts',1,4]]);

  const state = {
    repositoryId:repositoryId(before), stateRevision:'state:one', snapshot:before,
    agentAnalysis:analysis, rules:[], verificationRuns:[], validationErrors:[],
  };
  const page = queryWorkspace(state,{collection:'diagrams',selection:{kind:'file',id:before.files[0].id}});
  assert.equal(page.items[0].diagramKind,'sequence');
  assert.equal(queryWorkspace(state,{collection:'analysis'}).items.some(item => item.kind === 'diagram'),true);

  const after = snapshot('snapshot:two','hash:two');
  analysis = markAgentAnalysisStale(analysis,after,[],before);
  assert.equal(analysis.diagrams[0].stale,true);
  assert.match(analysis.diagrams[0].staleReasons[0],/source changed/i);

  analysis = validateAndMergeAgentAnalysis({
    snapshot:after, rules:[], current:analysis,
    update:update(after,{diagrams:[diagram()]}), expected:expected(after),
  });
  assert.equal(analysis.diagrams[0].stale,false);
  const removed = validateAndMergeAgentAnalysis({
    snapshot:after, rules:[], current:analysis,
    update:update(after,{remove:{diagrams:['diagram:checkout-flow']}}), expected:expected(after),
  });
  assert.deepEqual(removed.diagrams,[]);
  assert.throws(() => validateAndMergeAgentAnalysis({
    snapshot:after, rules:[], current:removed,
    update:update(after,{remove:{diagrams:['diagram:checkout-flow']}}), expected:expected(after),
  }), /unknown stored ID/);
});
