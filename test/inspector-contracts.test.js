import assert from 'node:assert/strict';
import test from 'node:test';

import { buildIndex } from '../src/web/items.js';
import { inspector, moveInspectorDependencyPage, setInspectorDependencyFilter } from '../src/web/inspector.js';

function fixture() {
  const clientSymbol = {
    id: 'symbol:load-books', name: 'loadPrivateBooks', qualifiedName: 'loadPrivateBooks',
    kind: 'function', signature: 'loadPrivateBooks(): Promise<Book[]>',
    startLine: 2, endLine: 8, parameters: [], returnType: 'Promise<Book[]>',
  };
  const handlerSymbol = {
    id: 'symbol:list-books', name: 'listPrivateBooks', qualifiedName: 'listPrivateBooks',
    kind: 'function', signature: 'listPrivateBooks(): Promise<Book[]>',
    startLine: 3, endLine: 10, parameters: [], returnType: 'Promise<Book[]>',
  };
  const file = (id, path, symbols) => ({
    id, path, language: 'typescript', supported: true, analysisStatus: 'parsed',
    analysisComplete: true, symbols, exports: [],
  });
  const client = file('file:client', 'apps/web/home.ts', [clientSymbol]);
  const handler = file('file:handler', 'apps/api/routes.ts', [handlerSymbol]);
  const snapshot = {
    name: 'contracts', revision: 'snapshot:one', scannedAt: '2026-12-03T12:00:00.000Z',
    languageFamily: 'JavaScript/TypeScript', files: [client, handler], components: [], packages: [], edges: [],
  };
  const clientEvidence = [{ fileId: client.id, startLine: 2, endLine: 8 }];
  const handlerEvidence = [{ fileId: handler.id, startLine: 3, endLine: 10 }];
  const api = {
    id: 'relationship:private-books', type: 'api', sourceId: clientSymbol.id,
    targetId: handlerSymbol.id, operation: 'GET /v1/private-books',
    description: 'Load the current user private books.', basis: 'documented', stale: false,
    inputs: ['Authenticated request'], outputs: ['PrivateBook[]'], effects: [], errors: ['401'],
    evidence: [...clientEvidence, ...handlerEvidence],
    contractSides: {
      source: { summary: 'The web client expects a list of private books.', evidence: clientEvidence },
      target: { summary: 'The API returns the authenticated user private books.', evidence: handlerEvidence },
    },
  };
  const analysis = { groups: [], roles: [], relationships: [api], assessments: [], evidenceLinks: [] };
  const view = { snapshot, agentAnalysis: analysis, rules: [], relationships: { overlaps: [], conflicts: [] } };
  return { view, analysis, snapshot, client, handler, clientSymbol, handlerSymbol, api };
}

test('function overloads remain visible as one declaration with alternate signatures', () => {
  const { view, snapshot, analysis, client, clientSymbol } = fixture();
  clientSymbol.overloads = [
    { signature: 'loadPrivateBooks(userId: string): Promise<Book[]>', line: 1, endLine: 1 },
    { signature: 'loadPrivateBooks(userId: number): Promise<Book[]>', line: 2, endLine: 2 },
  ];
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /Overload signatures · 2/);
  assert.match(html, /userId: string/);
  assert.match(html, /Declared at line 1/);
});

test('semantic groups show shared support without counting it as owned membership', () => {
  const { view, snapshot, analysis, client, handler } = fixture();
  const group = {
    id: 'group:checkout', title: 'Checkout', parentId: 'repository',
    fileIds: [client.id], supportingFileIds: [handler.id], evidence: [], stale: false,
  };
  analysis.groups = [group];
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(group.id), idx);
  assert.match(html, /Shared support · outside membership/);
  assert.match(html, /apps\/api\/routes\.ts/);
  assert.match(html, /containing 1 file/);
});

