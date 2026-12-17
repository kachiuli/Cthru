import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { createWorkspace } from '../src/server/workspace.js';
import { compactBrowserState } from '../src/server/browser-state.js';
import { sourceDiagrams } from '../src/server/source-diagrams.js';
import { evaluateRule, parseRule } from '../src/server/rules.js';
import { diagramSource } from '../src/diagram-sources.js';
import { buildIndex } from '../src/web/items.js';
import {
  structuralDiagram, investigatedDiagrams, selectedFiles, diagramPages,
} from '../src/web/diagram-model.js';

test('a scanned project keeps diagram candidates across restart and refuses to diagram modified source',async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-diagram-repo-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = path.join(root,'store');
  await mkdir(project);
  const source = path.join(project,'checkout.ts');
  await writeFile(source, [
    'import { put } from "./storage.js";',
    'import type { Order } from "./storage.js";',
    'export class Checkout {',
    '  save(order:Order) { return put(order); }',
    '}',
  ].join('\n'));
  await writeFile(path.join(project,'storage.ts'),'export type Order = {id:string}; export const put = order => order.id;');
  await writeFile(path.join(project,'orders.prisma'),'model Order {\n  id Int @id\n}\n');
  const base = path.join(root,'workspace');
  await createWorkspace(base).scan(project);
  const repo = createWorkspace(base);
  await repo.initialize(project);
  const state = repo.state();
  const {snapshot} = state;
  const view = compactBrowserState(state);
  const file = view.snapshot.files.find(f => f.path === 'checkout.ts');
  assert.ok(diagramSource('class',file));
  assert.ok(diagramSource('activity',file));
  assert.equal(snapshot.coverage.reusedParsedFiles,2);
  const idx = buildIndex(view.snapshot, view.agentAnalysis);
  const model = structuralDiagram('component',view,idx,selectedFiles(idx.getAny(file.id),idx));
  assert.deepEqual(model.edges.map(edge => edge.kind).sort(), ['import','type']);
  assert.equal(investigatedDiagrams('sequence',view.agentAnalysis,idx).diagrams.length,0);
  const {diagrams} = await sourceDiagrams(snapshot,{kind:'class',fileId:file.id});
  assert.equal(diagrams[0].nodes[0].label,'Checkout');
  const method = snapshot.files.find(f => f.id === file.id).symbols.find(s => s.name === 'save');
  const flow = await sourceDiagrams(snapshot,{kind:'activity',fileId:file.id,symbolId:method.id});
  assert.equal(flow.diagrams.length,1);
  assert.ok(flow.diagrams[0].nodes.every(n => n.refId === method.id));
  const schema = snapshot.files.find(f => f.path === 'orders.prisma');
  assert.equal((await sourceDiagrams(snapshot,{kind:'entity',fileId:schema.id})).diagrams[0].nodes[0].label,'Order');
  await assert.rejects(sourceDiagrams(snapshot,{kind:'entity',fileId:'../unknown'}),/available source/);
  await writeFile(source,'export class Other {}');
  await assert.rejects(sourceDiagrams(snapshot,{kind:'class',fileId:file.id}),/changed/);
});

test('a direct type-only import rules out projections while its literal union is current', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-state-import-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = path.join(root,'project');
  await mkdir(project);
  const types = path.join(project,'states.ts');
  await writeFile(types,'export type Mode = "a" | "b" | "done";');
  await writeFile(path.join(project,'demo.ts'), `
    import type {Mode, Mode as Phase} from "./states.ts";
    function view(phase: Mode) {switch (phase) {case "a": return "list"; case "b": return "card";}}
    function next(phase: Phase) {switch (phase) {case "b": return "done";}}
  `);
  const {snapshot} = await createWorkspace(path.join(root,'analysis')).scan(project);
  const read = () => sourceDiagrams(snapshot,{kind:'state',fileId:'file:demo.ts'});
  const {diagrams} = await read();
  assert.equal(diagrams.length,1);
  assert.match(diagrams[0].title,/next/);
  assert.equal(diagrams[0].edges[0].label,'transitions to');
  assert.deepEqual(diagrams[0].edges[0].evidence.map(e => e.fileId), ['file:demo.ts','file:states.ts']);
  await writeFile(types,'export type Mode = string;');
  const stale = await read();
  assert.equal(stale.diagrams.length,2);
  assert.ok(stale.diagrams.every(d => d.edges.every(e => e.label === 'may transition to')));
});

