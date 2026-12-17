import assert from 'node:assert/strict';
import test from 'node:test';

import { buildIndex } from '../src/web/items.js';
import { edgeCanvasLabel, edgeDisplayLabel, projectGraph } from '../src/web/graph.js';
import { inspector } from '../src/web/inspector.js';
import { renderLens } from '../src/web/lenses.js';

function fixture() {
  const start = {
    id: 'file:start', path: 'src/start.mjs', componentId: 'component:src', supported: true,
    language: 'javascript', analysisStatus: 'parsed', symbols: [], exports: [],
  };
  const task = {
    id: 'file:task', path: 'src/task.mjs', componentId: 'component:src', supported: true,
    language: 'javascript', analysisStatus: 'parsed', symbols: [], exports: [],
  };
  const entry = (id, kind, line) => ({
    id, sourceId: start.id, targetId: task.id, from: start.path, to: task.path,
    kind, specifier: './task.mjs', line, resolution: 'internal', resolutionKind: 'node-entry',
    moduleLoad: 'runtime', moduleLoadReason: 'node-entry-url', typeOnly: false,
  });
  const snapshot = {
    name: 'node entries', revision: 'snapshot:entries', files: [start, task],
    components: [{ id: 'component:src', name: 'src', path: 'src', fileIds: [start.id, task.id] }],
    packages: [{ id: 'package:.', name: 'entries', path: '.', fileIds: [start.id, task.id] }],
    edges: [entry('edge:process', 'process', 3), entry('edge:worker', 'worker', 4)],
  };
  const analysis = { groups: [], roles: [], relationships: [], assessments: [] };
  const view = { snapshot, agentAnalysis: analysis, rules: [] };
  return { view, snapshot, analysis, start, task };
}

test('map keeps child-process and worker launches distinct from static imports', () => {
  const { snapshot, analysis } = fixture();
  const idx = buildIndex(snapshot, analysis);
  const graph = projectGraph({ snapshot, analysis, idx, focus: idx.root });

  assert.deepEqual(graph.edges.map(edge => edge.type).sort(), [
    'child process entry',
    'worker entry',
  ]);
  assert.deepEqual(graph.edges.map(edgeDisplayLabel).sort(), [
    './task.mjs · Child process entry',
    './task.mjs · Worker entry',
  ]);
  assert.deepEqual(graph.edges.map(edgeCanvasLabel).sort(), [
    'launches child process · 1',
    'launches worker · 1',
  ]);
});

test('inspector describes entry launches with target links and bounded rule scope', () => {
  const { view, snapshot, analysis, task } = fixture();
  const idx = buildIndex(snapshot, analysis);

  for (const [id, type, launch] of [
    ['edge:process', 'Child process entry', 'launch the target module as a child process'],
    ['edge:worker', 'Worker entry', 'launch the target module in a worker'],
  ]) {
    const html = inspector(view, idx.getAny(id), idx);
    assert.match(html, new RegExp(type));
    assert.match(html, new RegExp(launch));
    assert.match(html, /Runtime launch/);
    assert.match(html, new RegExp(`data-id="${task.id}"`));
    assert.match(html, /does not expand the selected files or their rule scope/i);
    assert.doesNotMatch(html, /An import establishes/);
  }
});

test('Static lens names resolved and reviewable entry launches without expanding scope', () => {
  const { view, snapshot, analysis, start } = fixture();
  snapshot.edges.push(
    {
      id: 'edge:computed', sourceId: start.id, targetId: null, from: start.path, to: null,
      kind: 'worker', specifier: 'filename', line: 5, resolution: 'unresolved',
      resolutionKind: 'computed', reason: 'computed-specifier', computed: true,
      moduleLoad: 'runtime', moduleLoadReason: 'node-entry-url', typeOnly: false,
    },
    {
      id: 'edge:missing', sourceId: start.id, targetId: null, from: start.path, to: null,
      kind: 'worker', specifier: './missing.mjs', line: 6, resolution: 'unresolved',
      resolutionKind: 'relative-unresolved', reason: 'relative-target-missing',
      moduleLoad: 'runtime', moduleLoadReason: 'node-entry-url', typeOnly: false,
    },
    {
      id: 'edge:path', sourceId: start.id, targetId: null, from: start.path, to: null,
      kind: 'process', specifier: './task.mjs', line: 7, resolution: 'unresolved',
      resolutionKind: 'internal-unresolved', reason: 'node-entry-path',
      moduleLoad: 'runtime', moduleLoadReason: 'node-entry-path', typeOnly: false,
    },
    {
      id: 'edge:unavailable', sourceId: start.id, targetId: null, from: start.path, to: null,
      kind: 'process', specifier: 'https://example.test/task.mjs', line: 8, resolution: 'unresolved',
      resolutionKind: 'relative-unresolved', reason: 'node-entry-unavailable',
      moduleLoad: 'runtime', moduleLoadReason: 'node-entry-url', typeOnly: false,
    },
  );
  const idx = buildIndex(snapshot, analysis);
  const html = renderLens(view, 'Static analysis', idx.get('file', start.id), idx);

  assert.match(html, /Child process entry/);
  assert.match(html, /Worker entry/);
  assert.match(html, /Runtime launch/);
  for (const reason of ['Computed specifier', 'Relative target missing', 'Node entry path', 'Node entry unavailable'])
    assert.match(html, new RegExp(reason));
  assert.match(html, /src\/start\.mjs → src\/task\.mjs/);
  assert.match(html, /Launch targets are dependency context only/);
  assert.match(html, /do not expand this selection or its rule scope/);
  assert.match(html, /Computed references/);
  assert.match(html, /Other internal references/);
  assert.doesNotMatch(html, /Runtime import|Computed imports|Other internal imports/);
});
