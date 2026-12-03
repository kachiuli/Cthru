import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkspace } from '../src/server/workspace.js';

test('evidence links validate, page by exact selection, become stale, and retract atomically', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-evidence-links-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'feature.js'), 'export function loadRoom(id) { return id; }\nexport function other() { return 0; }\n');
  await writeFile(path.join(repository, 'feature.test.js'), "import { loadRoom } from './feature.js';\ntest('loads one room', () => expect(loadRoom('a')).toBe('a'));\n");
  await writeFile(path.join(repository, 'GUIDE.md'), '# Room rule\nLoad the selected room identifier.\n');
  await writeFile(path.join(repository, 'AUTHORITY.md'), '# Authority\nGUIDE.md governs room loading.\n');

  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  state = await workspace.saveRule([
    'id: room-loading',
    'title: Preserve room identifiers',
    'requirement: Room loading must preserve the selected identifier.',
    'categories: [Codebase, Static analysis, Verification, Prose]',
    'scope:',
    '  include: [feature.js]',
    'rationale: The caller selected one room.',
    '',
  ].join('\n'), null, null, state.stateRevision);
  const feature = state.snapshot.files.find((file) => file.path === 'feature.js');
  const testFile = state.snapshot.files.find((file) => file.path === 'feature.test.js');
  const guide = state.snapshot.files.find((file) => file.path === 'GUIDE.md');
  const authority = state.snapshot.files.find((file) => file.path === 'AUTHORITY.md');
  const loadRoom = feature.symbols.find((symbol) => symbol.name === 'loadRoom');
  const other = feature.symbols.find((symbol) => symbol.name === 'other');
  const ref = (file, startLine, endLine = startLine) => ({ fileId: file.id, startLine, endLine });
  const update = (values) => ({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    ...values,
  });
  const assertionRef = ref(testFile, 2);
  const implementationRef = ref(feature, 1);
  const passageRef = ref(guide, 2);
  const authorityRef = ref(authority, 2);
  const records = [
    {
      id: 'evidence:load-room-test', kind: 'test-assertion', nodeId: loadRoom.id,
      ruleIds: ['room-loading'], title: 'Loads the selected room',
      description: 'The assertion checks that the selected identifier is preserved.',
      testCase: 'loads one room', assertionRef, implementationRef,
      evidence: [assertionRef, implementationRef],
    },
    {
      id: 'evidence:load-room-guidance', kind: 'guidance', nodeId: loadRoom.id,
      ruleIds: ['room-loading'], title: 'Room loading guidance',
      description: 'The current guide requires the selected identifier.',
      classification: 'current-requirement', passageRef, authorityRef, implementationRef,
      evidence: [passageRef, authorityRef, implementationRef],
    },
  ];
  state = await workspace.submitAnalysis(update({ evidenceLinks: records }));
  assert.equal(state.agentAnalysis.evidenceLinks.length, 2);
  assert.equal(state.agentAnalysis.evidenceLinks.every((link) => !link.stale), true);

  const selected = workspace.query({ collection: 'evidence-links', selection: { kind: 'symbol', id: loadRoom.id }, limit: 10 });
  assert.deepEqual(selected.items.map((item) => item.id).sort(), ['evidence:load-room-guidance', 'evidence:load-room-test']);
  assert.equal(workspace.query({ collection: 'evidence-links', selection: { kind: 'symbol', id: other.id }, limit: 10 }).total, 0);
  const firstPage = workspace.query({ collection: 'evidence-links', limit: 1 });
  const secondPage = workspace.query({ collection: 'evidence-links', offset: firstPage.nextOffset, limit: 1 });
  assert.equal(firstPage.total, 2);
  assert.equal(firstPage.nextOffset, 1);
  assert.deepEqual(
    new Set([...firstPage.items, ...secondPage.items].map((item) => item.id)),
    new Set(records.map((record) => record.id))
  );
  const context = await workspace.context({ kind: 'symbol', id: loadRoom.id });
  assert.equal(context.savedAnalysis.evidenceLinks.length, 2);
  assert.equal(context.savedAnalysis.evidenceLinks[0].sourceHashes, undefined);

  await assert.rejects(workspace.submitAnalysis(update({ evidenceLinks: [{ ...records[1], id: 'evidence:invalid-guidance', authorityRef: undefined, evidence: [passageRef, implementationRef] }] })), /authorityRef is required/);
  await assert.rejects(
    workspace.submitAnalysis(
      update({
        evidenceLinks: [
          { ...records[0], id: 'evidence:unknown-node', nodeId: 'file:not-present.js' },
        ],
      })
    ),
    /unknown node/
  );
  await assert.rejects(
    workspace.submitAnalysis(
      update({
        evidenceLinks: [
          { ...records[0], id: 'evidence:unknown-rule', ruleIds: ['not-a-rule'] },
        ],
      })
    ),
    /unknown rule ID/
  );
  await assert.rejects(
    workspace.submitAnalysis(
      update({
        evidenceLinks: [
          {
            ...records[0],
            id: 'evidence:imprecise-assertion',
            assertionRef: ref(testFile, 1),
          },
        ],
      })
    ),
    /exact assertionRef/
  );
  assert.equal(workspace.state().agentAnalysis.evidenceLinks.length, 2);

  await writeFile(path.join(repository, 'feature.js'), 'export function loadRoom(id) { return String(id); }\nexport function other() { return 0; }\n');
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.evidenceLinks.every((link) => link.stale), true);
  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.equal(state.agentAnalysis.evidenceLinks.every((link) => link.stale), true);

  const currentFeature = state.snapshot.files.find((file) => file.path === 'feature.js');
  const currentImplementationRef = ref(currentFeature, 1);
  const replacement = records.map((record) => ({
    ...record,
    implementationRef: currentImplementationRef,
    evidence: record.evidence.map((reference) => reference.fileId === feature.id ? currentImplementationRef : reference),
  }));
  state = await workspace.submitAnalysis(update({ evidenceLinks: replacement }));
  assert.equal(state.agentAnalysis.evidenceLinks.every((link) => !link.stale), true);
  state = await workspace.submitAnalysis(update({ remove: { evidenceLinks: ['evidence:load-room-guidance'] } }));
  assert.deepEqual(state.agentAnalysis.evidenceLinks.map((link) => link.id), ['evidence:load-room-test']);
  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.deepEqual(state.agentAnalysis.evidenceLinks.map((link) => link.id), ['evidence:load-room-test']);
  state = await workspace.submitAnalysis(update({ remove: { evidenceLinks: ['evidence:load-room-test'] } }));
  assert.deepEqual(state.agentAnalysis.evidenceLinks, []);
  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  assert.deepEqual(workspace.state().agentAnalysis.evidenceLinks, []);
});

