import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIndex } from '../src/web/items.js';
import { renderLens, gapReview } from '../src/web/lenses.js';
import { inspector } from '../src/web/inspector.js';
import { queryWorkspace, workspaceMetadata } from '../src/server/query.js';

function fixture() {
  const file = path => ({
    id: 'file:' + encodeURIComponent(path), path, supported: true, language: 'typescript',
    symbols: [], exports: [], analysisStatus: 'parsed'
  });
  const callers = Array.from({ length: 112 }, (_, n) => file(`src/client/${String(n).padStart(3, '0')}.ts`));
  const handler = file('src/api/handler.ts');
  const guide = file('docs/guide.md');
  const snapshot = { name: 'fixture', files: [...callers, handler, guide], components: [], packages: [],
    edges: callers.map((f, i) => ({
      id: `edge:${i}`, sourceId: f.id, targetId: handler.id, kind: 'import', specifier: '../api/handler.js',
      line: 1, resolution: 'internal'
    })) };
  const client = 'directory:src%2Fclient', api = 'directory:src%2Fapi';
  const evidence = [{ fileId: guide.id, startLine: 1, endLine: 2 }];
  const role = { nodeId: client, title: 'Request the handler result', responsibility: 'The client calls the handler.', basis: 'inferred', evidence };
  const rel = { id: 'relationship:route', sourceId: client, targetId: api, operation: 'route()', type: 'call',
    description: 'Invoke the handler', basis: 'inferred', inputs: [], outputs: ['Result'], effects: [], errors: [], evidence };
  const agentAnalysis = { groups: [], roles: [role], relationships: [rel], assessments: [] };
  const scopedRule = (id, fileId) => ({ rule: { id, title: id, categories: ['Codebase', 'Static analysis'], requirement: 'Use the interface' },
    evaluation: { scope: [{ fileId, status: 'applies', reason: 'Included' }], evaluations: [] } });
  const view = { snapshot, agentAnalysis, rules: [scopedRule('handler-rule', handler.id), scopedRule('documentation-only-rule', guide.id)] };
  return { view, idx: buildIndex(snapshot, agentAnalysis), client, rel };
}

test('reviewing gaps counts each import once, including workspace references and uncertain loads', () => {
  const { view, idx } = fixture();
  const edges = view.snapshot.edges;
  const kinds = ['workspace-unresolved', 'missing-config', 'relative-unresolved', 'computed'];
  for (const [i, resolutionKind] of kinds.entries()) Object.assign(edges[i], {
    resolution: 'unresolved', resolutionKind, targetId: null, specifier: 'missing-' + i,
  });
  edges[0].moduleLoad = edges[4].moduleLoad = 'uncertain';
  edges[1].reason = 'no-importer-config';
  view.snapshot.coverage = { unresolvedInternal: 2, unresolvedWorkspace: 1, unresolvedConfig: 1,
    computedReferences: 1, uncertainModuleLoads: 2 };
  const overview = inspector(view, idx.root, idx);
  assert.match(overview, /3 unresolved literal references/);
  assert.match(overview, /Review dependency gaps/);
  const lens = options => renderLens(view, 'Static analysis', idx.root, idx, options);
  const gaps = lens({ resolution: 'gaps' });
  assert.match(gaps, /Needs review · 5/);
  assert.match(gaps, /Unresolved literals · 3/);
  const literal = lens({ resolution: 'literals' });
  assert.match(literal,/1–3 of 3 matched/);
  assert.doesNotMatch(literal,/missing-3/);
  const query = opts => queryWorkspace(view,{collection:'edges', ...opts});
  assert.equal(query({resolution:'gaps'}).total,5);
  assert.equal(query({resolution:'literals'}).total,3);
  assert.equal(query({resolution:'computed'}).total,1);
  edges[1].from = 'tests/alias.test.ts';
  const testOnly = query({resolution:'literals',purpose:'tests'});
  assert.deepEqual(testOnly.items.map(item => item.id),[edges[1].id]);
  assert.throws(() => query({resolution:'bad'}),/resolution filter/);
  assert.throws(() => query({purpose:'bad'}),/source purpose/);
  assert.match(gaps, /Uncertain runtime · 2/);
  assert.match(gaps, /Other internal imports · 1/);
  assert.match(gaps, /Workspace packages · 1/);
  assert.match(gaps, /1–5 of 5 matched/);
  const config = lens({ resolution: 'config', filter: 'missing-1' });
  assert.match(config, /No project covers this file/);
  assert.match(config, /1–1 of 1 matched/);
  assert.doesNotMatch(config, /missing-0/);
  assert.match(lens({ resolution: 'config', filter: 'missing-0' }), /No matches in this selection/);
  assert.match(lens({ resolution: 'all', pages: { edges: 2 } }), /81–112 of 112 matched/);
});

