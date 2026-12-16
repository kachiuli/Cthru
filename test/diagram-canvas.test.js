import assert from 'node:assert/strict';
import test from 'node:test';

import { renderDiagramCanvas } from '../src/web/diagram-canvas.js';

const nodes = [
  {id:'node:web', label:'Web <client>', kind:'component'},
  {id:'node:api', label:'API', kind:'component'},
  {id:'node:db', label:'Database', kind:'store'},
];
const edges = [
  {id:'edge:request', source:'node:web', target:'node:api', label:'GET /orders', kind:'api'},
  {id:'edge:response', source:'node:api', target:'node:web', label:'Order[]', kind:'response'},
  {id:'edge:query', source:'node:api', target:'node:db', label:'reads orders', kind:'data-access'},
];

test('renders every node and edge as a safe keyboard-selectable item', () => {
  const html = renderDiagramCanvas({id:'diagram:one',title:'System',kind:'component',nodes,edges}, 'edge:request');
  assert.equal((html.match(/data-diagram-item=/g) ?? []).length, 6);
  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 7);
  assert.match(html, /data-diagram-item="edge:request"[^>]*tabindex="0"[^>]*role="button"/);
  assert.match(html, /diagram-edge diagram-api selected/);
  assert.match(html, /Web &lt;client&gt;/);
  assert.doesNotMatch(html, /Web <client>/);
  assert.match(html, /xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(html, /<style>/);
});

test('a direct link over a chain keeps its label outside the middle shape', () => {
  const links = [edges[0], edges[2], {id:'direct',source:'node:web',target:'node:db',label:'direct'}];
  for (const kind of ['component','activity']) {
    const html = renderDiagramCanvas({id:'chain',title:'Shortcut',kind,nodes,edges:links});
    const shortcut = html.split('data-diagram-item="direct"')[1].split('</g>')[0];
    assert.match(shortcut, kind === 'component' ? / V-[\d.]+ H[\d.]+ V[\d.]+/ : / H[\d.]+ V[\d.]+ H[\d.]+/);
    assert.match(shortcut, />direct<\/text>/);
  }
});

