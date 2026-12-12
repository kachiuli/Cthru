import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { pageRuleEvaluation, queryWorkspace } from '../src/server/query.js';
import { createWorkspace } from '../src/server/workspace.js';

test('endpoint search includes package roots and entry points and refreshes with the workspace', () => {
  const state = {
    repositoryId: 'repo', stateRevision: 'one', agentAnalysis: { groups: [], relationships: [] },
    snapshot: { revision: 'first', files: [], components: [], packages: [], edges: [
      { id: 'edge:lib', sourceId: 'file:main', resolution: 'external', specifier: '@scope/lib/browser' },
    ] },
  };
  const query = { collection: 'endpoints', query: '@scope/lib', limit: 1 };
  const first = queryWorkspace(state, query);
  const second = queryWorkspace(state, { ...query, offset: first.nextOffset });
  assert.equal(first.matched, 2);
  assert.deepEqual(new Set([first.items[0].id, second.items[0].id]),
    new Set(['external:@scope/lib', 'external:@scope/lib/browser']));
  assert.equal(second.nextOffset, null);
  const refreshed = { ...state, snapshot: { ...state.snapshot, revision: 'second', edges: [] } };
  assert.equal(queryWorkspace(refreshed, query).matched, 0);
});

test('repository node search accepts normalized Windows paths', () => {
  const file = { id: 'file:server', path: 'src/server/app.js', name: 'app.js', symbols: [], supported: true };
  const state = {
    repositoryId: 'repo', stateRevision: 'one',
    agentAnalysis: { groups: [], roles: [], relationships: [], assessments: [], evidenceLinks: [] },
    rules: [], validationErrors: [],
    snapshot: { name: 'subject', root: 'C:/subject', revision: 'one', inventoryRevision: 'one',
      files: [file], components: [], packages: [], edges: [], warnings: [] },
  };
  for (const query of ['src\\server', '.\\src\\server\\app.js']) {
    const result = queryWorkspace(state, { collection: 'nodes', query, limit: 10 });
    assert.ok(result.items.some(item => item.id === file.id), query);
  }
});

test('repository search ranks exact names and paths before broad substring matches', () => {
  const state = {
    repositoryId: 'repo', stateRevision: 'one', agentAnalysis: { groups: [], relationships: [] },
    snapshot: {
      revision: 'first', name: 'Search fixture', edges: [], packages: [],
      files: [
        { id: 'file:broad', path: 'src/order-service-helper.js', symbols: [] },
        { id: 'file:exact', path: 'src/order.js', symbols: [] },
      ],
      components: [],
    },
  };
  const result = queryWorkspace(state, { collection: 'nodes', query: 'order.js', limit: 10 });
  assert.deepEqual(result.items.map(item => item.id), ['file:exact']);
  const broad = queryWorkspace(state, { collection: 'nodes', query: 'order', limit: 10 });
  assert.equal(broad.items[0].id, 'file:exact');
  const page = queryWorkspace(state, { collection: 'nodes', query: 'order', limit: 1 });
  assert.equal(page.total, broad.total);
  assert.deepEqual([page.items[0], ...queryWorkspace(state, {
    collection: 'nodes', query: 'order', offset: page.nextOffset,
  }).items], broad.items);
});

test('repository search preserves exact ranking for JSON-escaped names', () => {
  for (const name of ['Quoted "fixture"', 'Back\\slash', 'Line\nbreak']) {
    const state = {
      repositoryId: 'repo', stateRevision: 'one', agentAnalysis: { groups: [], relationships: [] },
      snapshot: {
        revision: 'first', name, edges: [], packages: [], files: [], components: [],
      },
    };
    const result = queryWorkspace(state, { collection: 'nodes', query: name, limit: 10 });
    assert.equal(result.items[0]?.id, 'repository', name);
  }
});

