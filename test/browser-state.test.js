import assert from 'node:assert/strict';
import test from 'node:test';

import { browserDetail, compactBrowserState } from '../src/server/browser-state.js';
import { createApp } from '../src/server/http.js';
import { ancestry, applyBrowserDetail, buildIndex } from '../src/web/items.js';
import { splitDependencyReferenceBindings } from '../src/dependency-description.js';
import { projectGraph } from '../src/web/graph.js';
import { browserDetailMatches, openingActionNeedsStatements, unpackEdges } from '../src/browser-transfer.js';
import { openingRoutes } from '../src/server/browser-overview.js';

test('Explore and Design select the same imported name even when a statement contains aliases and types', () => {
  const shared = { ...edge, bindings: [
    { imported: 'save', local: 'save' },
    { imported: 'get', local: 'readReceipt' },
    { imported: 'Receipt', local: 'Receipt', typeOnly: true },
  ] };
  const summary = compactBrowserState({ ...state, snapshot: { ...state.snapshot, edges: [shared] } });
  const ids = record => splitDependencyReferenceBindings(record).map(ref => ref.id);
  assert.deepEqual(ids(summary.snapshot.edges[0]), ids(shared));
});

const symbol = {
  id: 'symbol:load', name: 'load', qualifiedName: 'Reader.load', kind: 'method',
  startLine: 3, endLine: 12, signature: 'load(input: string): Promise<Result>',
  parameters: [{ name: 'input', type: 'string' }], returnType: 'Promise<Result>',
  documentation: 'Loads the result.',
};
const edge = {
  id: 'edge:reader-store', sourceId: 'file:reader', targetId: 'file:store', kind: 'import',
  resolution: 'internal', typeOnly: false, moduleLoad: 'uncertain',
  moduleLoadReason: 'Compiler emit could not be established.', specifier: './store.js', line: 1,
  bindings: [{ imported: 'store', local: 'store', typeOnly: false, explicitTypeOnly: false }],
  conditionContext: { moduleResolution: 'NodeNext', moduleFormat: 'esm' },
};
const state = {
  repositoryId: 'repository:fixture', stateRevision: 'state:1',
  snapshot: {
    name: 'fixture', root: 'C:\\fixture', revision: 'sha256:fixture',
    compiler: { scannerVersion: '5.9.3', subjectDeclaration: '6.0.0' },
    packages: [],
    components: [{ id: 'component:src', name: 'src', path: 'src', fileIds: ['file:reader', 'file:store'] }],
    files: [
      { id: 'file:reader', path: 'src/reader.ts', componentId: 'component:src', supported: true,
        readable: true, size: 400, language: 'typescript', analysisStatus: 'parsed',
        analysisComplete: true, symbols: [symbol], exports: [{ name: 'Reader', kind: 'named' }],
        edgeIds: [edge.id], configContext: { path: 'tsconfig.json', status: 'loaded' } },
      { id: 'file:store', path: 'src/store.ts', componentId: 'component:src', supported: true,
        readable: true, size: 100, language: 'typescript', analysisStatus: 'parsed',
        analysisComplete: true, symbols: [], exports: [], edgeIds: [] },
    ],
    edges: [edge], warnings: [], coverage: { inventoriedFiles: 2 },
  },
  agentAnalysis: { groups: [], roles: [], relationships: [], assessments: [] }, rules: [],
  verificationRuns: [{ id: 'verification:1', status: 'passed' }],
};

test('compact browser state preserves navigation identities and completeness without heavy detail', () => {
  const compact = compactBrowserState(state);
  const file = compact.snapshot.files[0];
  const compactEdge = compact.snapshot.edges[0];
  assert.equal(compact.snapshot.compiler.subjectDeclaration, '6.0.0');
  assert.equal(compact.snapshot.declarationCount, 1);
  assert.equal(compact.snapshot.importReferenceCount, 1);
  assert.equal(compact.snapshot.files.length, state.snapshot.files.length);
  assert.equal(compact.snapshot.edges.length, state.snapshot.edges.length);
  assert.equal(file.symbols.length, 0);
  assert.deepEqual(compact.snapshot.coverage, state.snapshot.coverage);
  assert.deepEqual(compact.verificationRuns, state.verificationRuns);
  assert.deepEqual(compact.verificationHistory, {
    total: 1, returned: 1, nextOffset: null, hasMore: false, limit: 20,
  });
  assert.equal(file.symbolCount, 1);
  assert.equal(file.exportCount, 1);
  assert.equal(compactEdge.id, edge.id);
  assert.deepEqual(compactEdge.bindingNames, ['store']);
  assert.equal(compactEdge.moduleLoad, 'uncertain');
  assert.equal(compactEdge.moduleLoadReason, undefined);
  assert.equal(compactEdge.conditionContext, undefined);
  assert.equal(compact.browser.staged, true);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(state).length);
});

