import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createWorkspace } from '../src/server/workspace.js';

test('relationship contract sides preserve evidence ownership and permit a source-only API expectation', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-contract-sides-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(
    path.join(repository, 'client.js'),
    "export function loadRoom(id) { return fetch('/rooms/' + id); }\n"
  );
  await writeFile(
    path.join(repository, 'server.js'),
    "export function room(id) { return { id }; }\n"
  );
  await writeFile(
    path.join(repository, 'contract.md'),
    Array.from({ length: 25 }, (_, index) => `Contract clause ${index + 1}.`).join('\n') + '\n'
  );

  const workspaceBase = path.join(temporary, 'workspace');
  const workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const client = state.snapshot.files.find((file) => file.path === 'client.js');
  const server = state.snapshot.files.find((file) => file.path === 'server.js');
  const contract = state.snapshot.files.find((file) => file.path === 'contract.md');
  const clientRef = { fileId: client.id, startLine: 1, endLine: 1 };
  const contractRef = { fileId: contract.id, startLine: 1, endLine: 1 };
  const contractRefs = Array.from(
    { length: 25 },
    (_, index) => ({ fileId: contract.id, startLine: index + 1, endLine: index + 1 })
  );
  const guard = (values) => ({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    ...values,
  });
  const expectation = {
    id: 'relationship:room-client-expectation',
    sourceId: client.id,
    targetId: null,
    type: 'api',
    operation: 'GET /rooms/:id',
    description: 'The client requests one room and expects its identifier in the response.',
    basis: 'documented',
    inputs: ['Room identifier'],
    outputs: ['Room response'],
    effects: ['HTTP request'],
    errors: ['HTTP failure'],
    evidence: [clientRef, ...contractRefs],
    contractSides: {
      source: {
        summary: 'The client sends the room identifier and expects a matching response identifier.',
        evidence: [clientRef, ...contractRefs],
      },
    },
  };

  state = await workspace.submitAnalysis(guard({ relationships: [expectation] }));
  const saved = state.agentAnalysis.relationships[0];
  assert.equal(saved.targetId, null);
  assert.equal(saved.contractSides.source.summary, expectation.contractSides.source.summary);
  assert.equal(saved.stale, false);

  const queried = workspace.query({
    collection: 'relationships',
    selection: { kind: 'file', id: client.id },
    limit: 10,
  });
  assert.equal(queried.total, 1);
  assert.equal(queried.items[0].targetId, null);
  assert.equal(queried.items[0].contractSides.source.evidence.length, 20);
  assert.equal(queried.items[0].contractSides.source.evidenceCount, 26);
  const context = await workspace.context({ kind: 'relationship', id: expectation.id });
  assert.deepEqual(context.selection.subjectFileIds, [client.id]);
  assert.deepEqual(new Set(context.selection.contextFileIds), new Set([client.id, contract.id]));
  assert.equal(context.selection.relationship.contractSides.source.evidence.length, 26);

  const reopened = createWorkspace(workspaceBase);
  await reopened.initialize(repository);
  const reopenedState = reopened.state();
  assert.equal(reopenedState.agentAnalysis.relationships[0].targetId, null);
  assert.equal(reopenedState.agentAnalysis.relationships[0].contractSides.source.summary, expectation.contractSides.source.summary);

  await assert.rejects(
    reopened.submitAnalysis({
      ...guard({}),
      stateRevision: reopenedState.stateRevision,
      relationships: [{
        ...expectation,
        id: 'relationship:unsupported-target-claim',
        contractSides: {
          ...expectation.contractSides,
          target: { summary: 'The server provides a room.', evidence: [contractRef] },
        },
      }],
    }),
    /without targetId.*no target claim/
  );
  await assert.rejects(
    reopened.submitAnalysis({
      ...guard({}),
      stateRevision: reopenedState.stateRevision,
      relationships: [{
        ...expectation,
        id: 'relationship:uncited-side',
        contractSides: {
          source: { summary: 'The client expects a room.', evidence: [server ? {
            fileId: server.id, startLine: 1, endLine: 1,
          } : clientRef] },
        },
      }],
    }),
    /must also appear in the relationship evidence/
  );
  await assert.rejects(
    reopened.submitAnalysis({
      ...guard({}),
      stateRevision: reopenedState.stateRevision,
      relationships: [{ ...expectation, id: 'relationship:empty-target', targetId: '' }],
    }),
    /targetId must be a non-empty string/
  );
  await assert.rejects(
    reopened.submitAnalysis({
      ...guard({}),
      stateRevision: reopenedState.stateRevision,
      relationships: [{
        ...expectation,
        id: 'relationship:null-contract',
        targetId: server.id,
        contractSides: null,
      }],
    }),
    /contractSides must be an object/
  );
  await assert.rejects(
    reopened.submitAnalysis({
      ...guard({}),
      stateRevision: reopenedState.stateRevision,
      relationships: [{
        ...expectation,
        id: 'relationship:import-contract',
        targetId: server.id,
        type: 'import',
      }],
    }),
    /communication contract.*cannot qualify an import/
  );

  const removed = await reopened.submitAnalysis({
    ...guard({}),
    stateRevision: reopenedState.stateRevision,
    remove: { relationships: [expectation.id] },
  });
  assert.deepEqual(removed.agentAnalysis.relationships, []);
  const reopenedAfterRemoval = createWorkspace(workspaceBase);
  await reopenedAfterRemoval.initialize(repository);
  assert.deepEqual(reopenedAfterRemoval.state().agentAnalysis.relationships, []);
});