test('reviewing a locked test dependency preserves uncertainty and reopens on changed evidence', t => {
  const {view, idx} = fixture();
  const storage = new Map();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => before ? Object.defineProperty(globalThis, 'localStorage', before) : delete globalThis.localStorage);
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
    setItem:(id,v) => storage.set(id,v), getItem:id => storage.get(id), removeItem:id => storage.delete(id),
  }});
  const record = view.snapshot.edges[0];
  const source = idx.files.get(record.sourceId);
  source.reviewHash = 'first';
  Object.assign(record, {resolution:'external', targetId:null, externalKind:'locked-ancestor-package',
    configurationContextIncomplete:true, declaredIn:'package.json', reason:'no-importer-config'});
  const get = () => gapReview(view,idx,[record]);
  get().save('Checked the test manifest');
  const html = renderLens(view,'Static analysis',idx.root,idx,{resolution:'config'});
  assert.match(html,/Checked the test manifest/);
  assert.match(html,/matched in pnpm-lock.yaml/);
  assert.match(html,/Needs review · 1/);
  view.stateRevision = 'later';
  assert.equal(get().note,'Checked the test manifest');
  source.reviewHash = 'updated';
  assert.equal(get().note,undefined);
  view.rules[0].evaluation.scope.push({fileId:source.id,status:'applies'});
  view.verificationRuleFingerprints = {'handler-rule':'v1'};
  get().save('Reviewed again');
  view.verificationRuleFingerprints['handler-rule'] = 'v2';
  assert.equal(get().note,undefined);
});

test('lens pages and searches cover every selected file and import', () => {
  const { view, idx, client } = fixture();
  const target = idx.getAny(client);
  for (const [lens, list] of [['Codebase', 'files'], ['Static analysis', 'edges']]) {
    const render = opts => renderLens(view, lens, target, idx, opts);
    assert.match(render({}), /1–40 of 112 matched · 72 remaining/);
    assert.match(render({ pages: { [list]: 2 } }), /81–112 of 112 matched · 0 remaining/);
    assert.match(render({ pages: { [list]: 2 } }), /src\/client\/111.ts/);
    assert.match(render({ filter: '111.ts' }), /1–1 of 1 matched/);
  }
  assert.match(renderLens(view, 'Codebase', target, idx), /Request the handler result/);
  assert.match(renderLens(view, 'Static analysis', target, idx), /route\(\)/);
  assert.match(inspector(view, target, idx), /The client calls the handler/);
});

test('directory relationship shows both endpoints and its citation while rules follow subjects', () => {
  const { view, idx, rel } = fixture();
  const item = idx.getAny(rel.id);
  for (const lens of ['Codebase', 'Static analysis', 'Prose']) {
    const html = renderLens(view, lens, item, idx);
    assert.match(html, /114 inventoried context files/);
    if (lens === 'Prose') assert.match(html, /docs\/guide.md:1/);
    else assert.match(html, /handler-rule/);
    assert.doesNotMatch(html, /documentation-only-rule/);
  }
  const html = inspector(view, item, idx);
  assert.match(html, /Invoke the handler/);
  assert.match(html, /docs\/guide.md:1/);
  assert.match(html, /handler-rule/);
  assert.doesNotMatch(html, /documentation-only-rule/);
});

test('rule cards count each evaluation status and governed files that were not checked', () => {
  const { view, idx, client } = fixture();
  const rule = view.rules[0];
  const selectedFiles = idx.filesForNode(client);
  rule.evaluation.scope = selectedFiles.slice(0, 4).map(fileId => ({ fileId, status: 'applies', reason: 'Included' }));
  rule.evaluation.evaluations = [
    { fileId: selectedFiles[0], status: 'no-violation-found', statusLabel: 'No violation found' },
    { fileId: selectedFiles[1], status: 'no-violation-found', statusLabel: 'No violation found' },
    { fileId: selectedFiles[2], status: 'not-evaluated', statusLabel: 'Not evaluated' },
  ];
  const html = renderLens(view, 'Codebase', idx.getAny(client), idx);
  assert.match(html, /4 governed/);
  assert.match(html, /2 no violation found/);
  assert.equal((html.match(/2 not evaluated/g) ?? []).length, 1);
});

