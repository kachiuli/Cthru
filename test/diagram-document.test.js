import assert from 'node:assert/strict';
import test from 'node:test';
import { diagramImplementationPrompt } from '../src/design/diagram-prompt.js';

import {
  diagramDesignText,
  newDiagramDesign,
  validateDiagramDesign,
} from '../src/design/diagram-document.js';

const view = {
  repositoryId:'repository:shop', stateRevision:'state:7',
  snapshot:{name:'shop',revision:'sha256:source',files:[
    {id:'file:checkout',path:'src/checkout.ts'},
    {id:'file:storage',path:'src/storage.ts'},
  ]},
};

const diagram = {
  id:'structure-component', kind:'component', title:'Components', basis:'extracted', stale:false,
  notes:['Arrows point to dependencies.'],
  nodes:[
    {id:'checkout',kind:'component',label:'Checkout',detail:'src/checkout',members:['Application'],
      role:{responsibility:'Accept an order.',inputs:['Order'],outputs:['Receipt'],
        evidence:[{fileId:'file:checkout',startLine:1,endLine:4}]},
      evidence:[{fileId:'file:checkout',startLine:1,endLine:4}]},
    {id:'storage',kind:'component',label:'Storage',members:[]},
  ],
  edges:[{id:'submit',kind:'call',label:'submit order',source:'checkout',target:'storage',
    refs:[{sourceId:'file:checkout',line:3,specifier:'./storage.js'}],
    contract:{description:'Persists the order.',inputs:['Order'],outputs:['Receipt'],effects:['Writes storage']}}],
};

test('an existing diagram becomes a compact editable current and intended document', () => {
  const design = newDiagramDesign(diagram,view);
  assert.equal(design.format,'cthru-diagram');
  assert.equal(design.schemaVersion,1);
  assert.deepEqual(design.repository,{
    id:'repository:shop',name:'shop',snapshotRevision:'sha256:source',stateRevision:'state:7',
  });
  assert.deepEqual(design.intended.nodes,design.existing.nodes.map(({evidence: _evidence,...item}) => item));
  assert.deepEqual(design.intended.edges,design.existing.edges.map(({evidence,references,referenceCount,...item}) => item));
  assert.deepEqual(design.existing.edges[0].references,[{path:'src/checkout.ts',line:3,specifier:'./storage.js',bindings:[]}]);
  assert.deepEqual(design.existing.nodes[0].evidence,[{path:'src/checkout.ts',startLine:1,endLine:4}]);
  assert.match(design.existing.nodes[0].detail,/Accept an order/);
  assert.match(design.existing.nodes[0].detail,/Inputs: Order/);
  assert.match(design.existing.edges[0].detail,/Persists the order/);
  assert.equal(design.existing.edges[0].referenceCount,1);
  assert.doesNotMatch(design.intended.edges[0].detail,/imports|storage\.js/);
  assert.match(diagramImplementationPrompt(design),/src\/checkout.ts:L3 · import from \.\/storage\.js/);
  assert.deepEqual(design.existing.edges[0].evidence,[{path:'src/checkout.ts',startLine:3,endLine:3}]);
  assert.equal(validateDiagramDesign(JSON.parse(diagramDesignText(design))).id,design.id);
  assert.ok(diagramDesignText(design).endsWith('\n'));
});

test('oversized diagrams cannot silently drop part of the baseline', () => {
  const nodes = Array.from({length:201},(_,i) => ({id:String(i),label:'Module ' + i}));
  assert.throws(() => newDiagramDesign({...diagram,nodes,edges:[]},view),/smaller scope/);
});

test('blank and disconnected intended diagrams remain valid drafts', () => {
  const design = newDiagramDesign({id:'blank',kind:'use-case',title:'New use cases',nodes:[],edges:[]},view);
  design.intended.nodes.push({id:'actor:customer',kind:'actor',label:'Customer',detail:'',members:[]});
  assert.equal(validateDiagramDesign(design).intended.nodes.length,1);
  assert.deepEqual(design.existing.nodes,[]);
});

test('validation rejects unknown fields, unsafe evidence and broken diagrams', () => {
  const design = newDiagramDesign(diagram,view);
  const failures = [
    [doc => { doc.future = true; },/future is not supported/],
    [doc => { doc.intended.future = true; },/intended.future is not supported/],
    [doc => { doc.schemaVersion = 2; },/schema version 2/],
    [doc => { doc.intended.nodes.push({...doc.intended.nodes[0]}); },/duplicate node ID/],
    [doc => { doc.intended.edges[0].id = doc.intended.nodes[0].id; },/used by both a node and an edge/],
    [doc => { doc.intended.edges[0].target = 'missing'; },/unknown target/],
    [doc => { doc.intended.nodes[0].evidence = []; },/evidence is not supported/],
    [doc => { doc.existing.nodes[0].evidence[0].path = '../secret'; },/repository-relative/],
    [doc => { doc.intended.edges[0].source = '__proto__'; },/unsafe/],
  ];
  for (const [mutate,pattern] of failures) {
    const invalid = structuredClone(design);
    mutate(invalid);
    assert.throws(() => validateDiagramDesign(invalid),pattern);
  }
});

test('serialization refuses a pretty file that would exceed the reopen limit', () => {
  const design = newDiagramDesign(diagram,view);
  design.intended.nodes = Array.from({length:200},(_,index) => ({
    id:'node:' + index,kind:'component',label:'Node ' + index,
    detail:'x'.repeat(8_900),members:Array.from({length:100},() => 'member'),
  }));
  design.intended.edges = [];
  assert.throws(() => diagramDesignText(design),/larger than 2 MiB/);
});

test('every supported diagram kind can be saved without source evidence', () => {
  for (const kind of ['system','c4','component','deployment','data-flow','entity','class',
    'sequence','activity','state','use-case']) {
    const design = newDiagramDesign({id:'diagram:' + kind,kind,title:kind,nodes:[],edges:[]},view);
    assert.equal(validateDiagramDesign(design).existing.kind,kind);
  }
});
