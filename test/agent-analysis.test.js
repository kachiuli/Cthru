import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server/http.js';
import {
  emptyAgentAnalysis,
  markAgentAnalysisStale,
  validateAndMergeAgentAnalysis,
} from '../src/server/agent-analysis.js';
import { createWorkspace } from '../src/server/workspace.js';

test('empty analysis freshness does not inspect structural state', () => {
  const analysis = emptyAgentAnalysis();
  const inaccessibleSnapshot = new Proxy({}, {
    get() { throw new Error('empty freshness inspected the snapshot'); },
  });
  assert.deepEqual(markAgentAnalysisStale(analysis, inaccessibleSnapshot, []), analysis);
});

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

function diagramUpdate(state, id, fileId) {
  return {
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    diagrams: [{
      id,
      title: 'Local deployment',
      kind: 'deployment',
      basis: 'documented',
      evidence: [{ fileId, startLine: 1, endLine: 1 }],
      nodes: [{ id: 'web', kind: 'service', label: 'Web', evidenceIndex: 0 }],
      edges: [],
    }],
  };
}

test('analysis submission distinguishes unreadable evidence from changed source without replacing valid analysis', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-unreadable-evidence-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  const documentationPath = path.join(repository, 'README.md');
  await writeFile(documentationPath, '# Deployment\n');
  await writeFile(path.join(repository, 'Caddyfile'), 'reverse_proxy localhost:3000\n');

  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const documentation = state.snapshot.files.find((file) => file.path === 'README.md');
  const restricted = state.snapshot.files.find((file) => file.path === 'Caddyfile');
  assert.equal(restricted.readable, false);

  state = await workspace.submitAnalysis(diagramUpdate(state, 'diagram:valid', documentation.id));
  const lastValidAnalysis = structuredClone(state.agentAnalysis);

  await assert.rejects(
    workspace.submitAnalysis(diagramUpdate(state, 'diagram:restricted', restricted.id)),
    (error) => {
      assert.equal(error.code, 'EVIDENCE_SOURCE_UNAVAILABLE');
      assert.equal(error.status, 422);
      assert.match(error.message, /diagrams\[0\]\.evidence\[0\].*readable source/i);
      assert.doesNotMatch(error.message, /Caddyfile|reverse_proxy|subject/i);
      assert.deepEqual(error.details, []);
      return true;
    }
  );
  assert.deepEqual(workspace.state().agentAnalysis, lastValidAnalysis);
  assert.equal(workspace.state().validationErrors.at(-1).code, 'EVIDENCE_SOURCE_UNAVAILABLE');
  assert.doesNotMatch(
    JSON.stringify(workspace.state().validationErrors.at(-1)),
    /Caddyfile|reverse_proxy|subject/i
  );

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  assert.deepEqual(workspace.state().agentAnalysis, lastValidAnalysis);
  state = workspace.state();
  await rm(documentationPath);

  await assert.rejects(
    workspace.submitAnalysis(diagramUpdate(state, 'diagram:changed', documentation.id)),
    (error) => {
      assert.equal(error.code, 'WORKTREE_STALE');
      assert.equal(error.status, 409);
      assert.deepEqual(error.details, []);
      assert.doesNotMatch(
        JSON.stringify({ message: error.message, details: error.details }),
        /README|cthru-unreadable-evidence|subject/i
      );
      return true;
    }
  );
  assert.deepEqual(workspace.state().agentAnalysis, lastValidAnalysis);
  assert.equal(workspace.state().validationErrors.at(-1).code, 'WORKTREE_STALE');
});