test('a selected structural connection names each route before related dependencies', () => {
  const { view, idx, client } = fixture();
  view.snapshot.edges[0].bindings = [{ name: 'loadHandler' }];
  view.snapshot.edges[0].moduleLoad = 'runtime';
  const connection = {
    id: 'connection:client-handler', kind: 'connection', title: 'Client to handler',
    record: { origin: 'extracted', source: client, target: 'directory:src%2Fapi',
      members: [view.snapshot.edges[0].id], count: 1, type: 'runtime import' },
  };
  const html = renderLens(view, 'Static analysis', connection, idx);
  assert.match(html, /Selected connection <small>1<\/small>/);
  assert.match(html, /src\/client\/000\.ts → src\/api\/handler\.ts/);
  assert.match(html, /Runtime import · loadHandler · line 1/);
  assert.match(html, /Related extracted dependencies <small>111<\/small>/);
  assert.ok(html.indexOf('Selected connection') < html.indexOf('Related extracted dependencies'));
});

test('a selected investigated relationship keeps other endpoint relationships as context', () => {
  const { view, idx, rel } = fixture();
  view.agentAnalysis.relationships.push({
    ...rel, id: 'relationship:related', operation: 'validate()', description: 'Validate the handler result.',
  });
  const html = renderLens(view, 'Static analysis', idx.getAny(rel.id), idx);
  assert.match(html, /Selected connection <small>1<\/small>/);
  assert.match(html, /route\(\)/);
  assert.match(html, /Related investigated connections <small>1<\/small>/);
  assert.match(html, /validate\(\)/);
});

test('lenses retain deferred declaration totals and the names of both functions in a call', () => {
  const { view, rel } = fixture();
  const [client, api] = view.snapshot.files;
  const symbol = name => ({ id: 'symbol:' + name, kind: 'function', name, startLine: 1, endLine: 1 });
  client.symbols = [symbol('receipt')];
  client.symbolCount = 3;
  api.symbols = [symbol('readReceipt')];
  Object.assign(rel, { sourceId: client.symbols[0].id, targetId: api.symbols[0].id });
  const idx = buildIndex(view.snapshot, view.agentAnalysis);
  assert.match(renderLens(view, 'Codebase', idx.getAny(client.id), idx), /3 declarations/);
  const rendered = renderLens(view, 'Static analysis', idx.getAny(rel.id), idx);
  assert.match(rendered, /receipt \(src\/client\/000.ts\) → readReceipt \(src\/client\/001.ts\)/);
});

test('A method shared by a handler and adapter names both files in the inspector and lens heading', () => {
  const { view, rel } = fixture();
  const [handler, adapter] = view.snapshot.files;
  for (const file of [handler, adapter]) {
    file.symbols = [{ id: 'symbol:' + file.id, kind: 'function', name: 'getReceipt', startLine: 1, endLine: 1 }];
  }
  Object.assign(rel, { type: 'call', sourceId: handler.symbols[0].id, targetId: adapter.symbols[0].id });
  const idx = buildIndex(view.snapshot, view.agentAnalysis);
  const selection = idx.getAny(rel.id);
  for (const html of [inspector(view, selection, idx), renderLens(view, 'Static analysis', selection, idx)]) {
    assert.match(html, /getReceipt in 000\.ts calls getReceipt in 001\.ts/);
    assert.doesNotMatch(html, /getReceipt calls getReceipt/);
  }
});

test('Filtering by a test command retains failed case details and searching by case ID finds the run', () => {
  const { view, idx } = fixture();
  view.verificationRuns = [{ id: 'check', status: 'failed', command: 'npm run checkout',
    scope: { kind: 'repository', fileIds: [], ruleIds: [] },
    testCases: [{ id: 'case:lookup', title: 'Retrieve receipt', status: 'failed', fileId: view.snapshot.files[0].id }] }];
  for (const filter of ['npm run checkout', 'case:lookup']) {
    const html = renderLens(view, 'Verification', idx.root, idx, { filter });
    assert.match(html, /Retrieve receipt/);
  }
});

test('agent and browser describe a computed reference even when all literal references resolve', () => {
  const { view, idx } = fixture();
  Object.assign(view.snapshot, {
    coverage: { unresolvedInternal: 0, unresolvedConfig: 0, computedReferences: 1 },
    literalResolutionComplete: true, dependencyResolutionComplete: false, warnings: [],
  });
  const metadata = workspaceMetadata(view);
  assert.equal(metadata.literalResolutionComplete, true);
  assert.equal(metadata.dependencyResolutionComplete, false);
  assert.match(metadata.resolutionSummary, /1 computed reference remains unknown/);
  assert.ok(inspector(view, idx.root, idx).includes(metadata.resolutionSummary));
});

