import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {createWorkspace} from '../src/server/workspace.js';
import {sourceDiagrams} from '../src/server/source-diagrams.js';
import {diagramChanges} from '../src/design/diagram-prompt.js';
import {verifyDiagramFacts} from '../src/server/diagram-fact-check.js';

const editable = (diagram,filePath) => ({
  format:'cthru-diagram',schemaVersion:1,id:'design:test',name:'Test',revision:1,
  repository:{id:'repository:test',name:'test',snapshotRevision:'old',stateRevision:'state:old'},
  objective:'',preserve:'',
  existing:{...diagram,origin:'source',sourcePath:filePath,
    nodes:diagram.nodes.map(item => ({...item,evidence:(item.evidence ?? []).map(ref =>
      ({path:filePath,startLine:ref.startLine,endLine:ref.endLine}))})),
    edges:diagram.edges.map(item => ({...item,evidence:(item.evidence ?? []).map(ref =>
      ({path:filePath,startLine:ref.startLine,endLine:ref.endLine}))}))},
  intended:{nodes:diagram.nodes.map(({evidence:_,...item}) => structuredClone(item)),
    edges:diagram.edges.map(({evidence:_,...item}) => structuredClone(item))},
});

async function fixture(t,name,text) {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-fact-check-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const subject = path.join(root,'subject');
  const workspace = createWorkspace(path.join(root,'workspace'));
  await mkdir(subject);
  const source = path.join(subject,name);
  await writeFile(source,text);
  await workspace.scan(subject);
  return {workspace,subject,source,path:name};
}

test('class changes match only after the intended inheritance exists and report preserved drift',async t => {
  const initial = 'class Base {}\nclass Checkout extends Base {}\n';
  const current = 'class Base {}\nclass OrderService {}\nclass Checkout extends OrderService {}\n';
  const setup = await fixture(t,'model.ts',initial);
  const first = setup.workspace.state();
  const file = first.snapshot.files.find(item => item.path === setup.path);
  const [diagram] = (await sourceDiagrams(first.snapshot,{kind:'class',fileId:file.id})).diagrams;
  const doc = editable(diagram,setup.path);
  const checkout = doc.intended.nodes.find(item => item.label === 'Checkout');
  const service = {id:'planned:order-service',kind:'class',label:'OrderService',detail:'',members:[]};
  doc.intended.nodes.push(service);
  doc.intended.edges[0].target = service.id;
  const changes = diagramChanges(doc);

  let report = await verifyDiagramFacts(doc,first,changes);
  assert.deepEqual(report.filter(item => item.action !== 'preserve').map(item => item.status),
    ['outstanding','outstanding']);

  await writeFile(setup.source,current);
  await setup.workspace.scan(setup.subject);
  const state = setup.workspace.state();
  report = await verifyDiagramFacts(doc,state,changes);
  assert.deepEqual(report.filter(item => item.action !== 'preserve').map(item => item.status),
    ['matched','matched']);
  assert.ok(report.some(item => item.id === checkout.id && item.action === 'preserve' && item.status === 'matched'));
  assert.ok(report.every(item => item.evidence.every(ref => ref.path === 'model.ts')));

  await writeFile(setup.source,'class OrderService {}\nclass Checkout extends OrderService {}\n');
  await setup.workspace.scan(setup.subject);
  report = await verifyDiagramFacts(doc,setup.workspace.state(),changes);
  assert.ok(report.some(item => item.action === 'preserve' && item.status === 'conflicting' && /missing/.test(item.reason)));
});

test('a structural match does not certify a changed responsibility',async t => {
  const setup = await fixture(t,'model.ts','class Checkout {}\n');
  const state = setup.workspace.state();
  const file = state.snapshot.files.find(item => item.path === setup.path);
  const [diagram] = (await sourceDiagrams(state.snapshot,{kind:'class',fileId:file.id})).diagrams;
  const doc = editable(diagram,setup.path);
  doc.intended.nodes[0].detail = 'Validates and submits an order.';
  const [result] = await verifyDiagramFacts(doc,state,diagramChanges(doc));
  assert.equal(result.status,'partial');
  assert.match(result.reason,/responsibility/);
});

test('stable positional IDs cannot hide renamed declarations or missing intended members',async t => {
  const setup = await fixture(t,'model.ts','class Checkout { save() {} }\n');
  let state = setup.workspace.state();
  const file = state.snapshot.files.find(item => item.path === setup.path);
  const [diagram] = (await sourceDiagrams(state.snapshot,{kind:'class',fileId:file.id})).diagrams;

  const renamed = editable(diagram,setup.path);
  renamed.intended.nodes[0].label = 'Orders';
  let [result] = await verifyDiagramFacts(renamed,state,diagramChanges(renamed));
  assert.equal(result.status,'outstanding');

  const member = editable(diagram,setup.path);
  member.intended.nodes[0].members.push('+ submit()');
  await writeFile(setup.source,'class Checkout { save() {} helper() {} }\n');
  await setup.workspace.scan(setup.subject);
  state = setup.workspace.state();
  [result] = await verifyDiagramFacts(member,state,diagramChanges(member));
  assert.equal(result.status,'outstanding');

  await writeFile(setup.source,'class Checkout { save() {} helper() {} submit() {} }\n');
  await setup.workspace.scan(setup.subject);
  [result] = await verifyDiagramFacts(member,setup.workspace.state(),diagramChanges(member));
  assert.equal(result.status,'matched');
});