test('host agent context and analysis share state with the browser and reject stale work', async (t) => {
  // Arrange one tiny repository, publish it through the same workspace used by the browser,
  // and confirm a no-op refresh does not create a new state revision.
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
  assert.equal(health.inventoryRevision, state.snapshot.inventoryRevision);
  assert.match(health.samplePath.replaceAll('\\', '/'), /examples\/checkout\/subject$/);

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
  // Phase 1: the host agent receives source and rule context for the selected function.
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
  // Phase 2: one guarded transaction publishes a group, role, relationship and assessment.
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

  // Phase 3: stale or invalid submissions fail atomically and preserve the last valid analysis.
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

  // Phase 4: changes to policy or cited source invalidate only the evidence that depended on them.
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
  // Phase 5: new analysis for an unrelated file remains current while the earlier client analysis stays stale.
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

test('semantic membership invalidation remains stale across refresh and restart until replacement', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-semantic-stale-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'client.js'), 'export function load() { return 1; }\n');
  await writeFile(path.join(repository, 'server.js'), 'export function serve() { return 2; }\n');
  await writeFile(path.join(repository, 'unrelated.js'), 'export function keep() { return 3; }\n');

  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const client = state.snapshot.files.find((file) => file.path === 'client.js');
  const server = state.snapshot.files.find((file) => file.path === 'server.js');
  const unrelated = state.snapshot.files.find((file) => file.path === 'unrelated.js');
  const keep = unrelated.symbols.find((symbol) => symbol.name === 'keep');
  const analysisUpdate = (value) => ({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    ...value,
  });
  const group = (fileIds, title = 'Delivery', evidenceFile = client) => ({
    id: 'group:delivery',
    title,
    parentId: 'repository',
    fileIds,
    evidence: [{ fileId: evidenceFile.id, startLine: 1, endLine: 1 }],
  });
  const groupRole = {
    nodeId: 'group:delivery',
    title: 'Delivery feature',
    responsibility: 'Coordinates the delivery flow.',
    basis: 'inferred',
    inputs: [],
    outputs: [],
    effects: [],
    dependencies: [],
    consumers: [],
    evidence: [{ fileId: client.id, startLine: 1, endLine: 1 }],
  };
  const groupRelationship = {
    id: 'relationship:delivery-server',
    sourceId: 'group:delivery',
    targetId: server.id,
    type: 'api',
    operation: 'GET /delivery',
    description: 'The delivery feature asks the server for data.',
    basis: 'inferred',
    inputs: [],
    outputs: [],
    effects: [],
    errors: [],
    evidence: [{ fileId: client.id, startLine: 1, endLine: 1 }],
  };
  const unrelatedRole = {
    nodeId: keep.id,
    title: 'Keep unrelated data',
    responsibility: 'Remains independent from delivery membership.',
    basis: 'inferred',
    inputs: [],
    outputs: [],
    effects: [],
    dependencies: [],
    consumers: [],
    evidence: [{ fileId: unrelated.id, startLine: 1, endLine: 1 }],
  };

  state = await workspace.submitAnalysis(
    analysisUpdate({
      groups: [group([client.id])],
      roles: [groupRole, unrelatedRole],
      relationships: [groupRelationship],
    })
  );
  state = await workspace.submitAnalysis(analysisUpdate({ groups: [group([client.id, server.id])] }));
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === groupRole.nodeId).stale, true);
  assert.equal(
    state.agentAnalysis.relationships.find((record) => record.id === groupRelationship.id).stale,
    true
  );
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === keep.id).stale, false);

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === groupRole.nodeId).stale, true);
  assert.equal(
    state.agentAnalysis.relationships.find((record) => record.id === groupRelationship.id).stale,
    true
  );
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === groupRole.nodeId).stale, true);
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === keep.id).stale, false);

  state = await workspace.submitAnalysis(
    analysisUpdate({ roles: [groupRole], relationships: [groupRelationship] })
  );
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === groupRole.nodeId).stale, false);
  state = await workspace.submitAnalysis(
    analysisUpdate({ groups: [group([client.id, server.id], 'Delivery flow', server)] })
  );
  state = await workspace.submitAnalysis(analysisUpdate({ groups: [group([client.id, server.id])] }));
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === groupRole.nodeId).stale, true);
  assert.equal(
    state.agentAnalysis.relationships.find((record) => record.id === groupRelationship.id).stale,
    true
  );
  state = await workspace.submitAnalysis(
    analysisUpdate({ roles: [groupRole], relationships: [groupRelationship] })
  );
  assert.equal(state.agentAnalysis.roles.find((role) => role.nodeId === groupRole.nodeId).stale, false);
  assert.equal(
    state.agentAnalysis.relationships.find((record) => record.id === groupRelationship.id).stale,
    false
  );
});

