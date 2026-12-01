import assert from 'node:assert/strict';
import test from 'node:test';

import { buildIndex } from '../src/web/items.js';
import { layoutDirectedGraph, projectGraph } from '../src/web/graph.js';

const snapshot = {
  name: 'fixture',
  packages: [{ id: 'package:.', name: 'fixture', path: '.', fileIds: ['file:web', 'file:api', 'file:db'] }],
  components: [
    { id: 'component:web', name: 'Web', path: 'src/web', fileIds: ['file:web'] },
    { id: 'component:server', name: 'Server', path: 'src/server', fileIds: ['file:api', 'file:db'] },
  ],
  files: [
    { id: 'file:web', path: 'src/web/app.js', componentId: 'component:web', supported: true, language: 'javascript', symbols: [], exports: [] },
    { id: 'file:api', path: 'src/server/api.js', componentId: 'component:server', supported: true, language: 'javascript', symbols: [], exports: [] },
    { id: 'file:db', path: 'src/server/db.js', componentId: 'component:server', supported: true, language: 'javascript', symbols: [], exports: [] },
  ],
  edges: [
    { id: 'edge:web-api', sourceId: 'file:web', targetId: 'file:api', kind: 'import', resolution: 'internal', typeOnly: false, specifier: '../server/api.js' },
    { id: 'edge:api-db', sourceId: 'file:api', targetId: 'file:db', kind: 'import', resolution: 'internal', typeOnly: false, specifier: './db.js' },
    { id: 'edge:db-api', sourceId: 'file:db', targetId: 'file:api', kind: 'import', resolution: 'internal', typeOnly: false, specifier: './api.js' },
  ],
};

const analysis = {
  groups: [{ id: 'group:checkout', title: 'Checkout', parentId: 'repository', fileIds: ['file:web', 'file:api'], stale: false }],
  roles: [],
  relationships: [
    {
      id: 'relationship:create-order',
      sourceId: 'file:web',
      targetId: 'file:api',
      type: 'api',
      operation: 'POST /orders',
      basis: 'documented',
      stale: false,
    },
  ],
};

test('projects directed aggregate dependencies and semantic relationships', () => {
  const idx = buildIndex(snapshot, analysis);
  const structural = projectGraph({ snapshot, analysis, idx, focus: idx.root });
  assert.deepEqual(new Set(structural.nodes.map((node) => node.id)), new Set(['component:web', 'component:server']));
  assert.ok(structural.edges.some((edge) => edge.source === 'component:web' && edge.target === 'component:server' && edge.origin === 'extracted'));
  assert.ok(structural.edges.some((edge) => edge.source === 'component:web' && edge.target === 'component:server' && edge.origin === 'agent' && edge.operation === 'POST /orders'));
  assert.equal(structural.hiddenInternal, 2);

  const semantic = projectGraph({ snapshot, analysis, idx, focus: idx.root, mode: 'semantic' });
  assert.ok(semantic.nodes.some((node) => node.id === 'group:checkout'));
  assert.ok(semantic.nodes.some((node) => node.id === 'component:server' && node.partial));
  const expanded = projectGraph({
    snapshot,
    analysis,
    idx,
    focus: idx.get('group', 'group:checkout'),
    mode: 'semantic',
  });
  const agentEdge = expanded.edges.find((edge) => edge.members.includes('relationship:create-order'));
  assert.equal(expanded.items.get(agentEdge.id).id, 'relationship:create-order');
  const database = projectGraph({ snapshot, analysis, idx, focus: idx.get('file', 'file:db') });
  assert.equal(database.edges.some((edge) => edge.members.includes('relationship:create-order')), false);
});

test('projects neighborhood focus and partial rule coverage without adding dependency targets to scope', () => {
  const idx = buildIndex(snapshot, analysis);
  const evaluation = {
    included: ['file:web'],
    excluded: [],
    added: ['file:web'],
    removed: [],
    findings: [{ fileId: 'file:web', status: 'violation-found' }],
    evaluations: [{ fileId: 'file:web', status: 'violation-found' }],
    dependencyContext: [{ targetFileId: 'file:api' }],
  };
  const graph = projectGraph({ snapshot, analysis, idx, focus: idx.root, overlay: evaluation, neighborhoodId: 'component:web' });
  const web = graph.nodes.find((node) => node.id === 'component:web');
  const server = graph.nodes.find((node) => node.id === 'component:server');
  assert.equal(web.overlay.state, 'violation');
  assert.equal(web.overlay.coverage, '1/1');
  assert.equal(server.overlay.state, 'context');
  assert.equal(server.overlay.coverage, '');
  assert.equal(graph.nodes.length, 2);

  const layout = layoutDirectedGraph(graph);
  assert.equal(layout.positions.size, 2);
  assert.ok(layout.width >= 620);
});

test('stale semantic groups retain valid members and report missing members', () => {
  const staleAnalysis = {
    ...analysis,
    groups: [{ ...analysis.groups[0], fileIds: ['file:web', 'file:deleted'], stale: true }],
  };
  const idx = buildIndex(snapshot, staleAnalysis);
  const graph = projectGraph({ snapshot, analysis: staleAnalysis, idx, focus: idx.root, mode: 'semantic' });
  const group = graph.nodes.find((node) => node.id === 'group:checkout');
  assert.deepEqual(group.fileIds, ['file:web']);
  assert.equal(group.missingCount, 1);
  assert.match(group.subtitle, /1 missing/);
});
