import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {scanRepository} from '../src/analysis/scanner.js';
import {diagramChanges} from '../src/design/diagram-prompt.js';
import {verifyDiagramStructure} from '../src/design/diagram-structure.js';

const node = (id,label,path) => ({id,kind:'component',label,detail:'',members:[],path});
const reference = (bindings = ['submitOrder']) => ({
  path:'checkout/index.js',line:1,specifier:'../storage/index.js',bindings,targetPath:'storage/index.js',
});

function design() {
  const checkout = node('component:checkout','Checkout','checkout');
  const storage = node('component:storage','Storage','storage');
  const submit = {id:'submit',kind:'import',label:'submitOrder',detail:'',source:checkout.id,target:storage.id,
    references:[reference()]};
  const receipt = {id:'receipt',kind:'import',label:'readReceipt',detail:'',source:checkout.id,target:storage.id,
    references:[reference(['readReceipt'])]};
  return {
    existing:{nodes:[checkout,storage],edges:[submit,receipt]},
    intended:{nodes:[checkout,node('service','Order Service','order-service'),storage],edges:[
      {...submit,target:'service',references:undefined},
      {id:'persist',kind:'import',label:'persist',detail:'',source:'service',target:storage.id},
      {...receipt,references:undefined},
    ]},
  };
}

async function project(t,checkout,service = '') {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-diagram-verify-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await Promise.all(['checkout','order-service','storage'].map(dir => mkdir(path.join(root,dir),{recursive:true})));
  await writeFile(path.join(root,'package.json'),JSON.stringify({name:'shop',private:true,type:'module'}));
  await writeFile(path.join(root,'checkout/index.js'),checkout);
  await writeFile(path.join(root,'order-service/index.js'),service || 'export const empty = true;');
  await writeFile(path.join(root,'storage/index.js'),
    'export const submitOrder = value => value;\nexport const readReceipt = id => id;\nexport const persist = value => value;\n');
  return scanRepository(root);
}

test('verifies a selected redirect, a new route and a preserved direct import', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  const results = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc));
  assert.deepEqual(results.map(row => [row.id,row.action,row.status]),[
    ['service','added','matched'],
    ['submit','moved','matched'],
    ['persist','added','matched'],
    ['receipt','preserve','matched'],
  ]);
  assert.ok(results.every(row => row.reason && Array.isArray(row.evidence)));
  assert.match(results.find(row => row.id === 'submit').evidence[0].path,/checkout\/index\.js/);
});

test('reports a reintroduced old route and lost preserved behavior as conflicts', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../storage/index.js';\nimport { submitOrder as forwardedOrder } from '../order-service/index.js';\nexport {submitOrder,forwardedOrder};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  const results = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc));
  assert.equal(results.find(row => row.id === 'submit').status,'conflicting');
  assert.match(results.find(row => row.id === 'submit').reason,/both/);
  assert.equal(results.find(row => row.id === 'receipt' && row.action === 'preserve').status,'conflicting');
});

test('does not certify a redirect while an old route has uncertain runtime behavior', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../storage/index.js';\nimport { submitOrder as forwardedOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,forwardedOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const direct = snapshot.edges.find(edge => edge.targetId === snapshot.files.find(file => file.path === 'storage/index.js').id &&
    edge.bindings?.some(binding => binding.name === 'submitOrder'));
  direct.moduleLoad = 'uncertain';
  const doc = design();
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'review');
  assert.match(result.reason,/uncertain/);
});

test('does not turn missing evidence in an incomplete scan into success', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nexport {submitOrder};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  snapshot.analysisComplete = false;
  snapshot.coverage = {...snapshot.coverage,skippedByLimit:1};
  const doc = design();
  const results = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc));
  assert.equal(results.find(row => row.id === 'receipt' && row.action === 'preserve').status,'review');
});

test('an unresolved selected import is reviewable evidence rather than a confirmed removal', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../missing/index.js';\nexport {submitOrder};\n");
  const doc = design();
  doc.intended.edges = doc.intended.edges.filter(edge => edge.id !== 'submit');
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'review');
  assert.match(result.reason,/cannot be confirmed/);
});

