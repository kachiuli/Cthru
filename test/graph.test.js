import assert from 'node:assert/strict';
import test from 'node:test';

import { ancestry, buildIndex, memberIds } from '../src/web/items.js';
import { edgePath } from '../src/web/map.ts';
import {
  graphChildSummary,
  edgeDisplayLabel,
  graphConnectionsForSelection,
  graphNodeAction,
  graphSelectionId,
  layoutDirectedGraph,
  projectGraph,
  projectViewport,
} from '../src/web/graph.js';

test('horizontal dependency curves retain rounded geometry, direction and parallel lanes', () => {
  const start = { x: 0, y: 1 }, end = { x: 100, y: 2 };
  assert.equal(edgePath(start, end), 'M0,1C50,1,50,2,100,2');
  assert.equal(edgePath({ x: 121.1234, y: -12.2228 }, { x: -11.7777, y: 1.22221 }),
    'M121.123,-12.223C54.673,-12.223,54.673,1.222,-11.778,1.222');
  assert.equal(edgePath(start, end, { offset: 4 }), 'M0,1 C50,5 50,6 100,2');
  assert.equal(edgePath(start, { x: 10, y: 2 }), 'M0,1 C80,1 80,2 10,2');
});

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
const webNodeId = 'directory:src%2Fweb';
const serverNodeId = 'directory:src%2Fserver';

test('selection reuses the visible projection but still reaches omitted targets and fresh facts', () => {
  const idx = buildIndex(snapshot, analysis);
  const options = { snapshot, analysis, idx, focus: idx.root, mode: 'structural', maxNodes: 1, pinId: 'repository' };
  const overview = projectViewport(options);
  const visible = { ...options, pinId: overview.graph.nodes[0].id };
  assert.equal(projectViewport(visible, overview), overview);
  assert.deepEqual(projectGraph(visible), overview.graph);
  const unseen = { ...options, pinId: overview.graph.omittedNodes[0].id };
  const pinned = projectViewport(unseen, overview);
  assert.equal(pinned.graph.nodes[0].id, unseen.pinId);
  assert.deepEqual(projectViewport(options, pinned).graph, overview.graph);
  assert.notEqual(projectViewport({ ...options, idx: buildIndex(snapshot, analysis) }, overview), overview);
  const full = { ...options, maxNodes: 8 };
  const connections = projectViewport(full);
  const edge = connections.graph.edges[0];
  for (const pinId of [edge.id, edge.members[0]]) {
    assert.equal(projectViewport({ ...full, pinId }, connections), connections);
  }
});

test('API expectations do not invent provider edges and aggregates retain mixed side coverage', () => {
  const base = analysis.relationships[0];
  const source = { summary: 'The client requests orders.', evidence: [] };
  const target = { summary: 'The handler returns an order list.', evidence: [] };
  const partial = { ...base, contractSides: { source } };
  const project = relationships => {
    const records = { ...analysis, relationships };
    const idx = buildIndex(snapshot, records);
    return projectGraph({ snapshot, idx, analysis: records, focus: idx.root });
  };
  assert.equal(project([{ ...partial, targetId: null }]).edges.some(edge => edge.origin === 'agent'), false);
  assert.equal(project([partial]).edges.find(edge => edge.origin === 'agent').evidenceLabel, 'Client expectation only');
  const bundle = project([partial, { ...base, id: 'relationship:both', contractSides: { source, target } }])
    .edges.find(edge => edge.origin === 'agent');
  assert.equal(bundle.evidenceLabel, 'Mixed contract evidence');
  assert.deepEqual(bundle.members, [base.id, 'relationship:both']);
});