test('two-sided contract changes invalidate dependent evidence and source edits stale the relationship', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-contract-freshness-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'client.js'), "export const request = () => fetch('/rooms');\n");
  await writeFile(path.join(repository, 'server.js'), 'export const rooms = () => [];\n');

  const workspaceBase = path.join(temporary, 'workspace');
  const workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const client = state.snapshot.files.find((file) => file.path === 'client.js');
  const server = state.snapshot.files.find((file) => file.path === 'server.js');
  const clientRef = { fileId: client.id, startLine: 1, endLine: 1 };
  const serverRef = { fileId: server.id, startLine: 1, endLine: 1 };
  const guard = (values) => ({
    schemaVersion: 1, repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision, stateRevision: state.stateRevision, ...values,
  });
  const relationship = {
    id: 'relationship:rooms',
    sourceId: client.id,
    targetId: server.id,
    type: 'api',
    operation: 'GET /rooms',
    description: 'The client reads rooms from the server.',
    basis: 'inferred',
    inputs: [],
    outputs: ['Rooms'],
    effects: ['HTTP request'],
    errors: [],
    evidence: [clientRef, serverRef],
    contractSides: {
      source: { summary: 'Client expectation', evidence: [clientRef] },
      target: { summary: 'Server guarantee', evidence: [serverRef] },
    },
  };
  state = await workspace.submitAnalysis(guard({ relationships: [relationship] }));
  const link = {
    id: 'evidence:rooms-contract',
    kind: 'guidance',
    nodeId: relationship.id,
    ruleIds: [],
    title: 'Rooms contract',
    description: 'Links the investigated contract.',
    classification: 'current-requirement',
    passageRef: clientRef,
    authorityRef: serverRef,
    implementationRef: clientRef,
    evidence: [clientRef, serverRef],
  };
  state = await workspace.submitAnalysis(guard({ stateRevision: state.stateRevision, evidenceLinks: [link] }));
  state = await workspace.submitAnalysis(guard({
    stateRevision: state.stateRevision,
    relationships: [{
      ...relationship,
      contractSides: {
        ...relationship.contractSides,
        target: { summary: 'Server guarantee after reassessment', evidence: [serverRef] },
      },
    }],
  }));
  assert.equal(state.agentAnalysis.relationships[0].stale, false);
  assert.equal(state.agentAnalysis.evidenceLinks[0].stale, true);

  await writeFile(path.join(repository, 'server.js'), 'export const rooms = () => [{ id: 1 }];\n');
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.relationships[0].stale, true);
  assert.match(state.agentAnalysis.relationships[0].staleReasons.join(' '), /Supporting source changed/);

  const reopened = createWorkspace(workspaceBase);
  await reopened.initialize(repository);
  assert.equal(reopened.state().agentAnalysis.relationships[0].stale, true);
  state = await reopened.submitAnalysis(guard({ relationships: [relationship] }));
  assert.equal(state.agentAnalysis.relationships[0].stale, false);
  const reopenedCurrent = createWorkspace(workspaceBase);
  await reopenedCurrent.initialize(repository);
  assert.equal(reopenedCurrent.state().agentAnalysis.relationships[0].stale, false);
});