test('edge inspector and agent query expose uncertainty about the importing environment', () => {
  const { view, idx } = fixture();
  const edge = view.snapshot.edges[0];
  Object.assign(edge, {
    targetId: null, resolution: 'unresolved', reason: 'conditional-environment-unknown',
    conditionContext: {
      moduleResolution: 'unknown', moduleFormat: 'unknown', moduleFormatSource: 'unknown',
      referenceMode: 'unknown', uncertaintyReason: 'no-importer-config', selectionCertain: false,
    },
  });
  const result = queryWorkspace(view, { collection: 'edges', limit: 1 });
  assert.equal(result.items[0].conditionContext.selectionCertain, false);
  const html = inspector(view, idx.getAny(edge.id), idx);
  assert.match(html, /Importing environment/);
  assert.match(html, /No importer config/);
});

test('inspector and lenses surface roles and connections for every supported architectural level', () => {
  const { view, client } = fixture();
  const file = view.snapshot.files[0];
  const handler = view.snapshot.files.at(-2);
  const symbol = { id: 'symbol:read', kind: 'function', name: 'read', startLine: 1, endLine: 2, parameters: [] };
  file.symbols = [symbol];
  const area = { path: 'src/client', name: 'client', fileIds: [file.id] };
  view.snapshot.components = [{ ...area, id: 'component:client' }];
  view.snapshot.packages = [{ ...area, id: 'package:client' }];
  const evidence = [{ fileId: file.id, startLine: 1, endLine: 2 }];
  view.agentAnalysis.groups = [{ ...area, id: 'group:client', title: 'Client feature', parentId: 'repository', evidence }];
  const nodes = ['package:client', 'component:client', client, file.id, symbol.id, 'group:client'];
  view.agentAnalysis.roles = nodes.map(nodeId => ({
    nodeId, title: 'Role of ' + nodeId, responsibility: 'Read the result.', basis: 'inferred', evidence,
  }));
  view.agentAnalysis.relationships = nodes.map((sourceId, i) => ({
    id: 'relationship:read-' + i, type: 'call', sourceId, targetId: handler.id,
    operation: 'operation-' + i, description: 'Read the result.', basis: 'inferred', evidence,
  }));
  const idx = buildIndex(view.snapshot, view.agentAnalysis);
  for (const [i, id] of nodes.entries()) {
    const item = idx.getAny(id);
    assert.ok(inspector(view, item, idx).includes('Role of ' + id), id);
    assert.ok(renderLens(view, 'Codebase', item, idx).includes('Role of ' + id), id);
    assert.ok(renderLens(view, 'Static analysis', item, idx).includes('operation-' + i), id);
  }
});

test('Verification lens separates imported runs, stale snapshots, discovered tests, and assessments', () => {
  const { view, idx, client } = fixture();
  view.snapshot.revision = 'snapshot:current';
  const selectedFile = view.snapshot.files[0];
  const unrelatedFile = view.snapshot.files.at(-2);
  const run = (value) => ({
    schemaVersion: 1,
    id: value.id,
    repositoryId: 'repository:fixture',
    snapshotRevision: value.snapshotRevision ?? view.snapshot.revision,
    command: value.command,
    status: value.status,
    scope: value.scope,
    importedAt: '2026-12-02T12:00:00.000Z',
    importedStateRevision: 'state:one',
  });
  view.verificationRuns = [
    run({
      id: 'verification:repository', command: 'npm test', status: 'passed',
      scope: { kind: 'repository', fileIds: [], ruleIds: [], nodeId: 'repository' },
    }),
    run({
      id: 'verification:selected', command: 'npm test -- selected', status: 'failed',
      snapshotRevision: 'snapshot:old',
      scope: { kind: 'files', fileIds: [selectedFile.id], ruleIds: [], label: 'Selected client' },
    }),
    run({
      id: 'verification:unrelated', command: 'npm test -- unrelated', status: 'passed',
      scope: { kind: 'files', fileIds: [unrelatedFile.id], ruleIds: [], label: 'Unrelated API' },
    }),
  ];
  view.rules.push({
    rule: {
      id: 'verification-rule', title: 'Verification rule', categories: ['Verification'],
      requirement: 'Review the selected client.',
    },
    evaluation: { scope: [{ fileId: selectedFile.id, status: 'applies' }], evaluations: [] },
  });
  view.agentAnalysis.assessments.push({
    ruleId: 'verification-rule', fileIds: [selectedFile.id], assessment: 'not-evaluated',
    reasoning: 'A coding-agent assessment is not a test run.', evidence: [], stale: false,
  });

  view.verificationRuns[0].sourceUrl = 'https://ci.example.test/7';
  view.verificationRuns[0].sourceCommit = 'b'.repeat(40);
  const selected = renderLens(view, 'Verification', idx.getAny(client), idx);
  assert.match(selected, /href="https:\/\/ci\.example\.test\/7"/);
  assert.ok(selected.includes(view.verificationRuns[0].sourceCommit));
  assert.match(selected, /Recorded execution results <small>2<\/small>/);
  assert.match(selected, /Repository run/);
  assert.match(selected, /Current source snapshot/);
  assert.match(selected, /Selected client/);
  assert.match(selected, /Older source snapshot/);
  assert.match(selected, /Failed/);
  assert.doesNotMatch(selected, /npm test -- unrelated/);
  assert.match(selected, /discovered test candidates, not execution results/i);
  assert.match(selected, /Agent assessment/);
  assert.match(selected, /not a test run/);

  const repositoryWide = renderLens(view, 'Verification', idx.root, idx, { repositoryWide: true });
  assert.match(repositoryWide, /npm test -- unrelated/);
});

