import assert from 'node:assert/strict';
import test from 'node:test';

import { buildIndex } from '../src/web/items.js';
import { inspector } from '../src/web/inspector.js';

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
  assert.match(html, /No source-backed contract recorded/);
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
  assert.match(unrelatedHtml, /No source-backed contract recorded/);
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