test('compact browser state pages bulky execution history without pruning persisted evidence', () => {
  const fixture = structuredClone(state);
  fixture.verificationRuns = Array.from({ length: 1000 }, (_, index) => ({
    id: `verification:${index}`,
    command: `node test-${index}.mjs`,
    status: index % 7 ? 'passed' : 'failed',
    summary: 'x'.repeat(800),
    scope: { kind: 'repository', fileIds: [], ruleIds: [] },
    testCases: Array.from({ length: 10 }, (__, caseIndex) => ({
      id: `case:${index}:${caseIndex}`, title: `Case ${caseIndex}`, status: 'passed',
      fileId: 'file:reader', detail: 'y'.repeat(200),
    })),
  }));
  fixture.agentAnalysis = { evidenceLinks: [{ kind: 'test-assertion', testCase: 'Case 5' }] };
  const compact = compactBrowserState(fixture);
  const latest = compact.verificationRuns.at(-1);
  assert.equal(latest.casesDeferred, true);
  assert.equal(latest.caseCount, 10);
  assert.deepEqual(latest.caseFileIds, ['file:reader']);
  assert.deepEqual(latest.testCases.map(item => item.title), ['Case 5'],
    'The opening map only needs named outcomes that could match a Poteto assertion');
  assert.deepEqual(compact.verificationRuns.map(run => run.id),
    fixture.verificationRuns.slice(-20).map(run => run.id));
  assert.deepEqual(compact.verificationHistory, {
    total: 1000, returned: 20, nextOffset: 20, hasMore: true, limit: 20,
  });
  const fullBytes = Buffer.byteLength(JSON.stringify(fixture));
  const compactBytes = Buffer.byteLength(JSON.stringify(compact));
  assert.ok(compactBytes < fullBytes / 20, `${compactBytes} should be below 5% of ${fullBytes}`);
  const recompacted = compactBrowserState({
    ...fixture,
    verificationRuns: compact.verificationRuns,
    verificationHistory: compact.verificationHistory,
  });
  assert.deepEqual(recompacted.verificationRuns, compact.verificationRuns);
  assert.deepEqual(recompacted.verificationHistory, compact.verificationHistory);
});

test('compact browser state accepts summarized rule relationships and compacts detailed ones', () => {
  const summarized = structuredClone(state);
  summarized.relationships = {
    overlaps: [{ ruleIds: ['first', 'second'], fileCount: 12 }],
    conflicts: [{ ruleIds: ['first', 'second'], sourceFileCount: 12, targetFileCount: 3 }],
    potentialConflicts: [],
  };
  assert.deepEqual(compactBrowserState(summarized).relationships, summarized.relationships);

  const detailed = structuredClone(state);
  detailed.relationships = {
    overlaps: [{ ruleIds: ['first', 'second'], fileIds: ['file:reader', 'file:store'] }],
    conflicts: [{
      ruleIds: ['first', 'second'],
      sourceFileIds: ['file:reader', 'file:store'],
      targetFileIds: ['file:store'],
    }],
    potentialConflicts: [],
  };
  const compact = compactBrowserState(detailed).relationships;
  assert.deepEqual(compact.overlaps, [{ ruleIds: ['first', 'second'], fileCount: 2 }]);
  assert.equal(compact.conflicts[0].sourceFileCount, 2);
  assert.equal(compact.conflicts[0].targetFileCount, 1);
  assert.equal('sourceFileIds' in compact.conflicts[0], false);
  assert.equal('targetFileIds' in compact.conflicts[0], false);
});

