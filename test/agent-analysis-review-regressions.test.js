import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readSource as readAnalysisSource, scanRepository } from '../src/analysis/scanner.js';
import {
  buildAgentContext,
  emptyAgentAnalysis,
  markAgentAnalysisStale,
  repositoryId,
  validateAndMergeAgentAnalysis,
} from '../src/server/agent-analysis.js';
import { queryWorkspace } from '../src/server/query.js';

async function subject(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-agent-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: 'agent-review', dependencies: { stripe: '^1.0.0' },
  }));
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { moduleResolution: 'Bundler' },
  }));
  await writeFile(path.join(root, 'src', 'a.ts'), [
    "import Stripe from 'stripe';",
    "export function publish() { return Stripe; }",
  ].join('\n'));
  await writeFile(path.join(root, 'src', 'b.ts'), [
    'export function receive(value: string): boolean;',
    'export function receive(value: number): boolean;',
    'export function receive(value: string | number) { return Boolean(value); }',
  ].join('\n'));
  await writeFile(path.join(root, 'src', 'shared.ts'), 'export const shared = true;\n');
  return scanRepository(root);
}

function merge(snapshot, update, current = emptyAgentAnalysis()) {
  const id = repositoryId(snapshot);
  return validateAndMergeAgentAnalysis({
    snapshot,
    rules: [],
    current,
    update: {
      schemaVersion: 1,
      repositoryId: id,
      snapshotRevision: snapshot.revision,
      stateRevision: 'state:1',
      ...update,
    },
    expected: { repositoryId: id, stateRevision: 'state:1' },
  });
}

test('agent relationships accept real external endpoints but reject edge IDs as callers', async (t) => {
  const snapshot = await subject(t);
  const source = snapshot.files.find((file) => file.path === 'src/a.ts');
  const edge = snapshot.edges.find((candidate) => candidate.specifier === 'stripe');
  const evidence = [{ fileId: source.id, startLine: 1, endLine: 2 }];
  const relationship = {
    id: 'relationship:stripe-call',
    sourceId: source.id,
    targetId: 'external:stripe',
    type: 'api',
    operation: 'create charge',
    mechanism: 'Stripe HTTPS SDK',
    description: 'Creates a charge through Stripe.',
    basis: 'inferred',
    evidence,
  };
  const analysis = merge(snapshot, { relationships: [relationship] });
  assert.equal(analysis.relationships[0].targetId, 'external:stripe');
  assert.equal(analysis.relationships[0].mechanism, 'Stripe HTTPS SDK');
  assert.equal(markAgentAnalysisStale(analysis, snapshot, []).relationships[0].stale, false);

  assert.throws(
    () => merge(snapshot, { relationships: [{ ...relationship, id: 'relationship:bad', sourceId: edge.id }] }),
    /unknown endpoint/
  );

  const state = {
    repositoryId: repositoryId(snapshot), snapshot, agentAnalysis: analysis,
    rules: [], stateRevision: 'state:2', validationErrors: [],
  };
  const queried = queryWorkspace(state, { collection: 'relationships' });
  assert.equal(queried.items[0].mechanism, 'Stripe HTTPS SDK');
  assert.equal(queryWorkspace(state, {
    collection: 'relationships', selection: { kind: 'external', id: 'external:stripe' },
  }).items[0].id, relationship.id);
  assert.equal(queryWorkspace(state, { collection: 'edges' }).items.find((item) => item.id === edge.id).externalKind, 'declared-package');
});

test('unresolved event producers and non-owning group support remain representable', async (t) => {
  const snapshot = await subject(t);
  const a = snapshot.files.find((file) => file.path === 'src/a.ts');
  const b = snapshot.files.find((file) => file.path === 'src/b.ts');
  const shared = snapshot.files.find((file) => file.path === 'src/shared.ts');
  const evidence = [{ fileId: a.id, startLine: 2, endLine: 2 }];
  const analysis = merge(snapshot, {
    groups: [
      { id: 'group:sender', title: 'Sender', parentId: 'repository', fileIds: [a.id], supportingFileIds: [shared.id], evidence },
      { id: 'group:receiver', title: 'Receiver', parentId: 'repository', fileIds: [b.id], supportingFileIds: [shared.id], evidence: [{ fileId: b.id, startLine: 1, endLine: 1 }] },
    ],
    relationships: [{
      id: 'relationship:order-created', sourceId: a.id, targetId: null,
      type: 'event', operation: 'order.created', mechanism: 'message queue',
      description: 'Publishes an event whose receiver is not established.',
      basis: 'inferred', targetStatus: 'unresolved', evidence,
      contractSides: { source: { summary: 'Publishes the order event.', evidence } },
    }],
  });
  assert.equal(analysis.relationships[0].targetId, null);
  assert.equal(analysis.relationships[0].targetStatus, 'unresolved');
  assert.deepEqual(analysis.groups[0].fileIds, [a.id]);
  assert.deepEqual(analysis.groups[0].supportingFileIds, [shared.id]);

  const state = {
    repositoryId: repositoryId(snapshot), snapshot, agentAnalysis: analysis,
    rules: [], stateRevision: 'state:2', validationErrors: [],
  };
  const selected = queryWorkspace(state, {
    collection: 'groups', selection: { kind: 'file', id: shared.id },
  });
  assert.equal(selected.items.length, 2);
  const sender = queryWorkspace(state, {
    collection: 'nodes', kind: 'group', query: 'Sender',
  }).items[0];
  assert.equal(sender.supportingFileCount, 1);
  assert.equal(sender.fileCount, 1);
  const receive = queryWorkspace(state, { collection: 'symbols', query: 'receive' }).items[0];
  assert.equal(receive.overloadCount, 2);
  assert.equal(receive.overloads.length, 2);
  const context = await buildAgentContext({
    snapshot, rules: [], analysis,
    selection: { kind: 'symbol', id: receive.id },
    repositoryId: state.repositoryId, stateRevision: state.stateRevision,
    source: (fileId, start, end) => readAnalysisSource(snapshot, fileId, start, end),
  });
  assert.equal(context.selection.symbol.overloadCount, 2);
  assert.equal(context.files.find((file) => file.id === b.id).symbols[0].overloadCount, 2);
  const aliasContext = await buildAgentContext({
    snapshot, rules: [], analysis,
    selection: { kind: 'symbol', id: b.symbols[0].aliases.at(-1) },
    repositoryId: state.repositoryId, stateRevision: state.stateRevision,
    source: (fileId, start, end) => readAnalysisSource(snapshot, fileId, start, end),
  });
  assert.equal(aliasContext.selection.symbol.id, b.symbols[0].id);
});

test('unrelated binary inventory changes do not invalidate repository explanations', async (t) => {
  const snapshot = await subject(t);
  const source = snapshot.files.find((file) => file.path === 'src/a.ts');
  const analysis = merge(snapshot, { roles: [{
    nodeId: 'repository', title: 'Agent review fixture',
    responsibility: 'Exercises the agent analysis boundary.', basis: 'inferred',
    evidence: [{ fileId: source.id, startLine: 1, endLine: 2 }],
  }] });
  await writeFile(path.join(snapshot.root, 'unrelated.bin'), 'asset');
  const refreshed = await scanRepository(snapshot.root);
  assert.equal(refreshed.revision, snapshot.revision);
  const marked = markAgentAnalysisStale(analysis, refreshed, [], snapshot);
  assert.equal(marked.roles[0].stale, false, JSON.stringify(marked.roles[0].staleReasons));
});