test('explicit removals are atomic, reject dangling stale records, and survive restart', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-agent-remove-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'a.js'), 'export function a() { return 1; }\n');
  await writeFile(path.join(repository, 'b.js'), 'export function b() { return 2; }\n');

  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const a = state.snapshot.files.find((file) => file.path === 'a.js');
  const b = state.snapshot.files.find((file) => file.path === 'b.js');
  const ruleRaw = `id: group-removal
title: Group removal
requirement: The grouped files must remain traceable.
categories: [Codebase]
include: [a.js]
rationale: Removal must not leave an assessment behind.
`;
  state = await workspace.saveRule(ruleRaw, null, null, state.stateRevision);
  const update = (value) => ({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    ...value,
  });
  const group = (fileIds) => ({
    id: 'group:removable',
    title: 'Removable group',
    parentId: 'repository',
    fileIds,
    evidence: [{ fileId: a.id, startLine: 1, endLine: 1 }],
  });
  const role = {
    nodeId: 'group:removable',
    title: 'Removable responsibility',
    responsibility: 'Provides a removable semantic grouping.',
    basis: 'inferred',
    inputs: [],
    outputs: [],
    effects: [],
    dependencies: [],
    consumers: [],
    evidence: [{ fileId: a.id, startLine: 1, endLine: 1 }],
  };
  const relationship = {
    id: 'relationship:removable-edge',
    sourceId: 'group:removable',
    targetId: b.id,
    type: 'call',
    operation: 'delegate',
    description: 'The removable group delegates work.',
    basis: 'inferred',
    inputs: [],
    outputs: [],
    effects: [],
    errors: [],
    evidence: [{ fileId: a.id, startLine: 1, endLine: 1 }],
  };
  const assessment = {
    ruleId: 'group-removal',
    fileIds: [a.id],
    assessment: 'no-violation-found',
    reasoning: 'The grouped file remains traceable in this fixture.',
    uncertainty: '',
    evidence: [{ fileId: a.id, startLine: 1, endLine: 1 }],
  };
  state = await workspace.submitAnalysis(
    update({
      groups: [group([a.id])],
      roles: [role],
      relationships: [relationship],
      assessments: [assessment],
    })
  );
  state = await workspace.submitAnalysis(update({ groups: [group([a.id, b.id])] }));
  assert.equal(state.agentAnalysis.roles[0].stale, true);
  const beforeRejectedRemoval = state.stateRevision;
  await assert.rejects(
    workspace.submitAnalysis(update({ remove: { groups: ['group:removable'] } })),
    /still referenced/
  );
  assert.equal(workspace.state().stateRevision, beforeRejectedRemoval);
  assert.equal(workspace.state().agentAnalysis.groups.length, 1);

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.equal(state.agentAnalysis.groups.length, 1);
  assert.equal(state.agentAnalysis.roles[0].stale, true);

  state = await workspace.submitAnalysis(
    update({
      remove: { groups: ['group:removable'] },
      groups: [group([a.id])],
      roles: [role],
      relationships: [relationship],
    })
  );
  assert.equal(state.agentAnalysis.groups.length, 1);
  assert.equal(state.agentAnalysis.roles[0].stale, false);
  assert.equal(state.agentAnalysis.relationships[0].stale, false);

  const beforeNoop = state.stateRevision;
  state = await workspace.submitAnalysis(
    update({
      remove: { groups: [], roles: [], relationships: [], assessments: [] },
    })
  );
  assert.equal(state.stateRevision, beforeNoop);

  state = await workspace.submitAnalysis(
    update({
      remove: {
        groups: ['group:removable'],
        roles: ['group:removable'],
        relationships: ['relationship:removable-edge'],
        assessments: ['group-removal'],
      },
    })
  );
  assert.deepEqual(state.agentAnalysis, {
    groups: [],
    roles: [],
    relationships: [],
    assessments: [],
    evidenceLinks: [],
    diagrams: [],
  });

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  assert.deepEqual(workspace.state().agentAnalysis, {
    groups: [],
    roles: [],
    relationships: [],
    assessments: [],
    evidenceLinks: [],
    diagrams: [],
  });
});