test('sequence diagrams retain order, lifelines, return semantics and self messages', () => {
  const sequence = renderDiagramCanvas({
    id:'diagram:sequence', title:'Checkout request', kind:'sequence',
    nodes:nodes.slice(0,2).map(node => ({...node,kind:'participant'})),
    first:8,
    edges:[edges[0],{id:'edge:self',source:'node:api',target:'node:api',label:'validate',kind:'call'},edges[1]],
  });
  assert.equal((sequence.match(/class="diagram-lifeline"/g) ?? []).length, 2);
  assert.equal((sequence.match(/data-diagram-item="edge:/g) ?? []).length, 3);
  assert.match(sequence, /diagram-return/);
  assert.match(sequence, />9\. GET \/orders</);
  assert.match(sequence, />11\. Order\[\]</);
  assert.ok(sequence.indexOf('GET /orders') < sequence.indexOf('validate'));
  assert.ok(sequence.indexOf('validate') < sequence.indexOf('Order[]'));
});

test('class and entity nodes render compartments without interpreting member text as markup', () => {
  const html = renderDiagramCanvas({
    id:'diagram:class', title:'Domain types', kind:'class',
    nodes:[
      {id:'class:order',label:'Order',kind:'class',members:['+ id: string','+ save(): Promise<Order>']},
      {id:'class:repo',label:'Repository',kind:'interface',members:['+ find(id): Order | null']},
    ],
    edges:[{id:'edge:implements',source:'class:order',target:'class:repo',label:'implements',kind:'implements'}],
  });
  assert.match(html, /«interface»/);
  assert.match(html, /save\(\): Promise&lt;Order&gt;/);
  assert.equal((html.match(/class="diagram-member"/g) ?? []).length, 3);
  assert.match(html, /diagram-realization/);
  assert.match(html, /marker-end="url\(#diagram-arrow-[^"]+-inherit\)"/);
});

test('activity, state and use case shapes remain explicit and selectable', () => {
  for (const [kind, special] of [
    ['activity',{id:'decision:one',label:'Authorized?',kind:'decision'}],
    ['state',{id:'state:open',label:'Open',kind:'state'}],
    ['use-case',{id:'actor:user',label:'Reader',kind:'actor'}],
  ]) {
    const html = renderDiagramCanvas({
      id:'diagram:' + kind, title:kind, kind,
      nodes:[{id:'start',label:'Start',kind:'start'},special,{id:'end',label:'End',kind:'end'}],
      edges:[{id:'edge:a',source:'start',target:special.id,label:'begin'},
        {id:'edge:b',source:special.id,target:'end',label:'done'}],
    });
    assert.match(html, new RegExp('data-diagram-item="' + special.id));
    assert.equal((html.match(/data-diagram-item=/g) ?? []).length, 5);
  }
});

test('parallel, cyclic and self relationships are retained without dropping records', () => {
  const html = renderDiagramCanvas({
    id:'diagram:routes',title:'Routes',kind:'data-flow',nodes:nodes.slice(0,2),
    edges:[edges[0],{...edges[0],id:'edge:second',label:'POST /orders'},edges[1],
      {id:'edge:self',source:'node:api',target:'node:api',label:'retry'}],
  });
  assert.equal((html.match(/data-diagram-item="edge:/g) ?? []).length, 4);
  assert.match(html, /POST \/orders/);
  assert.match(html, /retry/);
  const paths = [...html.matchAll(/class="diagram-edge-path" d="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(paths).size, 4, 'parallel, reverse and self routes need distinct paths');
});

test('short component routes fit beside the inspector and truncation is visible', () => {
  const html = renderDiagramCanvas({id:'order',kind:'component',
    nodes:['Checkout','Orders','Storage'].map(id => ({id,label:id,kind:'component'})),
    edges:[{id:'order',source:'Checkout',target:'Orders',label:'submitOrder'},
      {id:'store',source:'Orders',target:'Storage',label:'submitOrder'}]});
  assert.ok(Number(html.match(/viewBox="0 0 (\d+) /)[1]) <= 800);
  const title = 'Very long multi word name '.repeat(6).trim();
  const long = renderDiagramCanvas({id:'single',kind:'component',nodes:[{id:'a',label:title,kind:'service'}],edges:[]});
  assert.ok(long.includes('aria-label="' + title + '"'));
  assert.match(long,/…<\/text>/);
});

test('empty diagrams still produce an accessible bounded canvas', () => {
  const html = renderDiagramCanvas({id:'empty',title:'No supported evidence',kind:'deployment',nodes:[],edges:[]});
  assert.match(html, /aria-label="No supported evidence"/);
  assert.match(html, /width="380" height="240"/);
});

test('tall member compartments stay inside the viewBox and wide dependency lanes leave label room', () => {
  const members = Array.from({length:8}, (_, index) => '+ member' + index + '(): Result');
  const html = renderDiagramCanvas({
    id:'diagram:tall',title:'Large classes',kind:'class',
    nodes:[{id:'a',label:'Tall A',kind:'class',members},{id:'b',label:'Tall B',kind:'class',members}],
    edges:[{id:'edge:wide',source:'a',target:'b',label:'uses a readable contract'}],
  });
  const [, width, height] = html.match(/viewBox="0 0 (\d+) (\d+)"/).map(Number);
  assert.ok(width >= 2 * 220 + 148 + 60, 'two nodes leave space for the arrow label and arrowheads');
  assert.ok(height >= 360, 'eight members need vertical padding');
  assert.match(html, /M260,[\d.]+ C365,/);
});

test('long names and agent-provided kinds remain bounded and cannot create arbitrary classes', () => {
  const html = renderDiagramCanvas({
    id:'diagram:long',title:'Long names',kind:'component custom',
    nodes:[{id:'long',label:'packages/a-very-long-unbroken-package-name-that-would-overflow-the-node',
      kind:'unsafe kind" onclick="alert(1)',members:Array.from({length:12}, (_, i) => 'member' + i)}],
    edges:[],
  });
  assert.match(html, /packages\/a…overflow-the-node/);
  assert.match(html, /… 5 more/);
  assert.match(html, /diagram-unsafe-kind-onclick-alert-1/);
  assert.doesNotMatch(html, /class="[^"]*" onclick=/);
});