test('rule evaluation pages nested finding changes without leaking the full delta arrays', () => {
  const changes = Array.from({ length: 5 }, (_, index) => ({ fileId: `file:${index}` }));
  const page = pageRuleEvaluation({
    findings: [],
    findingChanges: {
      comparedWithSaved: true,
      note: 'Same snapshot.',
      unchanged: 7,
      added: changes,
      removed: changes.slice(0, 3),
      changed: changes.slice(0, 4),
    },
  }, { offset: 2, limit: 2 });
  assert.deepEqual(page.findingChanges.added.map(item => item.fileId), ['file:2', 'file:3']);
  assert.deepEqual(page.findingChanges.removed.map(item => item.fileId), ['file:2']);
  assert.equal(page.findingChanges.changed.length, 2);
  assert.equal(page.findingChanges.pages.added.total, 5);
  assert.equal(page.findingChanges.pages.added.nextOffset, 4);
  assert.equal(page.findingChanges.pages.removed.nextOffset, null);
  assert.equal(page.findingChanges.unchanged, 7);
});

test('rule evaluation supports independent browser pages and keeps only compact graph scope', () => {
  const files = Array.from({ length: 85 }, (_, index) => `file:${index}`);
  const page = pageRuleEvaluation({
    included: files,
    excluded: [],
    added: files,
    removed: [],
    components: [],
    scope: files.map((fileId) => ({ fileId, status: 'applies', reason: `Rule applies to ${fileId}.` })),
    evaluations: files.map((fileId) => ({ fileId, status: 'unresolved', reason: `Review ${fileId}.` })),
    findings: files.map((fileId) => ({ fileId, status: 'unresolved', message: `Finding for ${fileId}.` })),
    dependencyContext: [],
    findingChanges: {
      comparedWithSaved: true,
      note: 'Same snapshot.',
      added: files.map((fileId) => ({ fileId, kind: 'added', reason: `Added ${fileId}.` })),
      removed: [],
      changed: [],
    },
  }, {
    limit: 40,
    offsets: { scope: 80, findings: 40, 'findingChanges.added': 80 },
  });

  assert.equal(page.included.length, 40);
  assert.deepEqual(page.scope.map(item => item.fileId), files.slice(80));
  assert.deepEqual(page.findings.map(item => item.fileId), files.slice(40, 80));
  assert.deepEqual(page.findingChanges.added.map(item => item.fileId), files.slice(80));
  assert.equal(page.pages.scope.total, 85);
  assert.equal(page.pages.scope.offset, 80);
  assert.equal(page.pages.findings.offset, 40);
  assert.equal(page.findingChanges.pages.added.offset, 80);
  assert.deepEqual(page.graphScope.included, files);
  assert.equal(page.graphScope.findings.length, 85);
  assert.deepEqual(Object.keys(page.graphScope.findings[0]).sort(), ['fileId', 'status']);
  assert.equal(page.summary.included, 85);
  assert.equal(page.summary.unresolved, 85);
});