test('an unexplained node keeps extracted structure visible and names the missing investigation', () => {
  const { view, snapshot, analysis, client } = fixture();
  analysis.relationships = [];
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(client.id), idx);
  assert.match(html, /Purpose not yet investigated/);
  assert.match(html, /Prepare explanation request/);
  assert.match(html, /File structure/);
  assert.ok(html.indexOf('File structure') < html.indexOf('Contracts'));
  assert.match(html, /No source-backed contract recorded/);
  assert.match(html, /do not establish runtime communication/);
});

test('an unexplained function leads with usable declaration facts and one focused agent action', () => {
  const { view, snapshot, analysis, clientSymbol } = fixture();
  analysis.relationships = [];
  clientSymbol.parameters = [{ name: 'session', type: 'Session' }];
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /Known declaration/);
  assert.match(html, /loadPrivateBooks\(\): Promise&lt;Book\[\]&gt;/);
  assert.match(html, /apps\/web\/home\.ts:2–8/);
  assert.match(html, /session/);
  assert.match(html, /Promise&lt;Book\[\]&gt;/);
  assert.match(html, /Responsibility and runtime contract not investigated/);
  assert.match(html, /Ask coding agent to explain this function/);
  assert.match(html, /Reload analysis/);
  assert.equal((html.match(/data-action="agent-request"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /No source-backed contract recorded/);
  assert.ok(html.indexOf('Known declaration') < html.indexOf('Responsibility and runtime contract'));
});

test('the package inspector links skipped configuration in the selected area', () => {
  const { view, snapshot, analysis, client } = fixture();
  const config = { ...client, id: 'file:apps%2Fweb%2Ftsconfig.json', path: 'apps/web/tsconfig.json', symbols: [] };
  snapshot.files.push(config);
  snapshot.packages.push({ id: 'package:web', name: 'web', path: 'apps/web', fileIds: [client.id, config.id] });
  snapshot.warnings = [
    { code: 'config-extends-skipped', path: config.path, message: 'Skipped expo/tsconfig.base' },
    { code: 'config-extends-skipped', path: 'apps/api/tsconfig.json', message: 'Other project warning' },
  ];
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny('package:web'), idx);
  assert.match(html, /Compiler configuration needs investigation/);
  assert.match(html, /Skipped expo\/tsconfig.base/);
  assert.ok(html.includes(config.id));
  assert.doesNotMatch(html, /Other project warning/);
});

test('responsibilities remain separate from endpoint-attributed contracts', () => {
  const { view, snapshot, analysis, client, clientSymbol } = fixture();
  analysis.roles.push({
    nodeId: clientSymbol.id, title: 'Load private books',
    responsibility: 'Loads saved private books for the signed-in reader.', basis: 'inferred',
    inputs: ['Session'], outputs: ['Books'], effects: [], evidence: [{ fileId: client.id, startLine: 2, endLine: 8 }],
  });
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /> Responsibility</);
  assert.match(html, /Loads saved private books/);
  assert.match(html, /Role inputs/);
  assert.match(html, /Client expectation/);
  assert.match(html, /Provider contract/);
  assert.match(html, /apps\/web\/home\.ts:2/);
  assert.match(html, /apps\/api\/routes\.ts:3/);
  assert.match(html, /loadPrivateBooks\(\): Promise&lt;Book\[\]&gt;/);
  assert.ok(html.indexOf('<h4>Contracts</h4>') < html.indexOf('Extracted structure'));
});

test('a stale function explanation offers an explicit refresh workflow', () => {
  const { view, snapshot, analysis, client, clientSymbol } = fixture();
  analysis.relationships = [];
  analysis.roles.push({
    nodeId: clientSymbol.id,
    title: 'Load private books',
    responsibility: 'Loads saved private books.',
    basis: 'inferred',
    stale: true,
    evidence: [{ fileId: client.id, startLine: 2, endLine: 8 }],
  });
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /Explanation needs review/);
  assert.match(html, /Prepare updated explanation/);
  assert.match(html, /Reload analysis/);
  assert.match(html, /data-action="agent-request"/);
});

