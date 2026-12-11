import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowChoices, workflowStarts } from '../src/web/workflow-trace.js';
import { buildIndex } from '../src/web/items.js';
import { edgeCanvasLabel, projectGraph } from '../src/web/graph.js';

test('a workflow offers exact outgoing steps with evidence and stops at a gap or a visited step', () => {
  const http = { id:'http', type:'api', sourceId:'client', targetId:'handler', evidence:[{}], basis:'documented' };
  const load = { ...http, id:'load', type:'data-access', sourceId:'handler', targetId:'store' };
  const other = { ...load, id:'other', sourceId:'other-handler' };
  const imports = { ...load, id:'import', type:'import' };
  const records = [http, load, other, imports];
  assert.deepEqual(workflowChoices(records, []).choices, [http, load, other]);
  assert.deepEqual(workflowChoices(records, [http]).choices, [load]);
  assert.match(workflowChoices(records, [http, load]).reason, /No further/);
  assert.match(workflowChoices(records, [{...http, contractSides:{source:{summary:'Client expects orders'}}}]).reason, /receiving side/);
  for (const patch of [{stale:true}, {evidence:[]}, {targetId:null}, {basis:'unresolved'}])
    assert.equal(workflowChoices(records, [{...http, ...patch}]).choices.length, 0);
  assert.deepEqual(workflowChoices([...records, http], [load, {...http, targetId:'client'}]).choices, []);
});

test('the opening map can reveal every supporting area and rule scopes bypass the overview filter', () => {
  const files = ['src/web/view.js','src/server/service.js','examples/shop/index.js','scripts/build.js','test/check.js']
    .map(path => ({id:'file:'+path,path, supported:true, symbols:[], exports:[]}));
  const snapshot = { name:'map', files, components:[], packages:[], edges:[
    {id:'edge:test',sourceId:files[4].id,targetId:files[1].id,kind:'import',specifier:'../src/server/service.js',resolution:'internal'},
  ] };
  const idx = buildIndex(snapshot);
  const project = options => projectGraph({snapshot, idx, focus:idx.root, ...options});
  const main = project({overview:'main'}), all = project({overview:'all'});
  assert.deepEqual(main.nodes.map(node => node.title).sort(), ['server','web']);
  assert.equal(main.otherAreaCount, 3);
  assert.equal(main.edges.length, 0);
  assert.equal(all.nodes.length, 5);
  assert.equal(all.edges.length, 1);
  assert.equal(project({overview:'main',overlay:{included:[files[4].id]}}).nodes.length, 5);
});

test('receipt starts its own workflow and names the receiving function inside a projected file', () => {
  const file = (name, symbols) => ({
    id: 'file:' + name, path: name + '/' + name + '.js', supported: true, exports: [],
    symbols: symbols.map(value => ({id: 'symbol:' + value, name: value, kind: 'function'})),
  });
  const checkout = file('checkout', ['receipt', 'submit']), storage = file('storage', ['readReceipt', 'saveOrder']);
  const call = (from, to) => ({id: 'relationship:' + from, type: 'call',
    sourceId: 'symbol:' + from, targetId: 'symbol:' + to, operation: to, evidence: [{}], basis: 'inferred'});
  const read = call('receipt', 'readReceipt'), write = call('submit', 'saveOrder');
  const analysis = {relationships: [read, write]};
  const snapshot = {name: 'shop', files: [checkout, storage], edges: [], packages: [], components: []};
  const idx = buildIndex(snapshot, analysis);
  const model = projectGraph({snapshot, analysis, idx, focus: idx.getAny(checkout.id)});
  const receipt = idx.getAny(read.sourceId);
  const edge = model.edges.find(edge => edge.members.includes(read.id));
  assert.equal(edge.sourceLabel, 'receipt');
  assert.equal(edge.targetLabel, 'readReceipt in storage.js');
  assert.equal(edgeCanvasLabel(edge), 'calls readReceipt');
  assert.deepEqual(workflowStarts(analysis.relationships, receipt, idx), [read]);
  assert.deepEqual(workflowStarts(analysis.relationships, idx.getAny(checkout.id), idx), [read, write]);
  assert.deepEqual(workflowStarts(analysis.relationships, idx.getAny(storage.id), idx), []);
});

test('investigation of a bundle starts from observed routes, without pairing unrelated endpoints', () => {
  const files = ['a','b','c','d'].map(name => ({id:name, path:name+'.js', symbols:[], exports:[]}));
  const edges = [['a','b'],['c','d']].map(([sourceId,targetId]) =>
    ({id: 'edge:'+sourceId, sourceId, targetId, kind:'import', specifier:targetId+'.js'}));
  const steps = [['a','b'],['a','d']].map(([sourceId,targetId]) =>
    ({id: 'relationship:'+targetId, type:'call', sourceId, targetId, evidence:[{}], basis:'inferred'}));
  const idx = buildIndex({name:'test', files, packages:[], components:[], edges}, {relationships:steps});
  const selection = {kind:'connection',record:{origin:'extracted',members:edges.map(edge=>edge.id)}};
  assert.deepEqual(workflowStarts(steps, selection, idx), [steps[0]]);
  assert.deepEqual(workflowStarts(steps, idx.root, idx), steps);
});
