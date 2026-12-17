import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {scanRepository} from '../src/analysis/scanner.js';

import { sourcePurpose } from '../src/source-purpose.js';
import { queryWorkspace } from '../src/server/query.js';
import { buildIndex } from '../src/web/items.js';
import { structuralDiagram } from '../src/web/diagram-model.js';

test('only conventional fixture files in verification directories are support code', () => {
  for (const name of ['verification/fixtures.mjs','checkout/verification/fixture.tsx','app/verification/fixtures.cts'])
    assert.equal(sourcePurpose(name), 'fixtures', name);
  for (const name of ['account/verification/service.ts','sports/fixtures.ts','verification/fixtures-client.mjs'])
    assert.equal(sourcePurpose(name), 'application', name);
});

test('classifies colocated end-to-end specs as tests without hiding ordinary source', () => {
  for (const extension of ['js','jsx','mjs','cjs','ts','tsx','mts','cts']) {
    const file = 'features/checkout/verification/browser/cart.e2e.' + extension;
    assert.equal(sourcePurpose(file), 'tests', file);
  }
  assert.equal(sourcePurpose('features/checkout/e2e-client.ts'), 'application');
  assert.equal(sourcePurpose('features/checkout/cart.ts'), 'application');
});

test('an offline review cycle stays out of application views until production imports its helper', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-offline-review-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const folder = path.join(root,'modules/demo/verification');
  await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'review-driver.mjs'),'export * from "./privacy.mjs";');
  await writeFile(path.join(folder,'privacy.mjs'),'export const review = () => import("./review-driver.mjs");');
  const state = {snapshot:await scanRepository(root),agentAnalysis:{groups:[],roles:[],relationships:[],assessments:[]},rules:[]};
  const edges = purpose => queryWorkspace(state,{collection:'edges',purpose}).items;
  assert.equal(edges('application').length,0);
  assert.equal(edges('tests').length,2);
  assert.equal(state.snapshot.edges.length,2);
  const diagram = support => structuralDiagram('component',state,buildIndex(state.snapshot),null,support);
  assert.equal(diagram(false).edges.length,0);
  assert.equal(diagram(true).edges.length,2);

  await writeFile(path.join(root,'app.mjs'),'import "./modules/demo/verification/privacy.mjs";');
  state.snapshot = await scanRepository(root,{previousSnapshot:state.snapshot});
  assert.deepEqual(edges('application').map(e => e.sourcePath).sort(),['app.mjs','modules/demo/verification/privacy.mjs']);
});

test('verification drivers and checks stay out of the application dependency view', () => {
  const support = [
    'modules/checkout/verification/review-driver.mjs',
    'modules/storage/verification/browser/session-runner.ts',
    'modules/demo/verification/checks/privacy.mjs',
  ];
  for (const file of support) assert.equal(sourcePurpose(file), 'tests', file);
  for (const file of [
    'src/privacy.mjs',
    'account/verification/service.ts',
    'modules/demo/verification/privacy.mjs',
    'modules/demo/browser/session-runner.ts',
    'src/review-driver.mjs',
  ]) assert.equal(sourcePurpose(file), 'application', file);

  const files = ['src/app.mjs','src/storage.mjs',...support].map((path, index) => ({
    id:'file:' + index, path, supported:true, componentId:'component:' + path.split('/')[1], symbols:[], exports:[],
  }));
  const byPath = new Map(files.map(file => [file.path,file]));
  const edge = (id, from, to) => ({
    id, sourceId:byPath.get(from).id, targetId:byPath.get(to).id, from, to,
    kind:'import', moduleLoad:'runtime', resolution:'internal', specifier:'./' + to.split('/').at(-1), line:1,
  });
  const snapshot = {name:'verification-fixture',files, packages:[], components:[...new Set(files.map(file => file.componentId))].map(id => ({
    id, path:id.slice('component:'.length), name:id.slice('component:'.length),
    fileIds:files.filter(file => file.componentId === id).map(file => file.id),
  })), edges:[
    edge('production','src/app.mjs','src/storage.mjs'),
    edge('support-a',support[0],support[1]),
    edge('support-b',support[1],support[0]),
  ]};
  const state = {snapshot,agentAnalysis:{groups:[],roles:[],relationships:[],assessments:[]},rules:[]};
  assert.deepEqual(queryWorkspace(state,{collection:'edges',purpose:'application'}).items.map(item => item.id), ['production']);
  assert.deepEqual(queryWorkspace(state,{collection:'edges',purpose:'tests'}).items.map(item => item.id), ['support-a','support-b']);
  const diagram = structuralDiagram('component',state,buildIndex(snapshot),null,false);
  assert.deepEqual(diagram.edges.flatMap(route => route.refs.map(ref => ref.id)), ['production']);
  const complete = structuralDiagram('component',state,buildIndex(snapshot),null,true);
  assert.deepEqual(new Set(complete.edges.flatMap(route => route.refs.map(ref => ref.id))),
    new Set(['production','support-a','support-b']));
});