test('the target endpoint presents the same API record as a provided contract', () => {
  const { view, snapshot, analysis, handlerSymbol } = fixture();
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(handlerSymbol.id), idx);
  assert.match(html, /<strong>Provides<\/strong>/);
  assert.match(html, /Client expectation/);
  assert.match(html, /Provider contract/);
});

test('a target cited only by the client is targeted, not presented as a known provider', () => {
  const { view, snapshot, analysis, handlerSymbol, api } = fixture();
  api.contractSides = { source: api.contractSides.source };
  api.evidence = [...api.contractSides.source.evidence];
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(handlerSymbol.id), idx);
  assert.match(html, /<strong>Targeted by<\/strong>/);
  assert.doesNotMatch(html, /<strong>Provides<\/strong>/);
  assert.match(html, /Provider contract not investigated/);
  assert.match(html, /Investigate missing contract side/);
  assert.match(html, /data-action="contract-request"/);
});

test('a source with only provider evidence is outgoing, not presented as a verified client', () => {
  const { view, snapshot, analysis, clientSymbol, api } = fixture();
  api.contractSides = { target: api.contractSides.target };
  api.evidence = [...api.contractSides.target.evidence];
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /<strong>Outgoing<\/strong>/);
  assert.doesNotMatch(html, /<strong>Uses<\/strong>/);
  assert.match(html, /Client expectation not investigated/);
  assert.match(html, /Investigate missing contract side/);
});

test('a client-only request shows the investigated expectation and an open provider side', () => {
  const { view, snapshot, analysis, clientSymbol, api } = fixture();
  api.id = 'relationship:client-only';
  api.targetId = null;
  api.evidence = [...api.contractSides.source.evidence];
  api.contractSides = { source: api.contractSides.source };
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /Uses/);
  assert.match(html, /Provider not established/);
  assert.match(html, /Provider contract not investigated/);
  assert.match(html, /Investigate missing contract side/);
  assert.doesNotMatch(html, /API returns the authenticated/);
});

test('legacy relationship details stay visible without implying endpoint guarantees', () => {
  const { view, snapshot, analysis, clientSymbol, api } = fixture();
  delete api.contractSides;
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /Endpoint attribution not investigated/);
  assert.match(html, /describes the relationship as a whole/);
  assert.match(html, /PrivateBook\[\]/);
  assert.match(html, /Investigate missing contract side/);
});

test('imports remain investigated dependencies and never become contracts', () => {
  const { view, snapshot, analysis, clientSymbol, handlerSymbol, api } = fixture();
  Object.assign(api, {
    id: 'relationship:types', type: 'import', operation: '@app/contracts',
    sourceId: clientSymbol.id, targetId: handlerSymbol.id,
    description: 'Imports shared response types.', contractSides: undefined,
  });
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(html, /Responsibility and runtime contract not investigated/);
  assert.match(html, /Investigated dependencies/);
  assert.match(html, /does not establish a runtime contract/);
  assert.doesNotMatch(html, />Uses</);
});

test('call, event, and data contracts use accurate direction labels', () => {
  const directions = [
    ['call', 'Calls', 'Called by'],
    ['event', 'Emits', 'Receives'],
    ['data-access', 'Accesses', 'Accessed by'],
  ];
  for (const [type, sourceDirection, targetDirection] of directions) {
    const { view, snapshot, analysis, clientSymbol, handlerSymbol, api } = fixture();
    api.type = type;
    const idx = buildIndex(snapshot, analysis);
    assert.match(inspector(view, idx.getAny(clientSymbol.id), idx), new RegExp(`<strong>${sourceDirection}<\\/strong>`));
    assert.match(inspector(view, idx.getAny(handlerSymbol.id), idx), new RegExp(`<strong>${targetDirection}<\\/strong>`));
  }
});