test('compact browser state retains only declaration identities used by saved analysis', () => {
  const fixture = structuredClone(state);
  fixture.agentAnalysis.roles = [{ nodeId: symbol.id, title: 'Reader', responsibility: 'Loads records.' }];
  const compact = compactBrowserState(fixture);
  assert.deepEqual(compact.snapshot.files[0].symbols.map(item => item.id), [symbol.id]);
  assert.equal(compact.snapshot.files[0].symbols[0].signature, undefined);
  assert.deepEqual(compact.snapshot.files[1].symbols, []);
});

test('a method cited only by an evidence link keeps its parent on the opening map', () => {
  const fixture = structuredClone(state);
  const parent = {...symbol, id:'symbol:Reader', kind:'class', name:'Reader'};
  fixture.snapshot.files[0].symbols = [parent, {...symbol, parentId:parent.id}, {...symbol, id:'symbol:unrelated'}];
  fixture.agentAnalysis.evidenceLinks = [{nodeId:symbol.id}];
  assert.deepEqual(compactBrowserState(fixture).snapshot.files[0].symbols.map(item => item.id),
    [parent.id, symbol.id]);
});

test('a file detail opens a class with its declared methods and leaves unrelated functions outside', () => {
  const fixture = structuredClone(state);
  const [reader] = fixture.snapshot.files;
  const owner = { id: 'symbol:Reader', name: 'Reader', kind: 'class', startLine: 1, endLine: 15 };
  const method = { ...symbol, parentId: owner.id };
  const outside = { id: 'symbol:outside', name: 'outside', kind: 'function', startLine: 16, endLine: 17 };
  reader.symbols = [owner, method, outside];
  const { snapshot, agentAnalysis: analysis } = compactBrowserState(fixture);
  const idx = buildIndex(snapshot, analysis);
  applyBrowserDetail(browserDetail(fixture, {
    kind: 'file', id: reader.id, revision: fixture.snapshot.revision,
  }), idx.get('file', reader.id), idx);
  const graph = (id) => projectGraph({ snapshot, analysis, idx, focus: idx.getAny(id) });
  const fileLevel = graph(reader.id);
  assert.equal(fileLevel.nodes.find((node) => node.id === owner.id).childLabel, '1 declaration');
  assert.deepEqual(
    fileLevel.nodes.filter((node) => node.kind === 'symbol').map((node) => node.id),
    [owner.id, outside.id],
  );
  assert.equal(fileLevel.nodes.find((node) => node.id === reader.id).childLabel, '2 declarations');
  const inside = graph(owner.id);
  assert.ok(inside.nodes.some((node) => node.id === method.id && node.childCount === 0));
  assert.ok(!inside.nodes.some((node) => node.id === outside.id));
  assert.deepEqual(ancestry(idx.getAny(method.id), idx).slice(-3).map((item) => item.id), [reader.id, owner.id, method.id]);
});

test('browser details return one revision-pinned declaration or dependency contract', () => {
  const selectedSymbol = browserDetail(state, { kind: 'symbol', id: symbol.id, revision: state.snapshot.revision });
  assert.deepEqual(selectedSymbol.symbol, { ...symbol, detailState: 'full' });
  assert.equal(selectedSymbol.fileId, 'file:reader');
  const selectedFile = browserDetail(state, { kind: 'file', id: 'file:reader', revision: state.snapshot.revision });
  assert.equal(selectedFile.file.configContext.path, 'tsconfig.json');
  assert.equal(selectedFile.file.symbols.length, 1);
  assert.equal(selectedFile.file.symbols[0].signature, undefined);
  assert.equal(selectedFile.file.symbolCount, 1);
  const selectedEdge = browserDetail(state, { kind: 'edge', id: edge.id, revision: state.snapshot.revision });
  assert.deepEqual(selectedEdge.edge.bindings, edge.bindings);
  assert.equal(selectedEdge.edge.moduleLoadReason, edge.moduleLoadReason);
  assert.throws(() => browserDetail(state, { kind: 'edge', id: edge.id, revision: 'sha256:stale' }), /snapshot changed/i);
});