test('legacy records retain verified structural roles and stale uncertain semantic dependencies', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-agent-legacy-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'legacy.js'), 'export function legacy() { return true; }\n');
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const file = state.snapshot.files[0];
  const symbol = file.symbols[0];
  const role = (nodeId, title) => ({
    nodeId,
    title,
    responsibility: 'Represents an older persisted record.',
    basis: 'inferred',
    inputs: [],
    outputs: [],
    effects: [],
    dependencies: [],
    consumers: [],
    evidence: [{ fileId: file.id, startLine: 1, endLine: 1 }],
  });
  state = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    groups: [
      {
        id: 'group:legacy',
        title: 'Legacy group',
        parentId: 'repository',
        fileIds: [file.id],
        evidence: [{ fileId: file.id, startLine: 1, endLine: 1 }],
      },
    ],
    roles: [
      role(symbol.id, 'Verified structural role'),
      role(file.id, 'Missing source provenance'),
      role('group:legacy', 'Unproven semantic role'),
    ],
  });
  const filename = path.join(state.workspace, 'analysis.json');
  const persisted = JSON.parse(await readFile(filename, 'utf8'));
  persisted.version = 1;
  delete persisted.agentAnalysis.groups[0].semanticFingerprint;
  for (const record of persisted.agentAnalysis.roles) {
    delete record.semanticDependencies;
    delete record.structuralDependencies;
    delete record.snapshotRevision;
    delete record.stale;
  }
  persisted.agentAnalysis.roles.find((record) => record.nodeId === 'group:legacy').updatedAt =
    '2000-01-01T00:00:00.000Z';
  delete persisted.agentAnalysis.roles.find((record) => record.nodeId === file.id).sourceHashes;
  await writeFile(filename, JSON.stringify(persisted));

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.equal(state.agentAnalysis.groups[0].stale, false);
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === symbol.id).stale, false);
  assert.ok(state.agentAnalysis.roles.find((record) => record.nodeId === symbol.id).structuralDependencies);
  assert.equal(
    state.agentAnalysis.roles.find((record) => record.nodeId === symbol.id).snapshotRevision,
    state.snapshot.revision
  );
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === file.id).stale, true);
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === 'group:legacy').stale, true);
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === symbol.id).stale, false);
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === 'group:legacy').stale, true);
});

for (const refresh of [false, true]) test(
  refresh ? 'a concurrent refresh cannot attach old evidence to the new snapshot'
    : 'analysis submission rejects a source edit made while evidence is being verified', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-analysis-precommit-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  const endpointPath = path.join(repository, 'endpoint.js');
  await writeFile(endpointPath, 'export const endpoint = 1;\n');
  await writeFile(path.join(repository, 'README.md'), '# Endpoint contract\n');

  let evidenceStarted;
  let resumeEvidence;
  const started = new Promise((resolve) => (evidenceStarted = resolve));
  const resume = new Promise((resolve) => (resumeEvidence = resolve));
  const workspace = createWorkspace(path.join(temporary, 'workspace'), {
    beforeEvidenceRead: async () => {
      evidenceStarted();
      await resume;
    },
  });
  const state = await workspace.scan(repository);
  const endpoint = state.snapshot.files.find((file) => file.path === 'endpoint.js');
  const documentation = state.snapshot.files.find((file) => file.path === 'README.md');
  const submission = workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    roles: [
      {
        nodeId: endpoint.id,
        title: 'Endpoint value',
        responsibility: 'Provides the documented endpoint value.',
        basis: 'documented',
        inputs: [],
        outputs: ['value'],
        effects: [],
        dependencies: [],
        consumers: [],
        evidence: [{ fileId: documentation.id, startLine: 1, endLine: 1 }],
      },
    ],
  });

  await Promise.race([
    started,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Evidence hook was not reached.')), 1_000)),
  ]);
  await writeFile(endpointPath, 'export const endpoint = 2;\n');
  if (refresh) await workspace.refresh();
  resumeEvidence();
  await assert.rejects(submission, (error) => error.code === (refresh ? 'STATE_STALE' : 'WORKTREE_STALE'));
  assert.equal(workspace.state().agentAnalysis.roles.length, 0);
});

