import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {runDesignCli} from '../src/design-cli.js';
import {diagramDesignText, newDiagramDesign} from '../src/design/diagram-document.js';
import {diagramRepository} from '../src/server/design-context.js';
import {preparePotetoContext} from '../src/server/poteto-program.js';
import {buildIndex} from '../src/web/items.js';
import {importLabel, isolateImport, structuralDiagram} from '../src/web/diagram-model.js';

async function writeInitialCheckout(root) {
  await Promise.all(['checkout','storage'].map(folder => mkdir(path.join(root,folder),{recursive:true})));
  await writeFile(path.join(root,'package.json'),JSON.stringify({name:'checkout-flow',private:true,type:'module'}));
  await writeFile(path.join(root,'checkout/index.js'),[
    "import {submitOrder} from '../storage/index.js';",
    "import {readReceipt} from '../storage/index.js';",
    'export {submitOrder,readReceipt};',
  ].join('\n'));
  await writeFile(path.join(root,'storage/index.js'),[
    'export const submitOrder = order => order;',
    'export const readReceipt = id => ({id});',
  ].join('\n'));
}

async function saveSelectiveRedirect(root,file) {
  const state = await preparePotetoContext('design',root);
  state.stateRevision = 'state:baseline';
  const idx = buildIndex(state.snapshot);
  let observed = structuralDiagram('component',state,idx,null);
  const route = observed.edges.find(edge => {
    const source = observed.nodes.find(node => node.id === edge.source)?.path;
    const target = observed.nodes.find(node => node.id === edge.target)?.path;
    return source === 'checkout' && target === 'storage';
  });
  assert.equal(route?.refs.length,2,'the scanner keeps the two imports independently selectable');
  const submit = route.refs.find(ref => importLabel(ref).includes('submitOrder'));
  assert.ok(submit,'the order-submission reference is available for selective editing');
  observed = isolateImport(observed,route,submit);

  const doc = newDiagramDesign(observed,state,await diagramRepository(state));
  const checkout = doc.intended.nodes.find(node => node.path === 'checkout');
  const storage = doc.intended.nodes.find(node => node.path === 'storage');
  const service = {
    id:'planned:order-service', kind:'component', label:'Order Service', path:'order-service', members:[],
    detail:'',
  };
  doc.name = 'Selective order routing';
  doc.objective = 'Route order submissions through Order Service.';
  doc.preserve = 'Keep receipt retrieval direct from Checkout to Storage.';
  doc.intended.nodes.push(service);
  doc.intended.edges.find(edge => edge.id === submit.id).target = service.id;
  doc.intended.edges.push({
    id:'planned:service-storage', kind:'import', label:'submitOrder', detail:'',
    source:service.id, target:storage.id,
  });
  assert.ok(checkout && storage);
  await writeFile(file,diagramDesignText(doc));
  return doc;
}

async function implementDesign(root,{driftReceipt = false} = {}) {
  await mkdir(path.join(root,'order-service'),{recursive:true});
  await writeFile(path.join(root,'checkout/index.js'),[
    "import {submitOrder} from '../order-service/index.js';",
    driftReceipt
      ? "import {readReceipt} from '../order-service/index.js';"
      : "import {readReceipt} from '../storage/index.js';",
    'export {submitOrder,readReceipt};',
  ].join('\n'));
  await writeFile(path.join(root,'order-service/index.js'),[
    "import {submitOrder} from '../storage/index.js';",
    ...(driftReceipt ? ["import {readReceipt} from '../storage/index.js';"] : []),
    `export {submitOrder${driftReceipt ? ',readReceipt' : ''}};`,
  ].join('\n'));
}

test('saved no-key diagram CLI verifies a selective Checkout redirect and reports receipt drift', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(),'cthru-diagram-review-'));
  t.after(() => rm(base,{recursive:true,force:true}));
  const repo = path.join(base,'shop'), wrongRepo = path.join(base,'unrelated');
  const designFile = path.join(base,'order-service.diagram.cthru.json');
  await mkdir(repo);
  await writeInitialCheckout(repo);
  const saved = await saveSelectiveRedirect(repo,designFile);
  const savedText = await readFile(designFile,'utf8');
  const cli = (command,...args) => runDesignCli([command,designFile,'--repo',repo,...args]);

  const before = await cli('diff');
  assert.deepEqual(before.differences.map(change => [change.type,change.action]),[
    ['node','added'], ['edge','moved'], ['edge','added'],
  ]);
  assert.ok(before.rows.filter(row => row.action !== 'preserve').every(row => row.status !== 'matched'),
    'an intended diagram is not claimed as implemented before source changes');
  assert.equal(before.rows.find(row => row.action === 'preserve')?.status,'matched');
  const request = await cli('prompt','--purpose','implementation','--text');
  assert.match(request,/Keep receipt retrieval direct from Checkout to Storage/);
  assert.match(request,/Do not redirect every underlying reference/);

  await mkdir(wrongRepo);
  await writeFile(path.join(wrongRepo,'package.json'),JSON.stringify({name:'different-product',type:'module'}));
  await writeFile(path.join(wrongRepo,'index.js'),'export const unrelated = true;\n');
  await assert.rejects(
    runDesignCli(['verify',designFile,'--repo',wrongRepo]),
    error => error.code === 'DIAGRAM_REPOSITORY_MISMATCH',
  );
  assert.equal(await readFile(designFile,'utf8'),savedText,'a rejected checkout cannot alter the saved draft');

  await implementDesign(repo);
  const implemented = await cli('verify');
  assert.notEqual(implemented.snapshotRevision,saved.repository.snapshotRevision,
    'verification records that it checked newer source than the saved baseline');
  assert.ok(implemented.rows.every(row => row.status === 'matched'),
    implemented.rows.map(row => `${row.id}: ${row.status} — ${row.reason}`).join('\n'));
  const staleRequest = await cli('prompt','--purpose','implementation','--text');
  assert.match(staleRequest,/differs from the current snapshot/);
  assert.match(staleRequest,/Structural agreement alone does not prove behavioral correctness/);

  await implementDesign(repo,{driftReceipt:true});
  const drift = await cli('verify');
  const receipt = drift.rows.find(row => row.action === 'preserve');
  assert.equal(receipt?.status,'conflicting');
  assert.match(receipt.reason,/no longer reaches the preserved destination/);
  assert.ok(drift.rows.filter(row => row.action !== 'preserve').every(row => row.status === 'matched'),
    'receipt drift does not make the completed order redirect look unfinished');
  const followUp = await cli('prompt','--purpose','follow-up','--text');
  assert.match(followUp,/\[conflicting\].*readReceipt/i);
  assert.doesNotMatch(followUp,/\[matched\]/i,'completed work is excluded from the follow-up task list');
  assert.match(followUp,/Structural matches do not prove behavior/);
});