test('file detail adds declaration identities before the selected declaration is hydrated', () => {
  const overview = compactBrowserState(state);
  const idx = buildIndex(overview.snapshot, overview.agentAnalysis);
  assert.equal(idx.get('symbol', symbol.id), undefined);
  applyBrowserDetail(browserDetail(state, {
    kind: 'file', id: 'file:reader', revision: state.snapshot.revision,
  }), idx.get('file', 'file:reader'), idx);
  const compactItem = idx.get('symbol', symbol.id);
  assert.equal(compactItem.record.signature, undefined);
  const detail = browserDetail(state, {
    kind: 'symbol',
    id: symbol.id,
    revision: state.snapshot.revision,
  });
  const hydrated = applyBrowserDetail(detail, compactItem, idx);
  assert.equal(hydrated, compactItem);
  assert.equal(hydrated.record.signature, symbol.signature);
  assert.equal(idx.files.get('file:reader').symbols.length, 1);
});

test('a large map opens on route counts and requests the exact pinned statements on drill-down', async t => {
  const large = structuredClone(state);
  const snapshot = large.snapshot;
  snapshot.inventoryRevision = 'inventory-1';
  snapshot.scannedAt = 'scan-1';
  snapshot.edges = Array.from({length:1600}, (_,n) => ({
    ...edge, id:'edge:reader:import:.%2Fstore.js:value:' + n, line:n + 1,
    bindings:[...edge.bindings, {imported:'submit',local:'place'}],
  }));
  const server = createApp({state:() => large, scan:async () => large, reloadRules:async () => {}, guard(data) {
    if (data.stateRevision !== large.stateRevision) throw new Error('Workspace changed');
  }});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const api = 'http://127.0.0.1:' + server.address().port + '/api/';
  const response = await fetch(api + 'browser-state?overview=1',{headers:{'X-Cthru-Viewer':'1'}});
  const overview = (await response.json()).snapshot;
  assert.equal(overview.edges.length, 0);
  assert.equal(overview.openingRoutes[0].count, 1600);
  const openedResponse = await fetch(api + 'open?overview=1', {
    method:'POST', headers:{'Content-Type':'application/json','X-Cthru-Viewer':'1'},
    body:JSON.stringify({path:'C:\\fixture',browser:true}),
  });
  assert.equal(openedResponse.status, 200);
  const opened = (await openedResponse.json()).snapshot;
  assert.equal(opened.edges.length, 0,
    'opening another checkout should return route counts instead of every statement');
  assert.equal(opened.openingRoutes[0].count, 1600);
  const switchedResponse = await fetch(api + 'updates?overview=1', {
    method:'POST', headers:{'Content-Type':'application/json','X-Cthru-Viewer':'1'},
    body:JSON.stringify({repositoryId:'repository:other',revision:'older',browser:true}),
  });
  assert.equal(switchedResponse.status, 200);
  const switched = (await switchedResponse.json()).snapshot;
  assert.equal(switched.edges.length, 0,
    'switching the active workspace should keep the route-count opening response');
  assert.equal(switched.openingRoutes[0].count, 1600);
  const detail = () => fetch(api + 'browser-edges',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({stateRevision:'state:1',inventoryRevision:'inventory-1',scannedAt:'scan-1'})});
  const loaded = unpackEdges(overview.files,await (await detail()).json());
  assert.deepEqual(loaded.map(item => item.id), snapshot.edges.map(item => item.id));
  assert.equal(loaded.at(-1).bindings[1].local, 'place');
  large.stateRevision = 'state:2';
  assert.equal((await detail()).ok,false);
  const groups = ['reader','store'].map(name => ({id:'group:'+name,title:name,
    fileIds:['file:'+name],parentId:'repository'}));
  const semantic = openingRoutes(snapshot,{groups});
  const idx = buildIndex(semantic,{groups});
  const model = projectGraph({snapshot:semantic,idx,analysis:{groups},mode:'semantic',focus:idx.root});
  assert.deepEqual(model.edges.map(e => [e.source,e.target,e.count,e.members]),
    [['group:reader','group:store',1600,[]]]);

  snapshot.edges.push({...edge, id:'edge:outside', sourceId:'file:outside'});
  large.snapshot = {...snapshot, inventoryRevision:'inventory-2', scannedAt:'scan-2'};
  const fallback = await fetch(api + 'browser-state?overview=1',{headers:{'X-Cthru-Viewer':'1'}});
  const packed = (await fallback.json()).snapshot;
  assert.equal(unpackEdges(packed.files, packed.edgeRows).at(-1).sourceId, 'file:outside',
    'an unowned endpoint falls back to packed statements without losing the reference');
});