test('symbol context and query share an exact promoted continuation order and scoped semantics', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-symbol-pages-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  const declarations = Array.from(
    { length: 45 },
    (_, index) => `export function item${index}(value) { return value + ${index}; }`
  );
  await writeFile(path.join(repository, 'many.js'), `import './other.js';\n${declarations.join('\n')}\n`);
  await writeFile(path.join(repository, 'other.js'), 'export const other = true;\n');

  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  const main = state.snapshot.files.find((file) => file.path === 'many.js');
  const other = state.snapshot.files.find((file) => file.path === 'other.js');
  const selected = main.symbols.find((symbol) => symbol.name === 'item35');
  const sibling = main.symbols.find((symbol) => symbol.name === 'item36');
  state = await workspace.saveRule(
    `id: main-boundary\ntitle: Main boundary\nrequirement: Main must not import other.\ncategories: [Static analysis]\ninclude: [many.js]\nrationale: Exercises scoped finding pages.\ncheck:\n  kind: forbid-import\n  targets: [other.js]\n`,
    null,
    null,
    state.stateRevision
  );
  state = await workspace.saveRule(
    `id: other-only\ntitle: Other only\nrequirement: Other is independently governed.\ncategories: [Codebase]\ninclude: [other.js]\nrationale: Exercises selection-aware rules.\n`,
    null,
    null,
    state.stateRevision
  );
  state = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    roles: [
      {
        nodeId: selected.id,
        title: 'Selected item',
        responsibility: 'Returns the selected item value.',
        basis: 'inferred',
        evidence: [{ fileId: main.id, startLine: selected.startLine, endLine: selected.endLine }],
      },
      {
        nodeId: sibling.id,
        title: 'Sibling item',
        responsibility: 'Returns a sibling item value.',
        basis: 'inferred',
        evidence: [{ fileId: main.id, startLine: sibling.startLine, endLine: sibling.endLine }],
      },
    ],
    relationships: [
      {
        id: 'relationship:selected-other',
        sourceId: selected.id,
        targetId: other.id,
        type: 'call',
        description: 'Selected relationship.',
        basis: 'inferred',
        evidence: [{ fileId: main.id, startLine: selected.startLine, endLine: selected.endLine }],
      },
      {
        id: 'relationship:sibling-other',
        sourceId: sibling.id,
        targetId: other.id,
        type: 'call',
        description: 'Sibling relationship.',
        basis: 'inferred',
        evidence: [{ fileId: main.id, startLine: sibling.startLine, endLine: sibling.endLine }],
      },
    ],
  });

  const selection = { kind: 'symbol', id: selected.id };
  const context = await workspace.context(selection);
  const firstPageIds = context.files.flatMap((file) => file.symbols.map((symbol) => symbol.id));
  assert.equal(context.pages.symbols.returned, firstPageIds.length);
  assert.equal(context.pages.symbols.nextOffset, firstPageIds.length);
  assert.equal(context.pages.symbols.total, 45);
  assert.equal(firstPageIds[0], selected.id);
  assert.deepEqual(context.savedAnalysis.roles.map((role) => role.nodeId), [selected.id]);
  assert.deepEqual(context.savedAnalysis.relationships.map((record) => record.id), [
    'relationship:selected-other',
  ]);
  assert.equal(context.responseBytes, Buffer.byteLength(JSON.stringify(context)));
  assert.ok(context.responseBytes <= context.responseByteLimit);

  const first = queryWorkspace(state, {
    collection: 'symbols',
    selection,
    offset: 0,
    limit: context.pages.symbols.returned,
  });
  assert.deepEqual(first.items.map((item) => item.id), firstPageIds);
  assert.equal(first.responseBytes, Buffer.byteLength(JSON.stringify(first)));
  const continued = queryWorkspace(state, {
    collection: 'symbols',
    selection,
    offset: context.pages.symbols.nextOffset,
    limit: 100,
  });
  assert.equal(new Set([...first.items, ...continued.items].map((item) => item.id)).size, 45);
  assert.equal(continued.nextOffset, null);

  const roles = queryWorkspace(state, { collection: 'roles', selection, limit: 10 });
  assert.deepEqual(roles.items.map((role) => role.nodeId), [selected.id]);
  const rules = queryWorkspace(state, { collection: 'rules', selection, limit: 10 });
  assert.deepEqual(rules.items.map((rule) => rule.id), ['main-boundary']);
  const findingPage = context.pages.ruleFindings.byRule.find(
    (page) => page.ruleId === 'main-boundary'
  );
  const findings = queryWorkspace(state, {
    collection: 'findings',
    selection,
    ruleId: 'main-boundary',
    offset: findingPage.offset,
    limit: findingPage.limit,
  });
  assert.equal(findingPage.total, findings.total);
  assert.equal(findingPage.returned, findings.returned);
  assert.equal(findingPage.nextOffset, findings.nextOffset);
  assert.equal(Object.hasOwn(context.pages.ruleFindings, 'nextOffset'), false);
});