test('relationship evidence links follow contract revisions and must retract with their subject', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-relationship-evidence-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(
    path.join(repository, 'flow.js'),
    'export function send(value) { return receive(value); }\nexport function receive(value) { return value; }\n'
  );
  await writeFile(path.join(repository, 'contract.md'), 'Send delegates once.\n');
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const file = state.snapshot.files.find((candidate) => candidate.path === 'flow.js');
  const send = file.symbols.find((symbol) => symbol.name === 'send');
  const receive = file.symbols.find((symbol) => symbol.name === 'receive');
  const reference = { fileId: file.id, startLine: 1, endLine: 2 };
  const contractRef = { fileId: state.snapshot.files.find(item => item.path === 'contract.md').id, startLine: 1, endLine: 1 };
  const relationship = {
    id: 'relationship:send-receive',
    sourceId: send.id,
    targetId: receive.id,
    type: 'call',
    operation: 'receive(value)',
    description: 'Send delegates the value to receive.',
    basis: 'inferred',
    evidence: [reference, contractRef],
  };
  const link = {
    id: 'evidence:send-receive-guidance',
    kind: 'guidance',
    nodeId: relationship.id,
    title: 'Delegation contract',
    description: 'The relationship implements a direct delegation.',
    classification: 'unclassified',
    passageRef: reference,
    evidence: [reference],
  };
  const update = (values) => ({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    ...values,
  });
  state = await workspace.submitAnalysis(
    update({ relationships: [relationship], evidenceLinks: [link] })
  );
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.relationships[0].stale, false);
  assert.equal(state.agentAnalysis.evidenceLinks[0].stale, false, 'existing relationship is a valid evidence subject after refresh');
  await writeFile(path.join(repository, 'contract.md'), 'Delegation is conditional.\n');
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.relationships[0].stale, true);
  assert.equal(state.agentAnalysis.evidenceLinks[0].stale, true, 'a link inherits stale evidence unique to the relationship');
  state = await workspace.submitAnalysis(update({ relationships: [relationship], evidenceLinks: [link] }));
  state = await workspace.submitAnalysis(
    update({ relationships: [{ ...relationship, description: 'Send calls receive once.' }] })
  );
  assert.equal(state.agentAnalysis.evidenceLinks[0].stale, true);
  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.equal(state.agentAnalysis.evidenceLinks[0].stale, true);
  state = await workspace.submitAnalysis(update({ evidenceLinks: [link] }));
  assert.equal(state.agentAnalysis.evidenceLinks[0].stale, false);
  await assert.rejects(
    workspace.submitAnalysis(update({ remove: { relationships: [relationship.id] } })),
    /still referenced/
  );
  assert.equal(workspace.state().agentAnalysis.relationships.length, 1);
  state = await workspace.submitAnalysis(
    update({
      remove: {
        relationships: [relationship.id],
        evidenceLinks: [link.id],
      },
    })
  );
  assert.deepEqual(state.agentAnalysis.relationships, []);
  assert.deepEqual(state.agentAnalysis.evidenceLinks, []);
});