test('symbol contract relevance stays exact when both endpoints share a file', () => {
  const { view, snapshot, analysis, client, clientSymbol, api } = fixture();
  const callee = {
    id: 'symbol:normalize-books', name: 'normalizeBooks', qualifiedName: 'normalizeBooks',
    kind: 'function', signature: 'normalizeBooks(books: Book[]): Book[]',
    startLine: 10, endLine: 14, parameters: [{ name: 'books', type: 'Book[]' }], returnType: 'Book[]',
  };
  const unrelated = {
    id: 'symbol:format-title', name: 'formatTitle', qualifiedName: 'formatTitle',
    kind: 'function', signature: 'formatTitle(title: string): string',
    startLine: 16, endLine: 20, parameters: [{ name: 'title', type: 'string' }], returnType: 'string',
  };
  client.symbols.push(callee, unrelated);
  Object.assign(api, {
    type: 'call', sourceId: clientSymbol.id, targetId: callee.id,
    operation: 'normalizeBooks', description: 'Normalize returned books.',
  });
  const idx = buildIndex(snapshot, analysis);
  const sourceHtml = inspector(view, idx.getAny(clientSymbol.id), idx);
  assert.match(sourceHtml, /<strong>Calls<\/strong>/);
  assert.doesNotMatch(sourceHtml, /<strong>Internal<\/strong>/);
  const unrelatedHtml = inspector(view, idx.getAny(unrelated.id), idx);
  assert.match(unrelatedHtml, /Responsibility and runtime contract not investigated/);
  assert.doesNotMatch(unrelatedHtml, /class="contract-member"/);
});

test('child files and partial feature overlaps do not inherit a parent module contract', () => {
  const { view, snapshot, analysis, client, api } = fixture();
  const helper = {
    id: 'file:web-helper', path: 'apps/web/helper.ts', language: 'typescript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [],
  };
  snapshot.files.push(helper);
  const sourceDirectoryId = `directory:${encodeURIComponent('apps/web')}`;
  const targetDirectoryId = `directory:${encodeURIComponent('apps/api')}`;
  Object.assign(api, { sourceId: sourceDirectoryId, targetId: targetDirectoryId });
  analysis.groups.push({
    id: 'group:overlap', title: 'Partial web concern', fileIds: [client.id],
    basis: 'inferred', stale: false, evidence: [],
  });
  const idx = buildIndex(snapshot, analysis);

  for (const itemId of [client.id, 'group:overlap']) {
    const html = inspector(view, idx.getAny(itemId), idx);
    assert.match(html, /No source-backed contract recorded/);
    assert.doesNotMatch(html, /class="contract-member"/);
    assert.doesNotMatch(html, /<strong>Uses<\/strong>/);
  }

  const moduleHtml = inspector(view, idx.getAny(sourceDirectoryId), idx);
  assert.match(moduleHtml, /<strong>Uses<\/strong>/);
  assert.match(moduleHtml, /GET \/v1\/private-books/);
});

test('a container spanning both endpoints presents the hop as internal', () => {
  const { view, snapshot, analysis, client, handler } = fixture();
  analysis.groups.push({
    id: 'group:private-books', title: 'Private books', fileIds: [client.id, handler.id],
    basis: 'inferred', stale: false, evidence: [],
  });
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny('group:private-books'), idx);
  assert.match(html, /<strong>Internal<\/strong>/);
  assert.match(html, /GET \/v1\/private-books/);
  assert.ok(html.indexOf('<h4>Contracts</h4>') < html.indexOf('Extracted structure'));
});

test('supporting evidence does not expand a contract to an unrelated node', () => {
  const { view, snapshot, analysis, api } = fixture();
  const notes = {
    id: 'file:notes', path: 'docs/flow.md', language: 'markdown', supported: false,
    analysisStatus: 'unsupported', analysisComplete: false, symbols: [], exports: [],
  };
  snapshot.files.push(notes);
  api.evidence.push({ fileId: notes.id, startLine: 1, endLine: 3 });
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(notes.id), idx);
  assert.match(html, /No source-backed contract recorded/);
  assert.doesNotMatch(html, /class="contract-member"/);
});

