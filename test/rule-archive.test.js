import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  previewRuleArchive,
  projectRuleArchivePatch,
  validateRuleArchiveRequest,
} from '../src/server/rule-archive.js';
import { createApp } from '../src/server/http.js';
import { createWorkspace, checkoutDirectory } from '../src/server/workspace.js';
import { temporaryDirectory } from '../scripts/temporary-subject.mjs';

const raw = 'id: keep-receipts\ntitle: Keep receipts direct\n';
const entry = {
  name: 'keep-receipts.yaml',
  raw,
  diskRaw: raw,
  source: 'workspace',
  rule: { id: 'keep-receipts', title: 'Keep receipts direct' },
  evaluation: {
    included: ['file:checkout', 'file:receipt'],
    excluded: ['file:test'],
    findings: [{ id: 'finding:one' }],
  },
};
const state = {
  stateRevision: 'state:one',
  agentAnalysis: { assessments: [{ ruleId: 'keep-receipts' }] },
  verificationRuns: [{ scope: { ruleIds: ['keep-receipts'] } }],
  ruleRelationships: {
    overlaps: [{ ruleIds: ['keep-receipts', 'another'] }],
    conflicts: [],
    potentialConflicts: [{ ruleIds: ['keep-receipts', 'third'] }],
  },
};

test('rule retirement previews scope, evidence, links, and a guarded archive token', () => {
  const preview = previewRuleArchive(entry, state);
  assert.deepEqual(preview.impact, {
    governedFiles: 2,
    excludedFiles: 1,
    findings: 1,
    assessments: 1,
    verificationRuns: 1,
    overlaps: 1,
    conflicts: 1,
  });
  assert.equal(preview.action, 'archive-workspace-rule');
  assert.match(preview.fileFingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(validateRuleArchiveRequest(entry, preview, 'state:one'), {
    ruleId: 'keep-receipts',
    name: 'keep-receipts.yaml',
    fileFingerprint: preview.fileFingerprint,
  });
  assert.throws(() => validateRuleArchiveRequest(entry,
    { ...preview, stateRevision: 'state:old' }, 'state:one'), /state changed/i);
  assert.throws(() => validateRuleArchiveRequest({ ...entry, raw: raw + '# changed\n', diskRaw: raw + '# changed\n' },
    preview, 'state:one'), /file changed/i);
});

test('repository-owned rule retirement is a reviewable patch', () => {
  const project = { ...entry, source: 'project', projectPath: '.poteto/rules/keep-receipts.yaml' };
  const preview = previewRuleArchive(project, state);
  assert.equal(preview.action, 'prepare-project-patch');
  assert.throws(() => validateRuleArchiveRequest(project, preview, 'state:one'), /project patch/i);
  const patch = projectRuleArchivePatch(project);
  assert.match(patch, /^--- a\/\.poteto\/rules\/keep-receipts\.yaml/m);
  assert.match(patch, /^\+\+\+ \/dev\/null/m);
  assert.match(patch, /^-id: keep-receipts/m);
});

test('project retirement downloads a freshly validated patch instead of the cached preview', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-project-rule-retire-');
  const repository = path.join(temporary, 'subject');
  const storage = path.join(temporary, 'workspace');
  const ruleDirectory = path.join(repository, '.poteto', 'rules');
  await mkdir(ruleDirectory, { recursive: true });
  await writeFile(path.join(repository, 'app.js'), 'export const app = true;\n');
  await writeFile(path.join(repository, '.poteto', 'project.yaml'), `schemaVersion: 1
projectId: archive-fixture
agents: [codex]
ci: advisory
`);
  const projectRule = `id: keep-app
title: Keep app
requirement: Keep the application visible.
categories: [Codebase]
scope:
  include: [app.js]
rationale: The entry point is important.
`;
  const rulePath = path.join(ruleDirectory, 'keep-app.yaml');
  await writeFile(rulePath, projectRule);
  const workspace = createWorkspace(storage);
  const state = await workspace.scan(repository);
  const server = createApp(workspace);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = async (endpoint, value) => {
    const response = await fetch(url + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    });
    return { response, value: await response.json() };
  };
  const guard = {
    root: state.snapshot.root, revision: state.snapshot.revision,
    inventoryRevision: state.snapshot.inventoryRevision, stateRevision: state.stateRevision,
  };
  const previewResponse = await post('/api/rule-archive-preview', { ...guard, ruleId: 'keep-app' });
  assert.equal(previewResponse.response.status, 200);
  assert.equal(previewResponse.value.source, 'project');
  assert.equal(previewResponse.value.patch, undefined);
  const prepared = await post('/api/rule-archive', {
    ...guard, ruleId: 'keep-app', action: 'prepare-project-patch',
    fileFingerprint: previewResponse.value.fileFingerprint,
  });
  assert.equal(prepared.response.status, 200, prepared.value.error);
  assert.match(prepared.value.patch, /^--- a\/\.poteto\/rules\/keep-app\.yaml/m);
  assert.equal(await readFile(rulePath, 'utf8'), projectRule);

  await writeFile(rulePath, projectRule + '# changed after preview\n');
  const stale = await post('/api/rule-archive', {
    ...guard, ruleId: 'keep-app', action: 'prepare-project-patch',
    fileFingerprint: previewResponse.value.fileFingerprint,
  });
  assert.notEqual(stale.response.status, 200);
  assert.equal(stale.value.patch, undefined);
  assert.match(stale.value.error, /changed|reload|state|snapshot/i);
  assert.match(await readFile(rulePath, 'utf8'), /changed after preview/);
});