test('resolution-only alias changes stale dependent roles and relationships', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-resolution-stale-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(path.join(repository, 'src'), { recursive: true });
  await writeFile(
    path.join(repository, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@data': ['src/a.ts'] } } })
  );
  await writeFile(
    path.join(repository, 'src', 'app.ts'),
    "import { value } from '@data';\nexport function app() { return value; }\n"
  );
  await writeFile(path.join(repository, 'src', 'a.ts'), 'export const value = 1;\n');
  await writeFile(path.join(repository, 'src', 'b.ts'), 'export const value = 1;\n');

  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  const appFile = state.snapshot.files.find((file) => file.path === 'src/app.ts');
  const aFile = state.snapshot.files.find((file) => file.path === 'src/a.ts');
  const app = appFile.symbols.find((symbol) => symbol.name === 'app');
  const update = (value) => ({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    ...value,
  });
  state = await workspace.submitAnalysis(
    update({
      roles: [
        {
          nodeId: app.id,
          title: 'Read aliased data',
          responsibility: 'Returns the value selected by the project alias.',
          basis: 'inferred',
          evidence: [{ fileId: appFile.id, startLine: 1, endLine: 2 }],
        },
      ],
      relationships: [
        {
          id: 'relationship:aliased-data',
          sourceId: appFile.id,
          targetId: aFile.id,
          type: 'import',
          description: 'The application imports the configured data module.',
          basis: 'inferred',
          evidence: [{ fileId: appFile.id, startLine: 1, endLine: 1 }],
        },
      ],
    })
  );
  assert.equal(state.agentAnalysis.roles[0].stale, false);
  await writeFile(
    path.join(repository, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@data': ['src/b.ts'] } } })
  );
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.roles[0].stale, true);
  assert.equal(state.agentAnalysis.relationships[0].stale, true);
  assert.ok(state.agentAnalysis.roles[0].staleReasons?.some((reason) => /dependenc|contract/i.test(reason)));
});

test('package membership changes stale an area role again after reassessment', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-package-stale-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(path.join(repository, 'src'), { recursive: true });
  await writeFile(path.join(repository, 'package.json'), '{"name":"membership-fixture"}\n');
  await writeFile(path.join(repository, 'src', 'first.js'), 'export const first = 1;\n');
  const secondPath = path.join(repository, 'src', 'second.js');

  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  const packageId = state.snapshot.packages[0].id;
  const first = state.snapshot.files.find((file) => file.path === 'src/first.js');
  const submit = () =>
    workspace.submitAnalysis({
      schemaVersion: 1,
      repositoryId: state.repositoryId,
      snapshotRevision: state.snapshot.revision,
      stateRevision: state.stateRevision,
      roles: [
        {
          nodeId: packageId,
          title: 'Membership fixture',
          responsibility: 'Describes the files in this package.',
          basis: 'inferred',
          evidence: [{ fileId: first.id, startLine: 1, endLine: 1 }],
        },
      ],
    });
  state = await submit();
  await writeFile(secondPath, 'export const second = 2;\n');
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.roles[0].stale, true);
  assert.ok(state.agentAnalysis.roles[0].staleReasons?.some((reason) => /membership/i.test(reason)));
  state = await submit();
  assert.equal(state.agentAnalysis.roles[0].stale, false);
  await rm(secondPath);
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.roles[0].stale, true);
});