test('global symbol continuation and semantic relevance cover every supported selection level', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-selection-levels-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(path.join(repository, 'src'), { recursive: true });
  const declarations = (prefix) =>
    Array.from(
      { length: 40 },
      (_, index) =>
        `export function ${prefix}${String(index).padStart(2, '0')}() { return ${index}; }`
    ).join('\n');
  await writeFile(path.join(repository, 'src', 'a.js'), `${declarations('a')}\n`);
  await writeFile(path.join(repository, 'src', 'b.js'), `${declarations('b')}\n`);

  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  const a = state.snapshot.files.find((file) => file.path === 'src/a.js');
  const b = state.snapshot.files.find((file) => file.path === 'src/b.js');
  const symbol = a.symbols.find((record) => record.name === 'a00');
  const pkg = state.snapshot.packages[0];
  const component = state.snapshot.components.find((record) => record.fileIds.includes(a.id));
  const directoryId = `directory:${encodeURIComponent('src')}`;
  const groupId = 'group:two-files';
  const endpoints = [
    ['package', pkg.id],
    ['component', component.id],
    ['directory', directoryId],
    ['file', a.id],
    ['symbol', symbol.id],
    ['group', groupId],
  ];
  state = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    groups: [
      {
        id: groupId,
        title: 'Two files',
        parentId: 'repository',
        fileIds: [a.id, b.id],
        evidence: [{ fileId: a.id, startLine: 1, endLine: 1 }],
      },
    ],
    roles: endpoints.map(([label, nodeId]) => ({
      nodeId,
      title: `${label} role`,
      responsibility: `Represents the ${label} selection.`,
      basis: 'inferred',
      evidence: [{ fileId: a.id, startLine: 1, endLine: 1 }],
    })),
    relationships: endpoints.map(([label, sourceId]) => ({
      id: `relationship:${label}-selection`,
      sourceId,
      targetId: b.id,
      type: 'call',
      description: `Represents the ${label} relationship.`,
      basis: 'inferred',
      evidence: [{ fileId: a.id, startLine: 1, endLine: 1 }],
    })),
  });

  const groupSelection = { kind: 'group', id: groupId };
  const context = await workspace.context(groupSelection);
  const contextNames = context.files.flatMap((file) => file.symbols.map((record) => record.name));
  assert.deepEqual(
    contextNames,
    Array.from({ length: 30 }, (_, index) => `a${String(index).padStart(2, '0')}`)
  );
  assert.deepEqual(context.pages.symbols, {
    collection: 'symbols',
    offset: 0,
    returned: 30,
    total: 80,
    nextOffset: 30,
    hasMore: true,
  });
  assert.equal(context.byteTruncated, false, 'count-only symbol pagination is not byte truncation');
  const continued = queryWorkspace(state, {
    collection: 'symbols',
    selection: groupSelection,
    offset: context.pages.symbols.nextOffset,
    limit: 20,
  });
  assert.deepEqual(continued.items.slice(0, 10).map((record) => record.technicalName), [
    'a30',
    'a31',
    'a32',
    'a33',
    'a34',
    'a35',
    'a36',
    'a37',
    'a38',
    'a39',
  ]);
  assert.equal(continued.items[10].technicalName, 'b00');

  for (const [kind, id] of endpoints) {
    const result = queryWorkspace(state, {
      collection: 'analysis',
      selection: { kind, id },
      limit: 200,
    });
    assert.ok(result.items.some((record) => record.kind === 'role' && record.nodeId === id), kind);
    assert.ok(
      result.items.some(
        (record) => record.kind === 'relationship' && record.id === `relationship:${kind}-selection`
      ),
      kind
    );
  }
});

test('query byte paging always advances or reports an indivisible oversized item', () => {
  const baseState = {
    repositoryId: 'repository:bytes',
    stateRevision: 'state:bytes',
    snapshot: {
      name: 'bytes',
      root: 'C:/bytes',
      revision: 'revision:bytes',
      files: [],
      edges: [],
      components: [],
      packages: [],
    },
    agentAnalysis: { groups: [], roles: [], relationships: [], assessments: [] },
    rules: [],
  };
  const large = '🙂'.repeat(120_000);
  const errors = [
    { at: 'first', error: large },
    { at: 'second', error: large },
  ];
  const first = queryWorkspace(
    { ...baseState, validationErrors: errors },
    { collection: 'errors', offset: 0, limit: 2 }
  );
  assert.equal(first.returned, 1);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.byteTruncated, true);
  assert.equal(first.responseBytes, Buffer.byteLength(JSON.stringify(first)));
  const second = queryWorkspace(
    { ...baseState, validationErrors: errors },
    { collection: 'errors', offset: first.nextOffset, limit: 2 }
  );
  assert.equal(second.returned, 1);
  assert.equal(second.nextOffset, null);
  assert.throws(
    () =>
      queryWorkspace(
        { ...baseState, validationErrors: [{ at: 'oversized', error: '🙂'.repeat(140_000) }] },
        { collection: 'errors', limit: 1 }
      ),
    (error) => error.code === 'QUERY_ITEM_TOO_LARGE' && /narrower collection or query/.test(error.message)
  );
});