test('application diagrams omit colocated e2e and fixture imports without changing scan or rule scope', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-diagram-e2e-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = path.join(root,'project');
  const browser = path.join(project,'features','checkout','verification','browser');
  await mkdir(browser,{recursive:true});
  for (const name of ['fixtures.mjs','service.ts'])
    await writeFile(path.join(browser,'..',name),'import "../cart.js";');
  await writeFile(path.join(project,'features','checkout','cart.ts'),'export const cart = () => [];\n');
  await writeFile(path.join(browser,'cart.e2e.ts'),[
    'import { test } from "@playwright/test";',
    'import { cart } from "../../cart";',
    'test("empty", () => { cart(); });',
  ].join('\n'));

  const workspace = createWorkspace(path.join(root,'workspace'));
  const {snapshot} = await workspace.scan(project);
  const cart = snapshot.files.find(file => file.path === 'features/checkout/cart.ts');
  const e2e = snapshot.files.find(file => file.path === 'features/checkout/verification/browser/cart.e2e.ts');
  const testEdge = snapshot.edges.find(edge => edge.sourceId === e2e.id && edge.targetId === cart.id);
  assert.ok(testEdge,'the scanner retains the e2e import');
  const fixtureEdge = snapshot.edges.find(edge => edge.from.endsWith('verification/fixtures.mjs'));
  const serviceEdge = snapshot.edges.find(edge => edge.from.endsWith('verification/service.ts'));
  assert.equal(fixtureEdge.targetId,cart.id);
  assert.equal(serviceEdge.targetId,cart.id);

  const rule = parseRule(`
id: checkout-sources
title: Govern checkout sources
requirement: Checkout sources remain in rule scope.
categories: [Codebase]
scope:
  include: [features/checkout/**]
rationale: Presentation filters must not change governed files.
`);
  const evaluation = evaluateRule(snapshot,rule);
  assert.deepEqual(new Set(evaluation.included),new Set([cart.id,e2e.id,fixtureEdge.sourceId,serviceEdge.sourceId]));

  const idx = buildIndex(snapshot);
  const scope = new Set(evaluation.included);
  const application = structuralDiagram('component',{snapshot},idx,scope);
  assert.ok(application.nodes.some(node => node.path === cart.path));
  assert.ok(!application.edges.some(edge => edge.refs.includes(testEdge)));
  assert.ok(!application.edges.some(edge => edge.refs.includes(fixtureEdge)));
  assert.ok(application.edges.some(edge => edge.refs.includes(serviceEdge)));

  const withSupport = structuralDiagram('component',{snapshot},idx,scope,true);
  assert.ok(withSupport.edges.some(edge => edge.refs.includes(testEdge)));
  assert.ok(withSupport.edges.some(edge => edge.refs.includes(fixtureEdge)));
  assert.equal(snapshot.edges.find(edge => edge.id === testEdge.id),testEdge);
  assert.deepEqual(evaluateRule(snapshot,rule).included, evaluation.included);
});

test('an eligible source with no bounded diagram explains the extraction gap', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-diagram-empty-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = path.join(root,'project');
  await mkdir(project);
  await writeFile(path.join(project,'package.json'),JSON.stringify({name:'diagram-empty',type:'module'}));
  await writeFile(path.join(project,'crowded.ts'),
    Array.from({length:81},(_,index) => `export class Model${index} {}`).join('\n'));
  const workspace = createWorkspace(path.join(root,'workspace'));
  const {snapshot} = await workspace.scan(project);
  const file = snapshot.files.find(entry => entry.path === 'crowded.ts');

  assert.ok(diagramSource('class',file));
  const result = await sourceDiagrams(snapshot,{kind:'class',fileId:file.id});
  assert.deepEqual(result.diagrams,[]);
  assert.match(result.notice,/could not draw a UML class diagram/i);
  assert.match(result.notice,/source was read/i);
});

test('state source eligibility excludes dispatch-only switches and keeps assignments', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-state-eligibility-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = path.join(root,'project');
  await mkdir(project);
  await writeFile(path.join(project,'render.ts'), `
    export function render(value: string) {
      switch (value) {
        case "A": log(value); break;
        case "B": log("b"); break;
      }
    }`);
  await writeFile(path.join(project,'transition.ts'), `
    export function next(state: "open" | "closed") {
      switch (state) {
        case "open": state = "closed"; break;
        case "closed": state = "open"; break;
      }
    }`);
  await writeFile(path.join(project,'theme.ts'), `
    type State = 'night' | 'day';
    type Theme = 'night' | 'light';
    function theme(state: State): Theme {
      switch (state) {
        case 'night': return 'night';
        case 'day': return 'light';
      }
    }`);
  await writeFile(path.join(project,'next.ts'), `
    function next(state: 'night' | 'day') {
      switch (state) { case 'night': return 'day'; }
    }`);

  const {snapshot} = await createWorkspace(path.join(root,'workspace')).scan(project);
  const render = snapshot.files.find(file => file.path === 'render.ts');
  const transition = snapshot.files.find(file => file.path === 'transition.ts');
  assert.equal(diagramSource('state',render), false);
  assert.deepEqual(snapshot.files.filter(f => diagramSource('state',f)).map(f=>f.path).sort(),
    ['next.ts','transition.ts']);
  assert.equal(diagramSource('state',transition), true);
  assert.equal((await sourceDiagrams(snapshot,{kind:'state',fileId:transition.id})).diagrams.length, 1);
});