test('legacy ambiguous IDs and changed callable facts cannot migrate as current', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-symbol-migration-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(
    path.join(repository, 'functions.ts'),
    'export function first(value: string): string { return value; }\n' +
      'export function second(value: string): string { return value; }\n'
  );
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const file = state.snapshot.files[0];
  const [first, second] = file.symbols;
  const makeRole = (symbol) => ({
    nodeId: symbol.id,
    title: symbol.name,
    responsibility: `Describes ${symbol.name}.`,
    basis: 'inferred',
    evidence: [{ fileId: file.id, startLine: symbol.startLine, endLine: symbol.endLine }],
  });
  state = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    roles: [makeRole(first), makeRole(second)],
  });
  const persistedFile = path.join(state.workspace, 'analysis.json');
  const persisted = JSON.parse(await readFile(persistedFile, 'utf8'));
  const persistedSymbols = persisted.snapshot.files[0].symbols;
  persistedSymbols[0].signature = 'first(value: number): number';
  persistedSymbols[0].parameters = [{ name: 'value', type: 'number', optional: false, rest: false }];
  for (const record of persisted.agentAnalysis.roles) delete record.symbolDependencies;
  await writeFile(persistedFile, JSON.stringify(persisted));

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === first.id).stale, true);
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === second.id).stale, false);
  assert.ok(state.agentAnalysis.roles.find((record) => record.nodeId === second.id).symbolDependencies);

  const ambiguousPersisted = JSON.parse(await readFile(persistedFile, 'utf8'));
  ambiguousPersisted.snapshot.files[0].symbols[1].id = first.id;
  const firstRole = ambiguousPersisted.agentAnalysis.roles.find((record) => record.nodeId === first.id);
  firstRole.stale = false;
  firstRole.staleReasons = [];
  delete firstRole.symbolDependencies;
  await writeFile(persistedFile, JSON.stringify(ambiguousPersisted));
  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  const migrated = state.agentAnalysis.roles.find((record) => record.nodeId === first.id);
  assert.equal(migrated.stale, true);
  assert.ok(migrated.staleReasons.some((reason) => /ambiguous/i.test(reason)));
});

test('truncated inventories reject fresh broad claims but keep file-scoped work usable', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-incomplete-membership-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'package.json'), '{"name":"incomplete-fixture"}\n');
  await writeFile(path.join(repository, 'index.js'), 'export const value = 1;\n');
  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  const state = await workspace.scan(repository);
  const snapshot = {
    ...state.snapshot,
    coverage: { ...state.snapshot.coverage, inventoryTruncated: true },
  };
  const file = snapshot.files.find((candidate) => candidate.path === 'index.js');
  const packageId = snapshot.packages[0].id;
  const updateFor = (nodeId) => ({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: snapshot.revision,
    stateRevision: state.stateRevision,
    roles: [
      {
        nodeId,
        title: 'Scoped role',
        responsibility: 'Describes the selected scope.',
        basis: 'inferred',
        evidence: [{ fileId: file.id, startLine: 1, endLine: 1 }],
      },
    ],
  });
  assert.throws(
    () =>
      validateAndMergeAgentAnalysis({
        snapshot,
        rules: state.rules,
        current: state.agentAnalysis,
        update: updateFor(packageId),
        expected: { repositoryId: state.repositoryId, stateRevision: state.stateRevision },
      }),
    /membership is incomplete/
  );
  const fileScoped = validateAndMergeAgentAnalysis({
    snapshot,
    rules: state.rules,
    current: state.agentAnalysis,
    update: updateFor(file.id),
    expected: { repositoryId: state.repositoryId, stateRevision: state.stateRevision },
  });
  assert.equal(fileScoped.roles[0].stale, false);

  const completeBroad = validateAndMergeAgentAnalysis({
    snapshot: state.snapshot,
    rules: state.rules,
    current: state.agentAnalysis,
    update: updateFor(packageId),
    expected: { repositoryId: state.repositoryId, stateRevision: state.stateRevision },
  });
  const marked = markAgentAnalysisStale(completeBroad, snapshot, state.rules, state.snapshot);
  assert.equal(marked.roles[0].stale, true);
  assert.ok(marked.roles[0].staleReasons.some((reason) => /incomplete/i.test(reason)));
});

