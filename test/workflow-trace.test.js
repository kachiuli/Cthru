import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowChoices } from '../src/web/workflow-trace.js';
import { buildIndex } from '../src/web/items.js';
import { projectGraph } from '../src/web/graph.js';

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