test('removing an old route is not blocked by the same binding at a new destination', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n");
  const doc = design();
  doc.intended.edges = doc.intended.edges.filter(edge => edge.id !== 'submit');
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'matched');
  assert.match(result.reason,/absent/);
});

test('a partly redirected combined import remains conflicting', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { cancelOrder, readReceipt } from '../storage/index.js';\nexport {submitOrder,cancelOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  doc.existing.edges.find(edge => edge.id === 'submit').references[0].bindings = ['submitOrder','cancelOrder'];
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'conflicting');
  assert.match(result.reason,/both/);
});

test('a skipped importer cannot certify removal', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../storage/index.js';\nexport {submitOrder};\n");
  const checkout = snapshot.files.find(file => file.path === 'checkout/index.js');
  checkout.analysisStatus = 'skipped-limit';
  snapshot.edges = snapshot.edges.filter(edge => edge.sourceId !== checkout.id);
  const doc = design();
  doc.intended.edges = doc.intended.edges.filter(edge => edge.id !== 'submit');
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'review');
  assert.match(result.reason,/not fully parsed/);
});

test('legacy proposed nodes without paths stay explicit review items', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  delete doc.intended.nodes.find(item => item.id === 'service').path;
  const results = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc));
  assert.equal(results.find(row => row.id === 'service').status,'review');
  assert.match(results.find(row => row.id === 'service').reason,/path/);
  assert.equal(results.find(row => row.id === 'submit').status,'review');
  assert.equal(results.find(row => row.id === 'persist').status,'review');
});

test('a truncated aggregate can only prove its saved preservation sample', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  doc.existing.edges.find(edge => edge.id === 'receipt').referenceCount = 4;
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'receipt' && row.action === 'preserve');
  assert.equal(result.status,'partial');
  assert.match(result.reason,/sample/);
});

test('a redirect cannot certify an aggregate from only its saved reference sample', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  doc.existing.edges.find(edge => edge.id === 'submit').referenceCount = 3;
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'review');
  assert.match(result.reason,/every selected source reference/);
});

test('verifies moving the importing source as well as the destination', async t => {
  const snapshot = await project(t,
    "import { readReceipt } from '../storage/index.js';\nexport {readReceipt};\n",
    "import { submitOrder } from '../storage/index.js';\nexport {submitOrder};\n");
  const doc = design();
  const submit = doc.intended.edges.find(edge => edge.id === 'submit');
  submit.source = 'service';
  submit.target = 'component:storage';
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'matched');
  assert.match(result.reason,/source.*destination/);
});

test('verifies a runtime import becoming type only', async t => {
  const snapshot = await project(t,
    "import type { submitOrder } from '../storage/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {readReceipt};\n");
  const doc = design();
  doc.intended = structuredClone(doc.existing);
  delete doc.intended.edges[0].references;
  delete doc.intended.edges[1].references;
  doc.intended.edges[0].kind = 'type';
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'matched');
  assert.match(result.reason,/structural kind/);
});

test('preservation uses an exact saved target path inside a broader area', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/other.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  // The extra file is represented in the synthetic snapshot without weakening
  // the saved reference's exact storage/index.js target.
  snapshot.files.push({...snapshot.files.find(file => file.path === 'storage/index.js'),
    id:'file:storage%2Fother.js',path:'storage/other.js'});
  const receiptEdge = snapshot.edges.find(edge => edge.specifier === '../storage/other.js');
  if (receiptEdge) {
    receiptEdge.targetId = 'file:storage%2Fother.js';
    receiptEdge.resolution = 'internal';
  }
  const doc = design();
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'receipt');
  assert.equal(result.status,'conflicting');
});

test('preservation does not treat a type-only replacement as the saved runtime route', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const receipt = snapshot.edges.find(edge => edge.bindings?.some(binding => binding.name === 'readReceipt'));
  receipt.typeOnly = true;
  receipt.moduleLoad = 'erased';
  const doc = design();
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'receipt');
  assert.equal(result.status,'conflicting');
  assert.match(result.reason,/no longer reaches/);
});

test('preservation distinguishes uncertain loads and re-exports from runtime imports', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const receipt = snapshot.edges.find(edge => edge.bindings?.some(binding => binding.name === 'readReceipt'));
  const doc = design();
  receipt.moduleLoad = 'uncertain';
  let result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'receipt');
  assert.equal(result.status,'review');
  receipt.moduleLoad = 'runtime';
  receipt.kind = 're-export';
  result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'receipt');
  assert.equal(result.status,'conflicting');
});