test('workspace archive moves only the rule file and survives reopening', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-rule-archive-');
  const repository = path.join(temporary, 'subject');
  const storage = path.join(temporary, 'workspace');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const app = true;\n');
  let workspace = createWorkspace(storage);
  let state = await workspace.scan(repository);
  const saved = await workspace.saveRule(`id: keep-app
title: Keep app
requirement: Keep the application visible.
categories: [Codebase]
scope:
  include: [app.js]
rationale: The entry point is important.
`, null, null, state.stateRevision);
  const preview = workspace.previewRuleArchive('keep-app');
  assert.equal(preview.impact.governedFiles, 1);
  state = await workspace.archiveRule(preview);
  assert.equal(state.rules.some(item => item.rule.id === 'keep-app'), false);
  const folder = checkoutDirectory(repository, storage);
  assert.deepEqual(await readdir(path.join(folder, 'rules')), []);
  const archived = await readdir(path.join(folder, 'archived-rules'));
  assert.equal(archived.length, 1);
  assert.match(await readFile(path.join(folder, 'archived-rules', archived[0]), 'utf8'), /id: keep-app/);

  workspace = createWorkspace(storage);
  const reopened = await workspace.scan(repository);
  assert.equal(reopened.rules.some(item => item.rule.id === 'keep-app'), false);
  assert.equal((await readdir(path.join(folder, 'archived-rules'))).length, 1);
});

test('workspace archive rejects a changed file and preserves the changed rule', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-rule-archive-race-');
  const repository = path.join(temporary, 'subject');
  const storage = path.join(temporary, 'workspace');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const app = true;\n');
  const workspace = createWorkspace(storage);
  let state = await workspace.scan(repository);
  const rule = `id: keep-app
title: Keep app
requirement: Keep the application visible.
categories: [Codebase]
scope:
  include: [app.js]
rationale: The entry point is important.
`;
  state = await workspace.saveRule(rule, null, null, state.stateRevision);
  const preview = workspace.previewRuleArchive('keep-app');
  const filename = path.join(checkoutDirectory(repository, storage), 'rules', 'keep-app.yaml');
  await writeFile(filename, rule + '# external edit\n');
  await assert.rejects(workspace.archiveRule(preview), /changed|Reload analysis/i);
  assert.match(await readFile(filename, 'utf8'), /external edit/);
  assert.equal(workspace.state().rules.some(item => item.rule.id === 'keep-app'), true);
});

test('workspace archive detects a race after the guarded move and restores the file', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-rule-archive-hook-');
  const repository = path.join(temporary, 'subject');
  const storage = path.join(temporary, 'workspace');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const app = true;\n');
  const workspace = createWorkspace(storage, {
    afterRuleWrite: async ({ archivedFilename }) => {
      if (archivedFilename) await writeFile(archivedFilename, 'externally changed\n');
    },
  });
  let state = await workspace.scan(repository);
  const rule = `id: keep-app
title: Keep app
requirement: Keep the application visible.
categories: [Codebase]
scope:
  include: [app.js]
rationale: The entry point is important.
`;
  state = await workspace.saveRule(rule, null, null, state.stateRevision);
  const preview = workspace.previewRuleArchive('keep-app');
  await assert.rejects(workspace.archiveRule(preview), /changed while it was being archived/);
  const filename = path.join(checkoutDirectory(repository, storage), 'rules', 'keep-app.yaml');
  assert.equal(await readFile(filename, 'utf8'), 'externally changed\n');
  assert.equal(workspace.state().rules.some(item => item.rule.id === 'keep-app'), true);
});