test('legacy raw structural stamps migrate only when normalized semantics are unchanged', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-legacy-edge-stamp-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), "import './data.js';\nexport const app = true;\n");
  await writeFile(path.join(repository, 'stable.js'), "import './other.js';\nexport const stable = true;\n");
  await writeFile(path.join(repository, 'data.js'), 'export const data = true;\n');
  await writeFile(path.join(repository, 'other.js'), 'export const other = true;\n');
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const app = state.snapshot.files.find((file) => file.path === 'app.js');
  const stable = state.snapshot.files.find((file) => file.path === 'stable.js');
  const role = (file, title) => ({
    nodeId: file.id,
    title,
    responsibility: `Describes ${file.path}.`,
    basis: 'inferred',
    evidence: [{ fileId: file.id, startLine: 1, endLine: 2 }],
  });
  state = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    roles: [role(app, 'Changed legacy dependency'), role(stable, 'Stable legacy dependency')],
  });
  const persistedFile = path.join(state.workspace, 'analysis.json');
  const persisted = JSON.parse(await readFile(persistedFile, 'utf8'));
  persisted.snapshot.edges = persisted.snapshot.edges.map((edge) => {
    const legacy = { ...edge, legacyOnlyNull: null };
    delete legacy.moduleLoad;
    delete legacy.moduleLoadReason;
    legacy.bindings = (legacy.bindings ?? []).map((binding) => {
      const value = { ...binding };
      delete value.explicitTypeOnly;
      return value;
    });
    return legacy;
  });
  const appEdge = persisted.snapshot.edges.find((edge) => edge.sourceId === app.id);
  const other = persisted.snapshot.files.find((file) => file.path === 'other.js');
  appEdge.targetId = other.id;
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const legacyNodeStamp = (fileId) => {
    const file = persisted.snapshot.files.find((candidate) => candidate.id === fileId);
    const incident = persisted.snapshot.edges
      .filter((edge) => edge.sourceId === fileId || edge.targetId === fileId)
      .sort((left, right) => left.id.localeCompare(right.id));
    const fileStamp = digest([
      file.id,
      file.supported,
      file.analysisStatus,
      file.analysisComplete,
      file.dependenciesConfigComplete,
      file.configContext,
      file.exports,
      file.parseDiagnostics,
      incident,
    ]);
    return digest(['node', fileId, null, [[fileId, fileStamp]]]);
  };
  for (const record of persisted.agentAnalysis.roles) {
    record.structuralDependencies = { [record.nodeId]: legacyNodeStamp(record.nodeId) };
  }
  const unchangedRecord = persisted.agentAnalysis.roles.find((record) => record.nodeId === stable.id);
  const stableLegacyStamp = unchangedRecord.structuralDependencies[stable.id];
  await writeFile(persistedFile, JSON.stringify(persisted));

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  const changed = state.agentAnalysis.roles.find((record) => record.nodeId === app.id);
  const unchanged = state.agentAnalysis.roles.find((record) => record.nodeId === stable.id);
  assert.equal(changed.stale, true);
  assert.ok(changed.staleReasons.some((reason) => /dependenc|contract/i.test(reason)));
  assert.equal(unchanged.stale, false);
  assert.notEqual(unchanged.structuralDependencies[stable.id], stableLegacyStamp);
});