test('a scanned event handler can be selected for its activity diagram', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-handler-diagram-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = path.join(root,'project');
  await mkdir(project);
  await writeFile(path.join(project,'attach.ts'), `
    res.on("aborted", () => {
      if (ready) finish();
      else cancel();
    });`);

  const {snapshot} = await createWorkspace(path.join(root,'workspace')).scan(project);
  const file = snapshot.files.find(entry => entry.path === 'attach.ts');
  const handler = file.symbols.find(symbol => symbol.kind === 'handler');
  assert.ok(handler);
  assert.equal(diagramSource('activity',file), true);
  const compact = compactBrowserState({snapshot,agentAnalysis:{},rules:[]});
  const idx = buildIndex(compact.snapshot);
  assert.equal(idx.getAny(handler.id),undefined);
  const [selected] = idx.addSymbols(file.id,[handler]);
  assert.deepEqual([...selectedFiles(selected,idx)],[file.id],
    'opening a handler after the overview loads still scopes diagrams to its file');
  const {diagrams} = await sourceDiagrams(snapshot,{
    kind:'activity',
    fileId:file.id,
    symbolId:handler.id,
  });
  assert.equal(diagrams.length, 1);
  assert.equal(diagrams[0].title, 'Activity · on aborted handler');
  assert.ok(diagrams[0].nodes.some(node => node.kind === 'decision'));
});

test('a same-line initializer cannot supply another callback’s activity diagram', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-compact-handlers-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = path.join(root,'project');
  await mkdir(project);
  await writeFile(path.join(project,'attach.ts'),
    'const save = () => wrong(); res.on("done", () => { if (ready) finish(); });');
  const {snapshot} = await createWorkspace(path.join(root,'workspace')).scan(project);
  const file = snapshot.files[0];
  const handler = file.symbols.find(symbol => symbol.kind === 'handler');
  const query = {kind:'activity',fileId:file.id};
  const selected = await sourceDiagrams(snapshot,{...query,symbolId:handler.id});
  assert.ok(selected.diagrams[0].nodes.some(node => node.kind === 'decision'));
  assert.equal((await sourceDiagrams(snapshot,query)).diagrams.length,2);
});

test('data returns reverse the data arrow only and a sequence follows a saved order', () => {
  const idx = {getAny:id => ({title:id, record:{}})};
  const step = {id:'save',type:'call',basis:'inferred',operation:'Save',sourceId:'shop',targetId:'service',
    evidence:[{fileId:'a',startLine:1,endLine:1}],inputs:['Order'],outputs:['Receipt']};
  const write = {...step,id:'write',sourceId:'service',targetId:'db',type:'data-access'};
  const analysis = {relationships:[write,step,{...step,id:'old',stale:true},{...step,id:'expectation',targetId:null}]};
  const flow = investigatedDiagrams('data-flow',analysis,idx);
  assert.deepEqual(flow.diagrams[0].edges.map(e=>[e.source,e.target,e.label]),[
    ['service','db','Order'],['shop','service','Order'],['service','shop','Receipt'],
  ]);
  assert.equal(step.sourceId,'shop');
  const saved = {id:'checkout',title:'Checkout',steps:[{id:'save',status:'current'},{id:'write',status:'current'}],gaps:[]};
  const sequence = () => investigatedDiagrams('sequence',analysis,idx,null,[saved]);
  assert.deepEqual(sequence().diagrams[0].edges.map(edge => edge.id),['save','write']);
  saved.steps[1].status='missing';
  assert.ok(!sequence().diagrams.some(d => d.id === 'checkout'));
  assert.ok(sequence().notices.some(n => n.includes('Checkout')));
});

test('every paged connection retains both ends, including repeated participants and disconnected nodes', () => {
  const nodes = Array.from({length:61},(_,i) => ({id:String(i)}));
  const edges = nodes.slice(1,60).map(({id}) => ({source:'0',target:id,id:'link-' + id}));
  const pages = diagramPages({nodes,edges,kind:'sequence'});
  assert.deepEqual(pages.flatMap(p=>p.edges),edges);
  assert.deepEqual(new Set(pages.flatMap(p=>p.nodes)),new Set(nodes));
  for (const page of pages) {
    assert.ok(page.nodes.length <= 6);
    const ids = new Set(page.nodes.map(n=>n.id));
    assert.ok(page.edges.every(e => ids.has(e.source) && ids.has(e.target)));
  }
});