test('opening route summaries defer statements until dependency drill-down', () => {
  for (const action of ['open', 'refresh', 'search', 'overview-areas', 'scan-settings', 'user-guide', 'graph-fit'])
    assert.equal(openingActionNeedsStatements(action), false, action);
  for (const action of ['select', 'drill', 'locate', 'page', 'resolution-filter', 'rule',
    'toggle-external', 'trace-workflow', 'graph-mode', 'review-change'])
    assert.equal(openingActionNeedsStatements(action), true, action);

  const fixture = structuredClone(state.snapshot);
  fixture.edges = [{...edge, resolutionKind:'stylesheet'}];
  assert.equal(openingRoutes(fixture).openingRoutes[0].resolutionKind, 'stylesheet');
});

test('lazy browser detail cannot hydrate a different repository with the same revision', () => {
  const expected = {repositoryId:'repository:fixture', snapshotRevision:'sha256:fixture'};
  assert.equal(browserDetailMatches(expected, expected), true);
  assert.equal(browserDetailMatches({...expected, repositoryId:'repository:other'}, expected), false);
  assert.equal(browserDetailMatches({...expected, snapshotRevision:'sha256:new'}, expected), false);
  assert.equal(browserDetailMatches({...expected, stateRevision:'state:old'},
    {...expected, stateRevision:'state:new'}), false);
});

test('browser endpoints share one compact snapshot and bounded detail service', async (t) => {
  const workspace = {
    state: () => state,
    guard: () => {},
  };
  const server = createApp(workspace);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const overviewResponse = await fetch(base + '/api/browser-state', {
    headers: { 'Accept-Encoding': 'identity' },
  });
  assert.equal(overviewResponse.status, 200);
  const overview = await overviewResponse.json();
  assert.equal(overview.snapshot.files[0].detailState, 'summary');
  assert.equal(overview.snapshot.files[0].symbols.length, 0);

  const fileResponse = await fetch(base + '/api/browser-detail', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: state.snapshot.revision, kind: 'file', id: 'file:reader' }),
  });
  assert.equal(fileResponse.status, 200);
  const fileDetail = await fileResponse.json();
  assert.equal(fileDetail.file.symbols[0].id, symbol.id);
  assert.equal(fileDetail.file.symbols[0].signature, undefined);

  const detailResponse = await fetch(base + '/api/browser-detail', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      revision: state.snapshot.revision,
      kind: 'symbol',
      id: symbol.id,
    }),
  });
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.snapshotRevision, overview.snapshot.revision);
  assert.equal(detail.symbol.signature, symbol.signature);
  assert.equal(detail.symbol.detailState, 'full');

  const staleResponse = await fetch(base + '/api/browser-detail', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 'sha256:older', kind: 'symbol', id: symbol.id }),
  });
  assert.equal(staleResponse.status, 409);
  assert.equal((await staleResponse.json()).code, 'SNAPSHOT_STALE');
});

test('workspace updates keep execution history bounded when the structural snapshot is reused', async (t) => {
  const fixture = structuredClone(state);
  fixture.verificationRuns = Array.from({ length: 45 }, (_, index) => ({
    id: `verification:${index}`, status: 'passed', summary: 'x'.repeat(200),
  }));
  const workspace = {
    state: () => fixture,
    guard: () => {},
    reloadRules: async () => {},
  };
  const server = createApp(workspace);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/updates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      repositoryId: fixture.repositoryId,
      revision: fixture.snapshot.revision,
      browser: true,
    }),
  });
  assert.equal(response.status, 200);
  const updates = await response.json();
  assert.equal(updates.snapshot, undefined);
  assert.equal(updates.verificationRuns.length, 20);
  assert.deepEqual(updates.verificationHistory, {
    total: 45, returned: 20, nextOffset: 20, hasMore: true, limit: 20,
  });
});