test('aggregated relationships retain attributed member detail and endpoint navigation', () => {
  const { view, snapshot, analysis, clientSymbol, handlerSymbol, api } = fixture();
  const idx = buildIndex(snapshot, analysis);
  const connection = {
    kind: 'connection', id: 'connection:private-books', title: 'Private books request',
    icon: 'arrow-right-left', color: 'teal',
    record: {
      origin: 'agent', source: clientSymbol.id, target: handlerSymbol.id,
      members: [api.id], count: 1, type: 'api', staleCount: 0, currentCount: 1,
      bases: ['documented'],
    },
  };
  const html = inspector(view, connection, idx);
  assert.match(html, /Underlying contracts/);
  assert.match(html, /Client expectation/);
  assert.match(html, /Provider contract/);
  assert.match(html, /loadPrivateBooks/);
  assert.match(html, /listPrivateBooks/);
  assert.match(html, /Inspect relationship/);
});

test('contract lists are bounded while exact endpoint contracts stay first', () => {
  const { view, snapshot, analysis, client, handler, clientSymbol, handlerSymbol, api } = fixture();
  analysis.relationships = Array.from({ length: 10 }, (_, index) => ({
    ...api, id: `relationship:contract-${index}`,
    sourceId: index === 9 ? client.id : clientSymbol.id,
    targetId: index === 9 ? handler.id : handlerSymbol.id,
    operation: `operation-${index}`,
  }));
  const idx = buildIndex(snapshot, analysis);
  const html = inspector(view, idx.getAny(client.id), idx);
  assert.match(html, /Showing 8 of 10 contracts/);
  assert.match(html, /data-action="contract-overflow"/);
  assert.match(html, /selection-scoped Static analysis list/);
  assert.equal((html.match(/class="contract-member"/g) ?? []).length, 8);
  assert.ok(html.indexOf('operation-9') < html.indexOf('operation-0'));
});