test('projects directed aggregate dependencies and semantic relationships', () => {
  const idx = buildIndex(snapshot, analysis);
  const structural = projectGraph({ snapshot, analysis, idx, focus: idx.root });
  assert.deepEqual(new Set(structural.nodes.map((node) => node.id)), new Set([webNodeId, serverNodeId]));
  assert.ok(structural.edges.some((edge) => edge.source === webNodeId && edge.target === serverNodeId && edge.origin === 'extracted'));
  assert.ok(structural.edges.some((edge) => edge.source === webNodeId && edge.target === serverNodeId && edge.origin === 'agent' && edge.operation === 'POST /orders'));
  assert.equal(structural.hiddenInternal, 2);
  assert.equal(structural.nodes.find((node) => node.id === webNodeId).childLabel, '1 file');
  assert.equal(structural.nodes.find((node) => node.id === serverNodeId).childLabel, '2 files');

  const semantic = projectGraph({ snapshot, analysis, idx, focus: idx.root, mode: 'semantic' });
  assert.ok(semantic.nodes.some((node) => node.id === 'group:checkout'));
  assert.equal(semantic.nodes.find((node) => node.id === 'group:checkout').childLabel, '2 files');
  assert.ok(semantic.nodes.some((node) => node.id === serverNodeId && node.partial));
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

test('keeps static and dynamic imports as separate Explore connections', () => {
  const importSnapshot = {
    ...snapshot,
    edges: [
      { ...snapshot.edges[0], moduleLoad: 'runtime' },
      { ...snapshot.edges[0], id: 'edge:web-api-lazy', kind: 'dynamic-import',
        moduleLoad: 'runtime', specifier: '../server/api.lazy.js' },
    ],
  };
  const idx = buildIndex(importSnapshot, analysis);
  const graph = projectGraph({ snapshot: importSnapshot, analysis, idx, focus: idx.root });
  const imports = graph.edges.filter(edge => edge.origin === 'extracted');
  assert.deepEqual(new Set(imports.map(edge => edge.type)), new Set(['runtime import', 'runtime dynamic import']));
  assert.deepEqual(imports.map(edge => edge.members[0]).sort(), ['edge:web-api', 'edge:web-api-lazy']);
});

test('summarizes internal references on their visible area without drawing self-loop dependencies', () => {
  const internalSnapshot = {
    ...snapshot,
    edges: [...snapshot.edges, {
      id: 'edge:web-internal', sourceId: 'file:web', targetId: 'file:web', kind: 'import',
      resolution: 'internal', moduleLoad: 'runtime', typeOnly: false, specifier: './web.js',
    }],
  };
  const idx = buildIndex(internalSnapshot, analysis);
  const graph = projectGraph({ snapshot: internalSnapshot, analysis, idx, focus: idx.root });
  const web = graph.nodes.find(node => node.id === webNodeId);
  assert.equal(web.internalReferenceCount, 1);
  assert.deepEqual(web.internalReferenceIds, ['edge:web-internal']);
  assert.equal(graph.edges.some(edge => edge.source === webNodeId && edge.target === webNodeId), false);
});

test('describes only the children that the next physical or semantic view reveals', () => {
  const compactSnapshot = {
    ...snapshot,
    files: snapshot.files.map((file) =>
      file.id === 'file:web'
        ? {
            ...file,
            symbolCount: 2,
            symbols: [
              { id: 'symbol:web:load', name: 'load', kind: 'function' },
              { id: 'symbol:web:save', name: 'save', kind: 'function' },
            ],
          }
        : file
    ),
  };
  const nestedAnalysis = {
    ...analysis,
    groups: [
      analysis.groups[0],
      {
        id: 'group:checkout-ui',
        title: 'Checkout UI',
        parentId: 'group:checkout',
        fileIds: ['file:web'],
        stale: false,
      },
    ],
  };
  const idx = buildIndex(compactSnapshot, nestedAnalysis);
  assert.deepEqual(
    graphChildSummary(idx.get('file', 'file:web'), compactSnapshot, nestedAnalysis, idx),
    { count: 2, label: '2 declarations', breakdown: '2 declarations' }
  );
  assert.deepEqual(
    graphChildSummary(
      idx.get('group', 'group:checkout'),
      compactSnapshot,
      nestedAnalysis,
      idx,
      'semantic'
    ),
    { count: 2, label: '2 items', breakdown: '1 feature · 1 file' }
  );
  assert.deepEqual(
    graphChildSummary(idx.get('symbol', 'symbol:web:load'), compactSnapshot, nestedAnalysis, idx),
    { count: 0, label: '', breakdown: '' }
  );
});

test('semantic projection follows group parentage regardless of record order', () => {
  const ordered = {
    groups: [
      {
        id: 'group:child',
        title: 'Child',
        parentId: 'group:parent',
        fileIds: ['file:api'],
        stale: false,
      },
      {
        id: 'group:parent',
        title: 'Parent',
        parentId: 'repository',
        fileIds: ['file:api', 'file:db'],
        stale: false,
      },
    ],
    roles: [],
    relationships: [],
  };
  const idx = buildIndex(snapshot, ordered);
  const module = projectGraph({
    snapshot,
    analysis: ordered,
    idx,
    focus: idx.get('component', 'component:server'),
    mode: 'semantic',
  });
  assert.ok(module.nodes.some((node) => node.id === 'group:parent' && !node.partial));
  assert.ok(!module.nodes.some((node) => node.id === 'group:child'));

  const parent = projectGraph({
    snapshot,
    analysis: ordered,
    idx,
    focus: idx.get('group', 'group:parent'),
    mode: 'semantic',
  });
  assert.ok(parent.nodes.some((node) => node.id === 'group:child'));
});

test('omitted projection-only dependencies retain an inspectable item and navigation metadata', () => {
  const externalSnapshot = {
    ...snapshot,
    edges: [
      ...snapshot.edges,
      {
        id: 'edge:web-crypto',
        sourceId: 'file:web',
        targetId: null,
        kind: 'import',
        resolution: 'external',
        typeOnly: false,
        specifier: 'node:crypto',
      },
    ],
  };
  const idx = buildIndex(externalSnapshot, analysis);
  const graph = projectGraph({
    snapshot: externalSnapshot,
    analysis,
    idx,
    focus: idx.root,
    includeExternal: true,
    maxNodes: 2,
  });
  const omitted = graph.omittedNodes.find((node) => node.id === 'external:node:crypto');
  assert.equal(omitted.childCount, 0);
  assert.equal(omitted.item.kind, 'external');
  assert.equal(graph.items.get(omitted.id), omitted.item);
  assert.equal(graphNodeAction(omitted), 'inspect-graph');
});

test('keeps unresolved targets source-specific while external packages retain every importer', () => {
  const files = ['a', 'b'].map((name) => ({
    id: `file:${name}`,
    path: `src/${name}/index.js`,
    componentId: `component:${name}`,
    supported: true,
    language: 'javascript',
    symbols: [],
    exports: [],
  }));
  const contextSnapshot = {
    name: 'context',
    packages: [],
    components: files.map((file) => ({
      id: file.componentId,
      name: file.componentId,
      path: file.path.split('/').slice(0, -1).join('/'),
      fileIds: [file.id],
    })),
    files,
    edges: files.flatMap((file) => [
      {
        id: `edge:${file.id}:missing`, sourceId: file.id, targetId: null,
        kind: 'import', resolution: 'unresolved', resolutionKind: 'internal-unresolved',
        typeOnly: false, specifier: './missing.js',
      },
      {
        id: `edge:${file.id}:react`, sourceId: file.id, targetId: null,
        kind: 'import', resolution: 'external', typeOnly: false, specifier: file.id === 'file:a' ? 'react' : 'react/jsx-runtime',
      },
      {
        id: `edge:${file.id}:scoped`, sourceId: file.id, targetId: null,
        kind: 'import', resolution: 'external', typeOnly: false, specifier: file.id === 'file:a' ? '@scope/pkg/browser' : '@scope/pkg/server',
      },
    ]),
  };
  const analysisWithExternal = {groups:[],roles:[],relationships:[
    {id:'relationship:event', sourceId:'file:b',targetId:'external:react/jsx-runtime',type:'event',basis:'inferred'},
    {id:'relationship:open',sourceId:'file:b',targetId:null,type:'event',targetStatus:'unresolved'},
  ]};
  const idx = buildIndex(contextSnapshot, analysisWithExternal);
  const withExternal = includeExternal => projectGraph({
    snapshot:contextSnapshot,analysis:analysisWithExternal,idx,focus:idx.root,includeExternal,
  }).edges.filter(edge => edge.origin === 'agent');
  assert.deepEqual(withExternal(false), []);
  assert.deepEqual(withExternal(true).map(e => [e.target, e.members]), [['external:react',['relationship:event']]]);
  const graph = projectGraph({
    snapshot: contextSnapshot,
    analysis: { groups: [], roles: [], relationships: [] },
    idx,
    focus: idx.root,
    includeExternal: true,
  });
  const unresolved = graph.nodes.filter((node) => node.kind === 'unresolved');
  assert.equal(unresolved.length, 2);
  assert.notEqual(unresolved[0].id, unresolved[1].id);
  assert.deepEqual(new Set(unresolved.map((node) => node.item.record.sourceId)), new Set(['file:a', 'file:b']));
  const external = graph.nodes.find((node) => node.id === 'external:react');
  assert.equal(external.item.record.references.length, 2);
  assert.deepEqual(new Set(external.item.record.importerFileIds), new Set(['file:a', 'file:b']));
  assert.match(external.subtitle, /2 references/);
  assert.deepEqual(external.item.record.references.map(edge => edge.specifier).sort(), ['react', 'react/jsx-runtime']);
  const scoped = graph.nodes.find(node => node.id === 'external:@scope/pkg');
  assert.deepEqual(scoped.item.record.references.map(edge => edge.specifier).sort(), ['@scope/pkg/browser', '@scope/pkg/server']);
  assert.equal(graph.nodes.filter(node => node.kind === 'external').length, 2);
});

test('maps component selections to physical nodes without showing unrelated connections', () => {
  const files = ['a', 'b', 'c'].map((name) => ({
    id: `file:${name}`,
    path: `src/${name}/index.js`,
    componentId: `component:${name}`,
    supported: true,
    language: 'javascript',
    symbols: [],
    exports: [],
  }));
  const navigationSnapshot = {
    name: 'navigation',
    packages: [],
    components: files.map((file) => ({
      id: file.componentId,
      name: file.componentId,
      path: file.path.split('/').slice(0, -1).join('/'),
      fileIds: [file.id],
    })),
    files,
    edges: [
      {
        id: 'edge:a-b',
        sourceId: 'file:a',
        targetId: 'file:b',
        kind: 'import',
        resolution: 'internal',
        typeOnly: false,
        specifier: '../b/index.js',
      },
    ],
  };
  const idx = buildIndex(navigationSnapshot, {});
  const graph = projectGraph({ snapshot: navigationSnapshot, idx, focus: idx.root });
  const connected = idx.get('component', 'component:a');
  const isolated = idx.get('component', 'component:c');

  assert.equal(graphSelectionId(graph, isolated, idx), 'directory:src%2Fc');
  assert.equal(graphConnectionsForSelection(graph, isolated, idx, idx.root).length, 0);
  assert.equal(graphConnectionsForSelection(graph, connected, idx, idx.root).length, 1);
  assert.equal(graphConnectionsForSelection(graph, idx.root, idx, idx.root).length, 1);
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
  const graph = projectGraph({ snapshot, analysis, idx, focus: idx.root, overlay: evaluation, neighborhoodId: webNodeId });
  const web = graph.nodes.find((node) => node.id === webNodeId);
  const server = graph.nodes.find((node) => node.id === serverNodeId);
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

test('prioritizes scoped nodes before the display limit and reports any scoped omissions', () => {
  const files = ['a', 'b', 'c', 'z'].map((id) => ({
    id: `file:${id}`,
    path: `${id}.js`,
    componentId: `component:${id}`,
    supported: true,
    language: 'javascript',
    symbols: [],
    exports: [],
  }));
  const limitedSnapshot = {
    name: 'limited',
    packages: [],
    components: files.map((file) => ({
      id: file.componentId,
      name: file.path,
      path: file.path,
      fileIds: [file.id],
    })),
    files,
    edges: [],
  };
  const idx = buildIndex(limitedSnapshot, {});
  const evaluation = {
    included: ['file:b', 'file:c', 'file:z'],
    excluded: [],
    added: [],
    removed: [],
    findings: [],
    evaluations: [],
    dependencyContext: [],
  };
  const graph = projectGraph({
    snapshot: limitedSnapshot,
    idx,
    focus: idx.root,
    overlay: evaluation,
    maxNodes: 2,
  });

  assert.deepEqual(new Set(graph.nodes.map((node) => node.id)), new Set(['file:b', 'file:c']));
  assert.equal(graph.hiddenNodes, 2);
  assert.deepEqual(graph.omittedScopeFileIds, ['file:z']);
  assert.deepEqual(graph.omittedScopeNodes.map((node) => node.id), ['file:z']);
  assert.ok(graph.omittedNodes.some((node) => node.id === 'file:a' && node.degree === 0));

  const preview = projectGraph({
    snapshot: limitedSnapshot,
    idx,
    focus: idx.root,
    overlay: evaluation,
    scopeOnly: true,
    maxNodes: 2,
  });
  assert.deepEqual(new Set(preview.nodes.map((node) => node.id)), new Set(['file:b', 'file:c']));
  assert.deepEqual(preview.scopeFilteredNodes.map((node) => node.id), ['file:a']);
  assert.deepEqual(preview.omittedScopeFileIds, ['file:z']);
  assert.equal(preview.hiddenNodes, 1);
});

test('resolves node, aggregate edge, and relationship member neighborhood selections without blanking the graph', () => {
  const idx = buildIndex(snapshot, analysis);
  const complete = projectGraph({ snapshot, analysis, idx, focus: idx.root });
  const relationshipEdge = complete.edges.find((edge) =>
    edge.members.includes('relationship:create-order')
  );
  for (const neighborhoodId of [relationshipEdge.id, 'relationship:create-order']) {
    const graph = projectGraph({ snapshot, analysis, idx, focus: idx.root, neighborhoodId });
    assert.equal(graph.neighborhood.kind, 'edge');
    assert.equal(graph.neighborhood.unresolved, false);
    assert.deepEqual(
      new Set(graph.neighborhood.seedIds),
      new Set([webNodeId, serverNodeId])
    );
    assert.ok(graph.edges.some((edge) => edge.members.includes('relationship:create-order')));
  }

  const invalid = projectGraph({
    snapshot,
    analysis,
    idx,
    focus: idx.root,
    neighborhoodId: 'relationship:missing',
  });
  assert.equal(invalid.neighborhood.unresolved, true);
  assert.equal(invalid.nodes.length, complete.nodes.length);
});

test('keeps same-file function endpoints distinct when a function is the graph focus', () => {
  const functionSnapshot = {
    name: 'functions',
    packages: [],
    components: [{ id: 'component:src', name: 'src', path: 'src', fileIds: ['file:functions'] }],
    files: [
      {
        id: 'file:functions',
        path: 'src/functions.js',
        componentId: 'component:src',
        supported: true,
        language: 'javascript',
        symbols: [
          { id: 'symbol:load', name: 'load', kind: 'function', startLine: 1, endLine: 3, parameters: [] },
          { id: 'symbol:parse', name: 'parse', kind: 'function', startLine: 5, endLine: 7, parameters: [] },
        ],
        exports: [],
      },
    ],
    edges: [],
  };
  const functionAnalysis = {
    groups: [],
    roles: [],
    relationships: [
      {
        id: 'relationship:load-parse',
        sourceId: 'symbol:load',
        targetId: 'symbol:parse',
        type: 'call',
        operation: 'parse()',
        basis: 'inferred',
        stale: false,
      },
    ],
  };
  const idx = buildIndex(functionSnapshot, functionAnalysis);
  const graph = projectGraph({
    snapshot: functionSnapshot,
    analysis: functionAnalysis,
    idx,
    focus: idx.get('symbol', 'symbol:load'),
  });

  assert.deepEqual(new Set(graph.nodes.map((node) => node.id)), new Set(['symbol:load', 'symbol:parse']));
  assert.equal(graph.nodes.find((node) => node.id === 'symbol:parse').contextOnly, true);
  assert.ok(
    graph.edges.some(
      (edge) => edge.source === 'symbol:load' && edge.target === 'symbol:parse'
    )
  );
  assert.equal(graph.hiddenInternal, 0);
});

test('projects hidden method relationships to visible classes without losing method identity', () => {
  const methodSnapshot = {
    name: 'methods',
    packages: [],
    components: [{ id: 'component:src', name: 'src', path: 'src', fileIds: ['file:classes'] }],
    files: [
      {
        id: 'file:classes',
        path: 'src/classes.ts',
        componentId: 'component:src',
        supported: true,
        language: 'typescript',
        symbols: [
          { id: 'symbol:C', name: 'C', kind: 'class', startLine: 1, endLine: 5 },
          { id: 'symbol:C.m', name: 'm', kind: 'method', parentId: 'symbol:C', startLine: 2, endLine: 4 },
          { id: 'symbol:D', name: 'D', kind: 'class', startLine: 7, endLine: 11 },
          { id: 'symbol:D.n', name: 'n', kind: 'method', parentId: 'symbol:D', startLine: 8, endLine: 10 },
        ],
        exports: [],
      },
    ],
    edges: [],
  };
  const methodAnalysis = {
    groups: [],
    roles: [],
    relationships: [
      {
        id: 'relationship:C.m-D.n',
        sourceId: 'symbol:C.m',
        targetId: 'symbol:D.n',
        type: 'call',
        operation: 'n()',
        basis: 'documented',
        stale: false,
      },
    ],
  };
  const idx = buildIndex(methodSnapshot, methodAnalysis);
  const file = projectGraph({
    snapshot: methodSnapshot,
    analysis: methodAnalysis,
    idx,
    focus: idx.get('file', 'file:classes'),
  });
  assert.ok(
    file.edges.some(
      (edge) =>
        edge.source === 'symbol:C' &&
        edge.target === 'symbol:D' &&
        edge.members.includes('relationship:C.m-D.n'),
    ),
  );

  const method = projectGraph({
    snapshot: methodSnapshot,
    analysis: methodAnalysis,
    idx,
    focus: idx.get('symbol', 'symbol:C.m'),
  });
  assert.ok(
    method.edges.some(
      (edge) =>
        edge.source === 'symbol:C.m' &&
        edge.target === 'symbol:D.n' &&
        edge.members.includes('relationship:C.m-D.n'),
    ),
  );
});

test('keeps whole focused-container contracts on a boundary anchor at the display limit', () => {
  const boundarySnapshot = {
    name: 'boundary contracts',
    packages: [],
    components: [
      {
        id: 'component:module',
        name: 'Module',
        path: 'src/module',
        fileIds: ['file:module-a', 'file:module-b'],
      },
      { id: 'component:client', name: 'Client', path: 'src/client', fileIds: ['file:client'] },
      { id: 'component:server', name: 'Server', path: 'src/server', fileIds: ['file:server'] },
    ],
    files: [
      { id: 'file:module-a', path: 'src/module/a.js', componentId: 'component:module', supported: true, language: 'javascript', symbols: [], exports: [] },
      { id: 'file:module-b', path: 'src/module/b.js', componentId: 'component:module', supported: true, language: 'javascript', symbols: [], exports: [] },
      { id: 'file:client', path: 'src/client/index.js', componentId: 'component:client', supported: true, language: 'javascript', symbols: [], exports: [] },
      { id: 'file:server', path: 'src/server/index.js', componentId: 'component:server', supported: true, language: 'javascript', symbols: [], exports: [] },
    ],
    edges: [],
  };
  const boundaryAnalysis = {
    groups: [
      {
        id: 'group:module',
        title: 'Module feature',
        parentId: 'repository',
        fileIds: ['file:module-a', 'file:module-b'],
        stale: false,
      },
    ],
    roles: [],
    relationships: [
      {
        id: 'relationship:module-server',
        sourceId: 'group:module',
        targetId: 'file:server',
        type: 'api',
        operation: 'POST /module',
        basis: 'documented',
        stale: false,
      },
      {
        id: 'relationship:client-module',
        sourceId: 'file:client',
        targetId: 'group:module',
        type: 'event',
        operation: 'module.changed',
        basis: 'inferred',
        stale: false,
      },
    ],
  };
  const idx = buildIndex(boundarySnapshot, boundaryAnalysis);
  const focus = idx.get('group', 'group:module');
  const graph = projectGraph({
    snapshot: boundarySnapshot,
    analysis: boundaryAnalysis,
    idx,
    focus,
    mode: 'semantic',
    maxNodes: 3,
  });

  const anchor = graph.nodes.find((node) => node.id === focus.id);
  assert.equal(anchor?.boundaryAnchor, true);
  assert.deepEqual(anchor?.fileIds, []);
  assert.equal(graph.nodes.some((node) => node.id === 'file:module-a'), true);
  assert.equal(
    graph.nodes.filter((node) => ['component:client', 'component:server'].includes(node.id)).length,
    1
  );
  assert.equal(graph.omittedBoundaryEdges.length, 1);
  const projectedConnections = [...graph.edges, ...graph.omittedBoundaryEdges];
  assert.deepEqual(
    new Set(projectedConnections.flatMap((edge) => edge.members)),
    new Set(['relationship:module-server', 'relationship:client-module'])
  );
  for (const edge of projectedConnections) {
    assert.ok(edge.source === 'group:module' || edge.target === 'group:module');
    assert.ok(graph.items.get(edge.id));
  }
  assert.ok(graph.omittedNodes.some((node) => node.id === 'file:module-b'));
  assert.equal(
    projectedConnections.some((edge) =>
      ['file:module-a', 'file:module-b'].includes(edge.source) ||
      ['file:module-a', 'file:module-b'].includes(edge.target)
    ),
    false
  );

  const overflow = projectGraph({
    snapshot: boundarySnapshot,
    analysis: boundaryAnalysis,
    idx,
    focus,
    mode: 'semantic',
    maxNodes: 2,
  });
  assert.equal(overflow.boundaryAnchorId, 'group:module');
  assert.equal(overflow.omittedBoundaryEdges.length, 1);
  const omittedConnection = overflow.omittedBoundaryEdges[0];
  assert.ok(omittedConnection.members.includes('relationship:module-server'));
  assert.equal(overflow.items.get(omittedConnection.id).id, 'relationship:module-server');

  const neighborhood = projectGraph({
    snapshot: boundarySnapshot,
    analysis: boundaryAnalysis,
    idx,
    focus,
    mode: 'semantic',
    neighborhoodId: 'relationship:module-server',
    maxNodes: 3,
  });
  assert.equal(
    neighborhood.nodes.some((node) => ['file:module-a', 'file:module-b'].includes(node.id)),
    false
  );

  const scopePreview = projectGraph({
    snapshot: boundarySnapshot,
    analysis: boundaryAnalysis,
    idx,
    focus,
    mode: 'semantic',
    overlay: {
      included: ['file:module-a'],
      excluded: [],
      added: [],
      removed: [],
      findings: [],
      evaluations: [],
      dependencyContext: [],
    },
    scopeOnly: true,
    maxNodes: 3,
  });
  assert.deepEqual(scopePreview.nodes.map((node) => node.id), ['file:module-a']);
});

test('aliases a focused physical module boundary only by matching path and membership', () => {
  const physicalSnapshot = {
    name: 'physical aliases',
    packages: [],
    components: [
      {
        id: 'component:module',
        name: 'Module',
        path: 'src/module',
        fileIds: ['file:a', 'file:b'],
      },
      { id: 'component:server', name: 'Server', path: 'src/server', fileIds: ['file:server'] },
    ],
    files: [
      { id: 'file:a', path: 'src/module/a.js', componentId: 'component:module', supported: true, language: 'javascript', symbols: [], exports: [] },
      { id: 'file:b', path: 'src/module/b.js', componentId: 'component:module', supported: true, language: 'javascript', symbols: [], exports: [] },
      { id: 'file:server', path: 'src/server/index.js', componentId: 'component:server', supported: true, language: 'javascript', symbols: [], exports: [] },
    ],
    edges: [],
  };
  const physicalAnalysis = {
    groups: [
      {
        id: 'group:same-files',
        title: 'Different semantic identity',
        parentId: 'repository',
        fileIds: ['file:a', 'file:b'],
        stale: false,
      },
    ],
    roles: [],
    relationships: [
      {
        id: 'relationship:physical-module',
        sourceId: 'component:module',
        targetId: 'file:server',
        type: 'api',
        basis: 'documented',
        stale: false,
      },
      {
        id: 'relationship:semantic-group',
        sourceId: 'group:same-files',
        targetId: 'file:server',
        type: 'api',
        basis: 'inferred',
        stale: false,
      },
    ],
  };
  const idx = buildIndex(physicalSnapshot, physicalAnalysis);
  const focus = idx.get('directory', 'directory:src%2Fmodule');
  const graph = projectGraph({ snapshot: physicalSnapshot, analysis: physicalAnalysis, idx, focus });

  assert.equal(graph.boundaryAnchorId, focus.id);
  assert.ok(
    graph.edges.some(
      (edge) =>
        edge.source === focus.id &&
        edge.target === 'component:server' &&
        edge.members.includes('relationship:physical-module')
    )
  );
  assert.equal(
    graph.edges.some((edge) => edge.members.includes('relationship:semantic-group')),
    false
  );
});

test('keeps focused file declarations ahead of import context at the node limit', () => {
  const dependencies = Array.from({ length: 6 }, (_, index) => ({
    id: `file:dependency-${index}`,
    path: `packages/dependency-${index}/index.ts`,
    componentId: `component:dependency-${index}`,
    supported: true,
    language: 'typescript',
    symbols: [],
    exports: [],
  }));
  const focused = {
    id: 'file:focused',
    path: 'src/focused.ts',
    componentId: 'component:src',
    supported: true,
    language: 'typescript',
    symbols: [
      { id: 'symbol:first', name: 'first', kind: 'function', startLine: 1, endLine: 2, parameters: [] },
      { id: 'symbol:second', name: 'second', kind: 'function', startLine: 4, endLine: 5, parameters: [] },
    ],
    exports: [],
  };
  const declarationSnapshot = {
    name: 'declarations',
    packages: [],
    components: [
      { id: 'component:src', name: 'src', path: 'src', fileIds: [focused.id] },
      ...dependencies.map((file) => ({
        id: file.componentId,
        name: file.componentId,
        path: file.path.split('/').slice(0, -1).join('/'),
        fileIds: [file.id],
      })),
    ],
    files: [focused, ...dependencies],
    edges: dependencies.map((file, index) => ({
      id: `edge:dependency-${index}`,
      sourceId: focused.id,
      targetId: file.id,
      kind: 'import',
      resolution: 'internal',
      typeOnly: false,
      specifier: `dependency-${index}`,
    })),
  };
  const idx = buildIndex(declarationSnapshot, {});
  const graph = projectGraph({
    snapshot: declarationSnapshot,
    idx,
    focus: idx.get('file', focused.id),
    maxNodes: 3,
  });

  assert.deepEqual(
    new Set(graph.nodes.map((node) => node.id)),
    new Set(['file:focused', 'symbol:first', 'symbol:second'])
  );
  assert.ok(graph.omittedNodes.every((node) => node.id.startsWith('file:dependency-')));
});

test('preserves mixed aggregate operations, bases, and freshness without promoting the first contract', () => {
  const mixedAnalysis = {
    ...analysis,
    relationships: [
      analysis.relationships[0],
      {
        ...analysis.relationships[0],
        id: 'relationship:update-order',
        operation: 'PATCH /orders/:id',
        basis: 'inferred',
        stale: true,
      },
      {
        ...analysis.relationships[0],
        id: 'relationship:unlabelled-order',
        operation: '',
        basis: 'documented',
        stale: false,
      },
    ],
  };
  const idx = buildIndex(snapshot, mixedAnalysis);
  const graph = projectGraph({ snapshot, analysis: mixedAnalysis, idx, focus: idx.root });
  const edge = graph.edges.find(
    (candidate) => candidate.origin === 'agent' && candidate.type === 'api'
  );

  assert.equal(edge.count, 3);
  assert.deepEqual(edge.operations, ['POST /orders', 'PATCH /orders/:id']);
  assert.deepEqual(edge.bases, ['documented', 'inferred']);
  assert.equal(edge.unlabelledOperationCount, 1);
  assert.equal(edge.staleCount, 1);
  assert.equal(edge.currentCount, 2);
  assert.equal(edge.mixedOperation, true);
  assert.equal(edge.mixedBasis, true);
  assert.equal(edge.mixedStale, true);
  assert.equal(edge.operation, undefined);
  assert.equal(edge.basis, undefined);
  assert.equal(edge.stale, true);
  assert.equal('memberSemantics' in edge, false);
});

test('projects workspace applications before ancillary directories and drills through physical directories', () => {
  const packagePaths = [
    'apps/admin',
    'apps/api',
    'apps/mobile',
    'apps/web',
    'apps/worker',
    'packages/shared',
  ];
  const appFiles = packagePaths.map((path) => ({
    id: `file:${path}`,
    path: `${path}/src/index.ts`,
    componentId: `component:${path}`,
    packageId: `package:${path}`,
    supported: true,
    language: 'typescript',
    symbols: [],
    exports: [],
  }));
  const apiRoute = {
    id: 'file:api-route',
    path: 'apps/api/src/routes/health.ts',
    componentId: 'component:apps/api',
    packageId: 'package:apps/api',
    supported: true,
    language: 'typescript',
    symbols: [],
    exports: [],
  };
  const supportingFiles = [
    {
      id: 'file:docs', path: 'docs/architecture.md', componentId: 'component:docs',
      packageId: 'package:.', supported: false, language: 'markdown', symbols: [], exports: [],
    },
    {
      id: 'file:tests', path: 'tests/integration.test.ts', componentId: 'component:tests',
      packageId: 'package:.', supported: true, language: 'typescript', symbols: [], exports: [],
    },
    {
      id: 'file:root', path: 'package.json', componentId: 'component:.',
      packageId: 'package:.', supported: false, language: 'json', symbols: [], exports: [],
    },
  ];
  const files = [...appFiles, apiRoute, ...supportingFiles];
  const physicalSnapshot = {
    name: 'monorepo',
    packages: [
      {
        id: 'package:.', name: 'monorepo', path: '.',
        fileIds: supportingFiles.map((file) => file.id),
      },
      ...packagePaths.map((path) => ({
        id: `package:${path}`,
        name: path.split('/').at(-1),
        path,
        fileIds: files.filter((file) => file.path.startsWith(`${path}/`)).map((file) => file.id),
      })),
    ],
    components: [...new Set(files.map((file) => file.componentId))].map((id) => ({
      id, name: id, path: id.slice('component:'.length),
      fileIds: files.filter((file) => file.componentId === id).map((file) => file.id),
    })),
    files,
    edges: [],
  };
  const idx = buildIndex(physicalSnapshot, {});
  const overview = projectGraph({
    snapshot: physicalSnapshot,
    idx,
    focus: idx.root,
    maxNodes: 6,
  });

  assert.deepEqual(
    new Set(overview.nodes.map((node) => node.id)),
    new Set(packagePaths.map((path) => `package:${path}`))
  );
  assert.ok(overview.omittedNodes.some((node) => node.id === 'directory:docs'));
  assert.ok(overview.omittedNodes.some((node) => node.id === 'directory:tests'));

  const api = idx.get('package', 'package:apps/api');
  const apiGraph = projectGraph({ snapshot: physicalSnapshot, idx, focus: api });
  assert.deepEqual(apiGraph.nodes.map((node) => node.id), ['directory:apps%2Fapi%2Fsrc']);
  const src = idx.get('directory', 'directory:apps%2Fapi%2Fsrc');
  const srcGraph = projectGraph({ snapshot: physicalSnapshot, idx, focus: src });
  assert.deepEqual(
    new Set(srcGraph.nodes.map((node) => node.id)),
    new Set(['file:apps/api', 'directory:apps%2Fapi%2Fsrc%2Froutes'])
  );
  const route = idx.get('file', apiRoute.id);
  assert.deepEqual(
    ancestry(route, idx).map((item) => item.id),
    [
      'repository',
      'package:apps/api',
      'directory:apps%2Fapi%2Fsrc',
      'directory:apps%2Fapi%2Fsrc%2Froutes',
      'file:api-route',
    ]
  );
  assert.deepEqual(new Set(memberIds(src, physicalSnapshot)), new Set(['file:apps/api', 'file:api-route']));

  const semanticAnalysis = {
    groups: appFiles.slice(0, 3).map((file, index) => ({
      id: `group:feature-${index}`,
      title: `Feature ${index}`,
      parentId: 'repository',
      fileIds: [file.id],
      stale: false,
    })),
    roles: [],
    relationships: [],
  };
  const semanticIdx = buildIndex(physicalSnapshot, semanticAnalysis);
  const semantic = projectGraph({
    snapshot: physicalSnapshot,
    analysis: semanticAnalysis,
    idx: semanticIdx,
    focus: semanticIdx.root,
    mode: 'semantic',
    maxNodes: 4,
  });
  for (const group of semanticAnalysis.groups)
    assert.ok(semantic.nodes.some((node) => node.id === group.id));

  const scopedSemantic = projectGraph({
    snapshot: physicalSnapshot,
    analysis: semanticAnalysis,
    idx: semanticIdx,
    focus: semanticIdx.root,
    mode: 'semantic',
    overlay: {
      included: [appFiles[3].id],
      excluded: [],
      added: [],
      removed: [],
      findings: [],
      evaluations: [],
      dependencyContext: [],
    },
    maxNodes: 4,
  });
  assert.deepEqual(
    new Set(scopedSemantic.nodes.map((node) => node.id)),
    new Set(['package:apps/web', ...semanticAnalysis.groups.map((group) => group.id)])
  );
});

test('verification fixture links remain available under Fixtures and All files', () => {
  const subject = structuredClone(snapshot);
  subject.files[0].path = 'web/verification/fixtures.mjs';
  const idx = buildIndex(subject, analysis);
  const link = purpose => projectGraph({snapshot:subject, analysis, idx, focus:idx.root, purpose})
    .edges.find(edge => edge.members.includes('edge:web-api'));
  assert.equal(link('application'), undefined);
  assert.equal(link('fixtures').purposeCounts.fixtures, 1);
  assert.equal(link('all').purposeCounts.fixtures, 1);
});

test('application view hides a test-only import without hiding the investigated API contract', () => {
  const subject = structuredClone(snapshot);
  subject.files[0].path = 'src/web/app.test.ts';
  const idx = buildIndex(subject, analysis);
  const options = {snapshot:subject, analysis, idx, focus:idx.root};
  const main = projectGraph({...options, purpose:'application'});
  assert.ok(main.edges.some(edge => edge.origin === 'agent'));
  assert.ok(!main.edges.some(edge => edge.members.includes('edge:web-api')));
  const all = projectGraph({...options, purpose:'all'});
  const tests = all.edges.find(edge => edge.members.includes('edge:web-api'));
  assert.equal(tests.purposeCounts.tests,1);
  assert.match(edgeDisplayLabel(tests), /tests only/i);
  assert.equal(subject.edges.length,3);
});