test('focused Verification freshness follows only the selected rule in a multi-rule run', () => {
  const { view, idx, client } = fixture();
  view.snapshot.revision = 'snapshot:current';
  const selectedFile = view.snapshot.files[0];
  view.rules.push({
    rule: {
      id: 'verification-rule', title: 'Verification rule', categories: ['Verification'],
      requirement: 'Verify the selected client.',
    },
    evaluation: {
      included: [selectedFile.id], excluded: [], status: 'not-evaluated', findings: [],
      scope: [{ fileId: selectedFile.id, status: 'applies', reason: 'Included' }],
      evaluations: [],
    },
  });
  view.verificationRuns = [{
    schemaVersion: 1,
    id: 'verification:multi-rule',
    repositoryId: 'repository:fixture',
    snapshotRevision: view.snapshot.revision,
    command: 'npm test -- selected',
    status: 'passed',
    scope: {
      kind: 'files', fileIds: [selectedFile.id],
      ruleIds: ['verification-rule', 'other-rule'], label: 'Selected client',
    },
    importedAt: '2026-12-02T12:00:00.000Z',
    importedStateRevision: 'state:one',
    staleRuleIds: ['other-rule'],
    untrackedRuleIds: [],
  }];

  const render = () => renderLens(
    view, 'Verification', idx.getAny(client), idx, { ruleId: 'verification-rule' }
  );
  assert.match(render(), /Current source and rules/);
  assert.doesNotMatch(render(), /Linked rule changed/);

  view.verificationRuns[0].staleRuleIds = ['verification-rule'];
  assert.match(render(), /Linked rule changed/);
});

test('Verification lens keeps a compact exact-node execution visible for a large area', () => {
  const { view, idx, client } = fixture();
  view.verificationRuns = [{
    id: 'verification:large-client',
    status: 'passed',
    command: 'node client-check.mjs',
    snapshotRevision: view.snapshot.revision,
    importedAt: '2026-12-12T10:00:00Z',
    scope: {
      kind: 'files',
      nodeId: client,
      memberCount: 630,
      membershipFingerprint: 'sha256:' + 'a'.repeat(64),
      fileIds: [],
      ruleIds: [],
      label: 'Client application',
    },
    testCases: [],
  }];
  const html = renderLens(view, 'Verification', idx.getAny(client), idx);
  assert.match(html, /node client-check\.mjs/);
  assert.match(html, /Client application · 630 files/);
  assert.match(html, /Exact node scope · 630 files/);
  const fileView = file => renderLens(view,'Verification',idx.getAny(file.id),idx);
  assert.match(fileView(view.snapshot.files[0]), /1 scope file overlaps/);
  assert.doesNotMatch(fileView(view.snapshot.files.at(-1)), /client-check/);
  view.verificationRuns[0].staleMembership = true;
  assert.match(renderLens(view,'Verification',idx.getAny(client),idx), /Scope membership changed/);
  assert.doesNotMatch(fileView(view.snapshot.files[0]), /client-check/);
});