test('area dependency summaries separate internal references from boundary crossings', () => {
  const file = (id, path) => ({ id, path, language: 'javascript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [] });
  const a = file('file:a', 'feature/a.js');
  const b = file('file:b', 'feature/b.js');
  const outside = file('file:outside', 'shared/outside.js');
  const edge = (id, sourceId, targetId) => ({ id, sourceId, targetId, kind: 'import',
    specifier: './module.js', line: 1, resolution: 'internal', moduleLoad: 'runtime', bindings: [] });
  const component = { id: 'component:feature', name: 'feature', path: 'feature', fileIds: [a.id, b.id] };
  const snapshot = { name: 'boundary', revision: 'snapshot:boundary', scannedAt: '2026-12-10T12:00:00Z',
    files: [a, b, outside], components: [component], packages: [], edges: [
      edge('edge:internal', a.id, b.id), edge('edge:out', a.id, outside.id), edge('edge:in', outside.id, b.id),
    ] };
  const view = { snapshot, agentAnalysis: { groups: [], roles: [], relationships: [], assessments: [] }, rules: [] };
  const idx = buildIndex(snapshot, view.agentAnalysis);
  const html = inspector(view, idx.getAny(component.id), idx);
  assert.match(html, /Uses outside this area<\/span><strong>1 destination across 1 reference/);
  assert.match(html, /Used by outside areas<\/span><strong>1 source across 1 reference/);
  assert.match(html, /Internal references<\/span><strong>1 reference/);
  assert.doesNotMatch(html, /Imports from here|Imports into here/);
});

test('area dependency summaries group confirmed external packages but retain unresolved importer locality', () => {
  const file = (id, path) => ({ id, path, language: 'javascript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [] });
  const a = file('file:a', 'checkout/a.js');
  const b = file('file:b', 'checkout/b.js');
  const component = { id: 'component:checkout', name: 'checkout', path: 'checkout', fileIds: [a.id, b.id] };
  const edge = (id, sourceId, specifier, resolution) => ({ id, sourceId, targetId: null, kind: 'import',
    specifier, line: 1, resolution, moduleLoad: 'runtime', bindings: [] });
  const snapshot = { name: 'external', revision: 'snapshot:external', files: [a, b], components: [component],
    packages: [], edges: [
      edge('edge:path-a', a.id, 'node:path', 'external'),
      edge('edge:path-b', b.id, 'node:path', 'external'),
      edge('edge:missing-a', a.id, './missing.js', 'unresolved'),
      edge('edge:missing-b', b.id, './missing.js', 'unresolved'),
    ] };
  const analysis = { groups: [], roles: [], relationships: [], assessments: [] };
  const idx = buildIndex(snapshot, analysis);
  const html = inspector({ snapshot, agentAnalysis: analysis, rules: [] }, idx.getAny(component.id), idx);
  assert.match(html, /Uses outside this area<\/span><strong>3 destinations across 4 references/);
  assert.equal((html.match(/<code>node:path<\/code>/g) ?? []).length, 1);
  assert.match(html, /<code>\.\/missing\.js from checkout\/a\.js<\/code>/);
  assert.match(html, /<code>\.\/missing\.js from checkout\/b\.js<\/code>/);
});

test('package details keep every manifest role separate from observed imports', () => {
  const source = { id: 'file:package', path: 'packages/tool/index.js', language: 'javascript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [] };
  const pkg = { id: 'package:tool', name: 'tool', path: 'packages/tool', fileIds: [source.id],
    dependencyDeclarations: [
      { name: 'widget', field: 'peerDependencies', specifier: 'workspace:*', workspaceProtocol: true },
      { name: 'widget', field: 'devDependencies', specifier: '^2.0.0', workspaceProtocol: false },
      { name: 'unused', field: 'devDependencies', specifier: '^1.0.0', workspaceProtocol: false },
    ] };
  const snapshot = { name: 'manifest', revision: 'snapshot:manifest', scannedAt: '2026-12-10T12:00:00Z',
    files: [source], components: [], packages: [pkg], edges: [{
      id: 'edge:widget', sourceId: source.id, targetId: null, kind: 'import', specifier: 'widget/runtime',
      line: 1, resolution: 'external', moduleLoad: 'runtime', bindings: [],
    }] };
  const view = { snapshot, agentAnalysis: { groups: [], roles: [], relationships: [], assessments: [] }, rules: [] };
  const idx = buildIndex(snapshot, view.agentAnalysis);
  const html = inspector(view, idx.getAny(pkg.id), idx);
  assert.match(html, /2 declared packages/);
  assert.match(html, /Peer dependency · workspace:\*/);
  assert.match(html, /Development dependency · \^2\.0\.0/);
  assert.match(html, /1 observed import in parsed source/);
  assert.match(html, /No observed import in the parsed scope/);
});

test('an extracted aggregate leads with named members before contract or technical gaps', () => {
  const file = (id, path) => ({ id, path, language: 'javascript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [] });
  const checkout = file('file:checkout', 'checkout/checkout.js');
  const storage = file('file:storage', 'storage/storage.js');
  const edge = (id, line, binding) => ({ id, sourceId: checkout.id, targetId: storage.id,
    kind: 'import', specifier: '../storage/storage.js', line, resolution: 'internal',
    moduleLoad: 'runtime', bindings: [{ name: binding }] });
  const edges = [edge('edge:submit', 1, 'submitOrder'), edge('edge:receipt', 2, 'readReceipt')];
  const snapshot = { name: 'checkout', revision: 'snapshot:checkout', scannedAt: '2026-12-10T12:00:00Z',
    files: [checkout, storage], components: [], packages: [], edges };
  const analysis = { groups: [], roles: [], relationships: [], assessments: [] };
  const idx = buildIndex(snapshot, analysis);
  const connection = { id: 'connection:checkout-storage', kind: 'connection', title: 'Checkout to Storage',
    icon: 'git-pull-request', color: 'violet', record: { origin: 'extracted',
      source: checkout.id, target: storage.id, members: edges.map(item => item.id), count: 2, type: 'runtime import' } };
  const html = inspector({ snapshot, agentAnalysis: analysis, rules: [] }, connection, idx, {
    design: { id: 'design:checkout', bindings: {}, modules: [
      { id: 'proposed:order-service', name: 'Order Service' },
    ], changes: [
      { id: 'change:order', kind: 'redirect', refIds: ['edge:submit'], targetId: 'proposed:order-service' },
      { id: 'change:receipt', kind: 'preserve', refIds: ['edge:receipt'],
        description: 'Keep receipt retrieval direct.' },
    ] },
    comparisonReport: { results: [{ id: 'change:receipt', status: 'implemented',
      reason: 'The direct receipt import remains.', evidence: { referenceIds: ['edge:receipt'] } }] },
  });
  assert.match(html, /checkout\.js imports from storage\.js/);
  assert.match(html, /2 imports · submitOrder, readReceipt/);
  assert.match(html, /checkout\/checkout\.js → storage\/storage\.js · Runtime import · submitOrder · line 1/);
  assert.ok(html.indexOf('submitOrder') < html.indexOf('No contract attached to this dependency'));
  assert.ok(html.indexOf('submitOrder') < html.indexOf('Technical dependency details'));
  assert.match(html, /Dependency plan/);
  assert.match(html, /<h2 tabindex="-1">checkout\.js uses storage\.js<\/h2>/);
  assert.doesNotMatch(html, /Keep Keep/);
  assert.match(html, /Order Service/);
  assert.doesNotMatch(html, /proposed:order-service/);
  assert.match(html, /Keep receipt retrieval direct/);
  assert.match(html, /The direct receipt import remains/);
  assert.match(html, /data-action="select" data-id="edge:receipt" data-kind="edge"/);
  assert.doesNotMatch(html, /aggregated at this architectural level/);
});

test('a large dependency aggregate stays searchable without rendering every operation', () => {
  const file = (id, path) => ({ id, path, language: 'javascript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [] });
  const checkout = file('file:paged-checkout', 'src/checkout.js');
  const storage = file('file:paged-storage', 'src/storage.js');
  const edges = Array.from({ length: 95 }, (_, index) => ({
    id: 'edge:paged-' + index, sourceId: checkout.id, targetId: storage.id,
    kind: 'import', type: 'runtime-import', specifier: './storage.js', line: index + 1,
    resolution: 'internal', moduleLoad: 'runtime', bindings: [{ name: 'operation' + index }],
  }));
  const snapshot = { name: 'paged', revision: 'snapshot:paged', files: [checkout, storage],
    components: [], packages: [], edges };
  const idx = buildIndex(snapshot, {});
  const connection = { id: 'connection:paged', kind: 'connection', title: 'Paged dependencies',
    icon: 'git-pull-request', color: 'violet', record: { origin: 'extracted', source: checkout.id,
      target: storage.id, members: edges.map(edge => edge.id), count: edges.length, type: 'runtime import' } };
  const view = { snapshot, agentAnalysis: {}, rules: [] };

  const first = inspector(view, connection, idx);
  assert.equal((first.match(/data-dependency-id=/g) ?? []).length, 40);
  assert.match(first, /1–40 of 95 matching · 95 total/);
  assert.match(first, /1 source file · 95 source statements · 95 distinct names · 95 editable occurrences/);
  assert.match(first, /40 shown operations grouped by 1 file and 40 statements/);
  moveInspectorDependencyPage(connection.id, 'next');
  const second = inspector(view, connection, idx);
  assert.match(second, /41–80 of 95 matching · 95 total/);
  assert.match(second, /operation40/);
  assert.doesNotMatch(second, /data-dependency-id="edge:paged-0"/);

  setInspectorDependencyFilter(connection.id, 'operation94');
  const filtered = inspector(view, connection, idx);
  assert.equal((filtered.match(/data-dependency-id=/g) ?? []).length, 1);
  assert.match(filtered, /1–1 of 1 matching · 95 total/);
  assert.match(filtered, /Application source/);
});

test('Explore never presents a saved verification checkpoint as a current comparison', () => {
  const file = (id, path) => ({ id, path, language: 'javascript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [] });
  const checkout = file('file:checkout-stale', 'checkout/checkout.js');
  const storage = file('file:storage-stale', 'storage/storage.js');
  const edge = { id: 'edge:receipt-stale', sourceId: checkout.id, targetId: storage.id,
    kind: 'import', specifier: '../storage/storage.js', line: 1, resolution: 'internal',
    moduleLoad: 'runtime', bindings: [{ name: 'readReceipt' }] };
  const snapshot = { name: 'stale-checkpoint', revision: 'snapshot:current', files: [checkout, storage],
    components: [], packages: [], edges: [edge] };
  const idx = buildIndex(snapshot, { groups: [], roles: [], relationships: [], assessments: [] });
  const html = inspector({ snapshot, agentAnalysis: {}, rules: [] }, idx.get('edge', edge.id), idx, {
    design: {
      id: 'design:receipt', bindings: {}, modules: [],
      changes: [{ id: 'change:receipt', kind: 'preserve', refIds: [edge.id] }],
      verification: { verifiedAt: '2026-12-01T10:00:00Z',
        results: [{ id: 'change:receipt', status: 'implemented', reason: 'Old checkpoint.' }] },
    },
    comparisonReport: null,
  });
  assert.match(html, /Not evaluated/);
  assert.doesNotMatch(html, /Old checkpoint/);
});

test('an extracted import shows source-backed investigated operations on the same route without claiming causality', () => {
  const file = (id, path) => ({ id, path, language: 'javascript', supported: true,
    analysisStatus: 'parsed', analysisComplete: true, symbols: [], exports: [] });
  const checkout = file('file:checkout', 'checkout/checkout.js');
  const storage = file('file:storage', 'storage/storage.js');
  const edge = { id: 'edge:storage', sourceId: checkout.id, targetId: storage.id,
    kind: 'import', specifier: '../storage/storage.js', line: 1, resolution: 'internal',
    moduleLoad: 'runtime', bindings: [{ name: 'submitOrder' }] };
  const unrelated = file('file:unrelated', 'other/other.js');
  const snapshot = { name: 'checkout', revision: 'snapshot:checkout', files: [checkout, storage, unrelated],
    components: [], packages: [], edges: [edge] };
  const analysis = { groups: [], roles: [], assessments: [], relationships: [
    { id: 'relationship:submit', sourceId: checkout.id, targetId: storage.id, type: 'call',
      operation: 'submitOrder', description: 'Stores the submitted order.', basis: 'documented', stale: false,
      evidence: [{ fileId: checkout.id, startLine: 3, endLine: 4 }] },
    { id: 'relationship:other', sourceId: checkout.id, targetId: unrelated.id, type: 'call',
      operation: 'unrelatedCall', description: 'Calls an unrelated module.', basis: 'documented', stale: false,
      evidence: [{ fileId: checkout.id, startLine: 8, endLine: 8 }] },
  ] };
  const idx = buildIndex(snapshot, analysis);
  const connection = { id: 'connection:checkout-storage', kind: 'connection', title: 'Checkout to Storage',
    icon: 'git-pull-request', color: 'violet', record: { origin: 'extracted', source: checkout.id,
      target: storage.id, members: [edge.id], count: 1, type: 'runtime import' } };
  const html = inspector({ snapshot, agentAnalysis: analysis, rules: [] }, connection, idx);
  assert.match(html, /Related investigated operations/);
  assert.match(html, /submitOrder/);
  assert.match(html, /checkout\/checkout\.js:3/);
  assert.match(html, /The import alone does not prove that an operation runs/);
  assert.doesNotMatch(html, /unrelatedCall/);
});
