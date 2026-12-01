import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function post(baseUrl, pathname, value) {
  const response = await fetch(baseUrl + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  return { response, value: await response.json() };
}

function guarded(state, value = {}) {
  return {
    root: state.snapshot.root,
    revision: state.snapshot.revision,
    ...value,
  };
}

test('host agent context and analysis share state with the browser and reject stale work', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-agent-analysis-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(
    path.join(repository, 'frontend.js'),
    "export async function loadRoom(id) { return fetch('/api/rooms/' + id); }\n"
  );
  await writeFile(path.join(repository, 'backend.js'), 'export function getRoom(id) { return { id }; }\n');
  await writeFile(path.join(repository, 'README.md'), '# Room fixture\n');

  const workspaceBase = path.join(temporary, 'workspace');
  const workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const unchangedRevision = state.stateRevision;
  state = await workspace.refresh();
  assert.equal(state.stateRevision, unchangedRevision);

  const server = createApp(workspace);
  const baseUrl = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const health = await (await fetch(baseUrl + '/api/health')).json();
  assert.equal(health.app, 'Cthru');
  assert.equal(health.apiVersion, 2);
  assert.equal(health.workspaceBase, path.join(temporary, 'workspace'));

  const frontend = state.snapshot.files.find((file) => file.path === 'frontend.js');
  const backend = state.snapshot.files.find((file) => file.path === 'backend.js');
  const documentation = state.snapshot.files.find((file) => file.path === 'README.md');
  const loadRoom = frontend.symbols.find((symbol) => symbol.name === 'loadRoom');
  const ruleRaw = `id: room-api
title: Room API
requirement: Room API access must preserve the room identifier.
categories: [Codebase, Verification]
include: [frontend.js]
rationale: Returning users need the requested room.
`;
  state = await workspace.saveRule(ruleRaw, null, null, state.stateRevision);
  const contextResult = await post(
    baseUrl,
    '/api/context',
    guarded(state, { selection: { kind: 'symbol', id: loadRoom.id } })
  );
  assert.equal(contextResult.response.status, 200);
  const context = contextResult.value;
  assert.equal(context.repositoryId, state.repositoryId);
  assert.equal(context.snapshotRevision, state.snapshot.revision);
  assert.equal(context.stateRevision, state.stateRevision);
  assert.equal(context.sourceExcerpts[0].fileId, frontend.id);
  assert.equal(context.applicableRules[0].id, 'room-api');

  const update = {
    schemaVersion: 1,
    repositoryId: context.repositoryId,
    snapshotRevision: context.snapshotRevision,
    stateRevision: context.stateRevision,
    groups: [
      {
        id: 'group:room-client',
        title: 'Room client',
        parentId: 'repository',
        fileIds: [frontend.id],
        evidence: [{ fileId: frontend.id, startLine: 1, endLine: 1 }],
      },
    ],
    roles: [
      {
        nodeId: loadRoom.id,
        title: 'Load room',
        responsibility: 'Requests one room from the backend API.',
        basis: 'documented',
        inputs: ['Room identifier'],
        outputs: ['Fetch promise'],
        effects: ['Performs an HTTP request'],
        dependencies: ['Browser fetch'],
        consumers: [],
        evidence: [{ fileId: frontend.id, startLine: 1, endLine: 1 }],
      },
    ],
    relationships: [
      {
        id: 'relationship:room-api',
        sourceId: loadRoom.id,
        targetId: backend.id,
        type: 'api',
        operation: 'GET /api/rooms/:id',
        description: 'The room client requests a room record from the server.',
        basis: 'inferred',
        inputs: ['Room identifier'],
        outputs: ['Room response'],
        effects: ['Network request'],
        errors: ['Network or HTTP failure'],
        evidence: [{ fileId: frontend.id, startLine: 1, endLine: 1 }],
      },
    ],
    assessments: [
      {
        ruleId: 'room-api',
        fileIds: [frontend.id],
        assessment: 'no-violation-found',
        reasoning: 'The request includes the supplied room identifier.',
        uncertainty: 'No runtime response was observed.',
        evidence: [{ fileId: frontend.id, startLine: 1, endLine: 1 }],
      },
    ],
  };
  const accepted = await post(baseUrl, '/api/analysis', guarded(state, { update }));
  assert.equal(accepted.response.status, 200);
  state = accepted.value;
  assert.equal(state.agentAnalysis.groups[0].title, 'Room client');
  assert.equal(state.agentAnalysis.roles[0].stale, false);
  assert.equal(state.agentAnalysis.relationships[0].operation, 'GET /api/rooms/:id');
  assert.notEqual(state.stateRevision, context.stateRevision);
  const relationshipContext = await workspace.context({
    kind: 'relationship',
    id: 'relationship:room-api',
  });
  assert.equal(relationshipContext.selection.relationship.id, 'relationship:room-api');
  assert.deepEqual(new Set(relationshipContext.selection.fileIds), new Set([frontend.id, backend.id]));
  const packageContext = await workspace.context({
    kind: 'package',
    id: state.snapshot.packages[0].id,
  });
  assert.equal(packageContext.selection.kind, 'package');
  assert.equal(packageContext.savedAnalysis.roles[0].nodeId, loadRoom.id);
  assert.equal(packageContext.savedAnalysis.relationships[0].id, 'relationship:room-api');
  const emptyUpdate = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    groups: [],
    roles: [],
    relationships: [],
    assessments: [],
  });
  assert.equal(emptyUpdate.stateRevision, state.stateRevision);

  const staleState = await post(baseUrl, '/api/analysis', guarded(state, { update }));
  assert.equal(staleState.response.status, 409);
  assert.equal(staleState.value.code, 'STATE_STALE');
  assert.equal(workspace.state().agentAnalysis.groups.length, 1);
  assert.equal(workspace.state().validationErrors.at(-1).code, 'STATE_STALE');

  const invalid = {
    ...update,
    stateRevision: state.stateRevision,
    roles: [],
    groups: [
      {
        id: 'group:fixture-docs',
        title: 'Fixture docs',
        parentId: 'repository',
        fileIds: [documentation.id],
        evidence: [{ fileId: documentation.id, startLine: 99, endLine: 99 }],
      },
    ],
    relationships: [],
    assessments: [],
  };
  const rejected = await post(baseUrl, '/api/analysis', guarded(state, { update: invalid }));
  assert.equal(rejected.response.status, 422);
  assert.match(rejected.value.error, /beyond/);
  assert.equal(workspace.state().agentAnalysis.roles[0].title, 'Load room');
  const reopened = createWorkspace(workspaceBase);
  await reopened.initialize(repository);
  assert.equal(reopened.state().agentAnalysis.roles[0].title, 'Load room');
  assert.match(reopened.state().validationErrors.at(-1).error, /beyond/);

  await writeFile(
    path.join(state.workspace, 'rules', 'room-api.yaml'),
    ruleRaw.replace('title: Room API', 'title: Updated room API')
  );
  const staleRules = await post(
    baseUrl,
    '/api/analysis',
    guarded(state, {
      update: { ...update, stateRevision: state.stateRevision },
    })
  );
  assert.equal(staleRules.response.status, 409);
  assert.equal(staleRules.value.code, 'RULES_STALE');
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.assessments[0].stale, true);

  await writeFile(
    path.join(repository, 'frontend.js'),
    "export async function loadRoom(id) { return fetch('/api/v2/rooms/' + id); }\n"
  );
  const dirty = await post(
    baseUrl,
    '/api/analysis',
    guarded(state, {
      update: { ...update, stateRevision: state.stateRevision },
    })
  );
  assert.equal(dirty.response.status, 409);
  assert.equal(dirty.value.code, 'WORKTREE_STALE');
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.groups[0].stale, true);
  assert.equal(state.agentAnalysis.roles[0].stale, true);
  assert.equal(state.agentAnalysis.relationships[0].stale, true);
  assert.equal(state.agentAnalysis.assessments[0].stale, true);

  const latestContext = await workspace.context({
    kind: 'file',
    id: backend.id,
  });
  const unrelated = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: latestContext.repositoryId,
    snapshotRevision: latestContext.snapshotRevision,
    stateRevision: latestContext.stateRevision,
    groups: [
      {
        id: 'group:room-server',
        title: 'Room server',
        parentId: 'repository',
        fileIds: [backend.id],
        evidence: [{ fileId: backend.id, startLine: 1, endLine: 1 }],
      },
    ],
  });
  assert.equal(unrelated.agentAnalysis.groups.find((group) => group.id === 'group:room-server').stale, false);
  assert.equal(unrelated.agentAnalysis.groups.find((group) => group.id === 'group:room-client').stale, true);
});

test('server workspace lock is exclusive and does not create storage inside an explicit subject', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-agent-lock-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  const invalidBase = path.join(repository, '.cthru-analysis');
  const invalidWorkspace = createWorkspace(invalidBase);
  await assert.rejects(() => invalidWorkspace.acquireServerLock(repository), /separate/);
  await assert.rejects(() => stat(invalidBase), { code: 'ENOENT' });
  const previousDirectory = process.cwd();
  const implicitBase = path.join(repository, '.implicit-cthru');
  process.chdir(repository);
  try {
    await assert.rejects(() => createWorkspace(implicitBase).acquireServerLock(), /separate/);
  } finally {
    process.chdir(previousDirectory);
  }
  await assert.rejects(() => stat(implicitBase), { code: 'ENOENT' });

  const base = path.join(temporary, 'workspace');
  const first = createWorkspace(base);
  const second = createWorkspace(base);
  const release = await first.acquireServerLock(repository);
  await assert.rejects(() => second.acquireServerLock(repository), /Another Cthru server/);
  await release();
  const releaseSecond = await second.acquireServerLock(repository);
  await releaseSecond();
});