test('removing a member does not prove that its class or its inheritance was removed',async t => {
  const setup = await fixture(t,'model.ts','class Base {}\nclass Checkout extends Base { save() {} }');
  const first = setup.workspace.state();
  const file = first.snapshot.files.find(entry => entry.path === setup.path);
  const [diagram] = (await sourceDiagrams(first.snapshot,{kind:'class',fileId:file.id})).diagrams;
  const doc = editable(diagram,setup.path);
  doc.intended.nodes.pop();
  doc.intended.edges = [];
  await writeFile(setup.source,'class Base {}\nclass Checkout extends Base {}');
  await setup.workspace.scan(setup.subject);
  const rows = await verifyDiagramFacts(doc,setup.workspace.state(),diagramChanges(doc));
  assert.deepEqual(rows.filter(row => row.action !== 'preserve').map(row => row.status),['outstanding','outstanding']);
});

test('a redirected relationship conflicts while its old and new routes both remain',async t => {
  const initial = 'interface Base {}\ninterface Checkout extends Base {}\n';
  const setup = await fixture(t,'model.ts',initial);
  let state = setup.workspace.state();
  const file = state.snapshot.files.find(item => item.path === setup.path);
  const [diagram] = (await sourceDiagrams(state.snapshot,{kind:'class',fileId:file.id})).diagrams;
  const doc = editable(diagram,setup.path);
  const service = {id:'planned:service',kind:'interface',label:'OrderService',detail:'',members:[]};
  doc.intended.nodes.push(service);
  doc.intended.edges[0].target = service.id;
  const changes = diagramChanges(doc);
  await writeFile(setup.source,
    'interface Base {}\ninterface OrderService {}\ninterface Checkout extends Base, OrderService {}\n');
  await setup.workspace.scan(setup.subject);
  const result = (await verifyDiagramFacts(doc,setup.workspace.state(),changes))
    .find(item => item.id === doc.existing.edges[0].id);
  assert.equal(result.status,'conflicting');
  assert.match(result.reason,/original relationship/);
});

test('a missing activity cannot be replaced by another function or verified through truncated extraction',async t => {
  const setup = await fixture(t,'flow.ts','function run() { oldStep(); }\nfunction keep() { work(); }\n');
  let state = setup.workspace.state();
  const file = state.snapshot.files.find(item => item.path === setup.path);
  const diagrams = (await sourceDiagrams(state.snapshot,{kind:'activity',fileId:file.id})).diagrams;
  const original = diagrams.find(item => item.title === 'Activity · run');
  const doc = editable(original,setup.path);
  doc.intended.nodes = doc.intended.nodes.filter(item => !/oldStep/.test(item.label));
  doc.intended.edges = [];
  const changes = diagramChanges(doc);

  await writeFile(setup.source,'function keep() { work(); }\n');
  await setup.workspace.scan(setup.subject);
  let result = (await verifyDiagramFacts(doc,setup.workspace.state(),changes))[0];
  assert.equal(result.status,'review');
  assert.match(result.reason,/cannot be identified/);

  const many = Array.from({length:190},(_,index) => `step${index}();`).join('\n');
  await writeFile(setup.source,`function run() {\n${many}\n}\n`);
  await setup.workspace.scan(setup.subject);
  result = (await verifyDiagramFacts(doc,setup.workspace.state(),changes))[0];
  assert.equal(result.status,'review');
  assert.match(result.reason,/incomplete/);
});

test('Prisma additions can be confirmed from one explicit schema',async t => {
  const setup = await fixture(t,'schema.prisma','model User {\n id Int @id\n}\n');
  let state = setup.workspace.state();
  const file = state.snapshot.files.find(item => item.path === setup.path);
  const [diagram] = (await sourceDiagrams(state.snapshot,{kind:'entity',fileId:file.id})).diagrams;
  const doc = editable(diagram,setup.path);
  doc.intended.nodes.push({id:'planned:order',kind:'entity',label:'Order',detail:'',members:['id: Int [PK]']});
  const changes = diagramChanges(doc);
  await writeFile(setup.source,'model User {\n id Int @id\n}\nmodel Order {\n id Int @id\n}\n');
  await setup.workspace.scan(setup.subject);
  state = setup.workspace.state();
  const result = (await verifyDiagramFacts(doc,state,changes)).find(item => item.id === 'planned:order');
  assert.equal(result.status,'matched');
  assert.equal(result.evidence[0].path,'schema.prisma');
});

test('behavioral, agent and missing-source requirements stay open for investigation',async () => {
  const doc = {
    existing:{id:'diagram:workflow',kind:'sequence',origin:'agent',nodes:[],edges:[]},
    intended:{nodes:[{id:'user',kind:'participant',label:'User',detail:'',members:[]}],edges:[]},
  };
  const changes = [{id:'user',type:'node',action:'added',summary:'Add User'}];
  const [unsupported] = await verifyDiagramFacts(doc,{snapshot:{files:[]}},changes);
  assert.equal(unsupported.status,'review');
  assert.match(unsupported.reason,/coding agent/);

  const [unchanged] = await verifyDiagramFacts({...doc,intended:{nodes:[],edges:[]}},
    {snapshot:{files:[]}},[]);
  assert.equal(unchanged.status,'review');
  assert.equal(unchanged.action,'preserve');

  doc.existing = {...doc.existing,id:'diagram:class:missing:file',kind:'class',origin:'source',sourcePath:'gone.ts'};
  const [missing] = await verifyDiagramFacts(doc,{snapshot:{files:[]}},changes);
  assert.equal(missing.status,'review');
  assert.match(missing.reason,/missing/);
});