test('diagram conformance distinguishes process and worker entries from grouped imports', async t => {
  const launch = await project(t, `import { fork } from 'node:child_process';
    fork(new URL('../storage/index.js', import.meta.url));`);
  const background = await project(t, `import { Worker } from 'node:worker_threads';
    new Worker(new URL('../storage/index.js', import.meta.url));`);
  const dynamic = await project(t, "import('../storage/index.js');");

  const preserved = (snapshot, kind) => {
    const doc = design();
    const existing = doc.existing.edges.find(edge => edge.id === 'receipt');
    existing.kind = kind;
    existing.references[0].bindings = [];
    doc.intended.edges.find(edge => edge.id === 'receipt').kind = kind;
    return verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'receipt').status;
  };
  assert.equal(preserved(launch,'import'),'conflicting');
  assert.equal(preserved(launch,'process'),'matched');
  assert.equal(preserved(background,'process'),'conflicting');
  assert.equal(preserved(background,'worker'),'matched');
  assert.equal(preserved(dynamic,'import'),'matched'); // Live diagrams group dynamic and ordinary imports.
});

test('a structural redirect with a changed description remains partly semantic', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  doc.intended.edges.find(edge => edge.id === 'submit').detail = 'Order Service validates the order first.';
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === 'submit');
  assert.equal(result.status,'partial');
  assert.match(result.reason,/description.*review/);
});

test('an explicit proposed path takes precedence over an unrelated matching scan id', async t => {
  const snapshot = await project(t,
    "import { readReceipt } from '../storage/index.js';\nexport {readReceipt};\n");
  const doc = design();
  const proposed = doc.intended.nodes.find(item => item.id === 'service');
  proposed.id = snapshot.files.find(file => file.path === 'checkout/index.js').id;
  proposed.path = 'planned-service';
  doc.intended.edges.find(edge => edge.id === 'submit').target = proposed.id;
  doc.intended.edges.find(edge => edge.id === 'persist').source = proposed.id;
  const result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === proposed.id);
  assert.equal(result.status,'outstanding');
  assert.match(result.reason,/planned-service/);
});

test('new structural items with proposed semantics remain partial', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  doc.intended.nodes.find(item => item.id === 'service').detail = 'Validate and forward order submissions.';
  doc.intended.edges.find(item => item.id === 'persist').detail = 'Persist validated orders with retry handling.';
  const results = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc));
  assert.equal(results.find(row => row.id === 'service').status,'partial');
  assert.equal(results.find(row => row.id === 'persist').status,'partial');
});

test('preserves unchanged disconnected structural areas without adding connected-node noise', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  const standalone = node('component:audit','Audit','order-service');
  doc.existing.nodes.push(standalone);
  doc.intended.nodes.push(structuredClone(standalone));
  const results = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc));
  assert.equal(results.find(row => row.id === standalone.id).status,'matched');
  assert.equal(results.some(row => row.type === 'node' && row.action === 'preserve' && row.id === 'component:checkout'),false);
  assert.equal(results.some(row => row.type === 'node' && row.action === 'preserve' && row.id === 'component:storage'),false);
});

test('missing disconnected areas conflict only after a complete scan', async t => {
  const snapshot = await project(t,
    "import { submitOrder } from '../order-service/index.js';\nimport { readReceipt } from '../storage/index.js';\nexport {submitOrder,readReceipt};\n",
    "import { persist } from '../storage/index.js';\nexport {persist};\n");
  const doc = design();
  const standalone = node('component:audit','Audit','planned-audit');
  doc.existing.nodes.push(standalone);
  doc.intended.nodes.push(structuredClone(standalone));
  let result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === standalone.id);
  assert.equal(result.status,'conflicting');
  snapshot.analysisComplete = false;
  snapshot.coverage = {...snapshot.coverage,skippedByLimit:1};
  result = verifyDiagramStructure(doc,{snapshot},diagramChanges(doc)).find(row => row.id === standalone.id);
  assert.equal(result.status,'review');
});
