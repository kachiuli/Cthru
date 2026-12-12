import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';
import { verificationRecordApplies } from '../src/verification-record.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function record(state, overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'verification:workspace-tests',
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    command: 'npm test',
    status: 'passed',
    scope: { nodeId: 'repository' },
    summary: 'User-supplied result.',
    ...overrides,
  };
}

test('CI verification provenance must match a clean checkout while local dirty results remain importable', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-verification-provenance-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  const sourcePath = path.join(repository, 'app.js');
  await writeFile(sourcePath, 'export const value = 1;\n');
  const subfolder = path.join(repository, 'package');
  await mkdir(subfolder);
  await writeFile(path.join(subfolder, 'index.js'), 'export const nested = true;\n');
  await exec('git', ['init', '--initial-branch=main'], { cwd: repository });
  await exec('git', ['add', '.'], { cwd: repository });
  await exec(
    'git',
    ['-c', 'user.name=Cthru Test', '-c', 'user.email=cthru@example.test', 'commit', '-m', 'initial'],
    { cwd: repository }
  );
  const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: repository })).stdout.trim();

  const subfolderWorkspace = createWorkspace(path.join(temporary, 'subfolder-workspace'));
  const subfolderState = await subfolderWorkspace.scan(subfolder);
  await assert.rejects(
    subfolderWorkspace.importVerification(record(subfolderState, {
      id: 'verification:unverifiable-subfolder-commit',
      sourceUrl: 'https://ci.example.test/runs/subfolder',
      sourceCommit,
    })),
    (error) => error.code === 'SOURCE_CONTEXT_UNAVAILABLE'
  );
  assert.equal(
    (await subfolderWorkspace.importVerification(record(subfolderState, {
      id: 'verification:local-subfolder',
    }))).imported,
    true
  );

  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  await assert.rejects(
    workspace.importVerification(record(state, {
      id: 'verification:other-ci-commit',
      sourceUrl: 'https://ci.example.test/runs/other-commit',
      sourceCommit: 'a'.repeat(40),
    })),
    (error) => error.code === 'SOURCE_COMMIT_MISMATCH'
  );
  const matchingRecord = record(state, {
    id: 'verification:matching-ci-commit',
    sourceUrl: 'https://ci.example.test/runs/current-commit',
    sourceCommit,
  });
  const attached = await workspace.importVerification(matchingRecord);
  assert.equal(attached.imported, true);
  assert.equal((await workspace.importVerification(matchingRecord)).imported, false);

  await writeFile(sourcePath, 'export const value = 2;\n');
  await assert.rejects(
    workspace.importVerification(matchingRecord),
    (error) => error.code === 'SOURCE_WORKTREE_DIRTY'
  );
  state = await workspace.scan(repository);
  await assert.rejects(
    workspace.importVerification(record(state, {
      id: 'verification:clean-ci-on-dirty-snapshot',
      sourceUrl: 'https://ci.example.test/runs/clean-head',
      sourceCommit,
    })),
    (error) => error.code === 'SOURCE_WORKTREE_DIRTY'
  );

  const local = await workspace.importVerification(record(state, {
    id: 'verification:local-dirty-snapshot',
  }));
  assert.equal(local.imported, true);

  const reopened = createWorkspace(path.join(temporary, 'workspace'));
  await reopened.initialize(repository);
  assert.ok(
    reopened.state().verificationRuns.some((item) => item.id === 'verification:matching-ci-commit')
  );
});

test('verification imports persist atomically, remain immutable, and round-trip through the CLI', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-verification-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  const sourcePath = path.join(repository, 'app.js');
  await writeFile(sourcePath, 'export const value = 1;\n');
  await writeFile(path.join(repository, 'app.test.js'), 'export const tested = true;\n');
  await mkdir(path.join(repository, 'checks'));
  await writeFile(path.join(repository, 'checks', 'read.cjs'), 'module.exports = true;\n');
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const unconventional = state.snapshot.files.find((file) => file.path === 'checks/read.cjs');
  const original = record(state, {
    testCases: [{
      id: 'case:read-check',
      title: 'reads a value',
      fileId: unconventional.id,
      status: 'passed',
    }],
  });
  const imported = await workspace.importVerification(original);
  assert.equal(imported.imported, true);
  assert.notEqual(imported.stateRevision, original.stateRevision);
  assert.equal(workspace.state().verificationRuns.length, 1);
  assert.equal(workspace.state().verificationRuns[0].testCases[0].fileId, unconventional.id);
  assert.equal(Object.isFrozen(workspace.state().verificationRuns[0]), true);

  const retry = await workspace.importVerification(original);
  assert.equal(retry.imported, false);
  assert.equal(retry.stateRevision, imported.stateRevision);
  await assert.rejects(
    workspace.importVerification({ ...original, status: 'failed' }),
    (error) => error.code === 'VERIFICATION_ID_CONFLICT'
  );
  await assert.rejects(
    workspace.importVerification({ ...original, id: 'verification:stale-state' }),
    (error) => error.code === 'STATE_STALE'
  );
  assert.equal(workspace.state().verificationRuns.length, 1);

  await writeFile(sourcePath, 'export const value = 2;\n');
  const dirtyState = workspace.state();
  await assert.rejects(
    workspace.importVerification(record(dirtyState, { id: 'verification:dirty-worktree' })),
    (error) => error.code === 'WORKTREE_STALE'
  );
  assert.equal(workspace.state().verificationRuns.length, 1);

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  assert.equal(workspace.state().verificationRuns[0].id, original.id);
  state = workspace.state();
  assert.equal(workspace.listVerifications().items[0].staleSnapshot, true);

  const server = createApp(workspace);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = {
    ...process.env,
    CTHRU_PORT: String(server.address().port),
    CTHRU_WORKSPACE: workspaceBase,
  };
  const cmd = async (...args) =>
    JSON.parse((await exec(process.execPath, [cli, ...args], { cwd: repository, env })).stdout);
  const app = state.snapshot.files.find((file) => file.path === 'app.js');
  const marker = path.join(temporary, 'must-not-exist.txt');
  const cliRecord = record(state, {
    id: 'verification:cli-import',
    command: `${process.execPath} -e "require('fs').writeFileSync('${marker}', 'executed')"`,
    scope: { nodeId: app.id, fileIds: [app.id], label: 'Application file' },
    testCaseChunks: [[{
      id: 'case:cli-import', title: 'CLI imports inert evidence', fileId: app.id, status: 'passed',
    }]],
  });
  const input = path.join(temporary, 'verification.json');
  await writeFile(input, JSON.stringify(cliRecord));
  const cliImported = await cmd('verification-import', input);
  assert.equal(cliImported.imported, true);
  assert.equal(cliImported.verificationRuns, 2);
  assert.deepEqual(workspace.state().verificationRuns.at(-1).testCases.map(item => item.id), ['case:cli-import']);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  await assert.rejects(
    cmd('verifications', '--offset', '1', '--state', state.stateRevision),
    (error) => error.code === 3 && JSON.parse(error.stderr).code === 'STATE_STALE'
  );
  const listed = await cmd('verifications', '--limit', '10');
  assert.equal(listed.total, 2);
  assert.equal(listed.items[0].id, 'verification:cli-import');
  assert.equal(listed.items[0].staleSnapshot, false);
  assert.equal(listed.items[1].staleSnapshot, true);
});

test('rule-linked verification becomes stale after a rule edit and stays stale after reopening', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-verification-rule-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const value = 1;\n');
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const raw = `id: app-check
title: Check app
requirement: App follows the first requirement.
categories: [Verification]
scope: { include: [app.js] }
rationale: Keep the app verified.
`;
  state = await workspace.saveRule(raw, null, null, state.stateRevision);
  await workspace.importVerification(record(state, {
    id: 'verification:app-check-old',
    scope: { nodeId: 'repository', ruleIds: ['app-check'] },
  }));
  let run = workspace.state().verificationRuns[0];
  assert.deepEqual(run.staleRuleIds, []);
  assert.equal(run.stale, false);

  state = workspace.state();
  const changed = raw.replace('first requirement', 'changed requirement');
  await workspace.saveRule(changed, 'app-check.yaml', raw, state.stateRevision);
  run = workspace.state().verificationRuns[0];
  assert.deepEqual(run.staleRuleIds, ['app-check']);
  assert.equal(run.stale, true);

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  run = workspace.state().verificationRuns[0];
  assert.deepEqual(run.staleRuleIds, ['app-check']);
  assert.equal(run.stale, true);

  state = workspace.state();
  await workspace.importVerification(record(state, {
    id: 'verification:app-check-current',
    scope: { nodeId: 'repository', ruleIds: ['app-check'] },
  }));
  const current = workspace.state().verificationRuns.find((item) => item.id === 'verification:app-check-current');
  assert.deepEqual(current.staleRuleIds, []);
  assert.equal(current.stale, false);
});

test('a 630-file service can record its exact execution across restart without including the web client', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-node-scope-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const repository = path.join(root,'subject');
  const api = path.join(repository,'api');
  await mkdir(api,{recursive:true});
  await writeFile(path.join(repository,'client.js'),'export {};');
  for (let i = 0; i < 630; i += 30)
    await Promise.all(Array.from({length:30},(_,n) => writeFile(path.join(api, (i+n)+'.js'),'export {};')));
  const base = path.join(root,'state');
  let workspace = createWorkspace(base);
  const state = await workspace.scan(repository);
  const { selection } = await workspace.context({kind:'directory',id:'directory:api'});
  assert.equal(selection.verificationScope.memberCount,630);
  await workspace.importVerification(record(state,{scope:selection.verificationScope}));
  workspace = createWorkspace(base);
  await workspace.initialize(repository);
  const run = workspace.state({summary:true}).verificationRuns[0];
  assert.equal(run.stale,false);
  assert.equal(run.scope.memberCount,630);
  const members = workspace.state().snapshot.files.filter(file => file.path.startsWith('api/')).map(file => file.id);
  const apiMember = members.at(-1);
  const client = workspace.state().snapshot.files.find(file => file.path === 'client.js').id;
  const resolveMembership = nodeId => nodeId === run.scope.nodeId ? members : null;
  assert.equal(verificationRecordApplies(run, new Set([apiMember]), false, new Set(), resolveMembership), true);
  assert.equal(verificationRecordApplies(run, new Set([client]), false, new Set(), resolveMembership), false);
  await writeFile(path.join(api,'new.js'),'export {};');
  await workspace.refresh();
  assert.equal(workspace.state().verificationRuns[0].staleMembership,true);
});

test('browser summaries bound verification freshness work without losing history totals or detail pages', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-verification-summary-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const value = 1;\n');
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  const initial = await workspace.scan(repository);
  const state = await workspace.saveRule('id: archived-run\ntitle: Check history\nrequirement: Run app tests\ncategories: [Verification]\ninclude: [app.js]\nrationale: Record outcomes',
    null,null,initial.stateRevision);
  const runs = Array.from({ length: 45 }, (_, index) => ({
    schemaVersion: 1,
    id: `verification:history-${index}`,
    repositoryId: state.repositoryId,
    snapshotRevision: [24, 40].includes(index) ? 'snapshot:older' : state.snapshot.revision,
    command: `node check-${index}.mjs`,
    status: 'passed',
    scope: { kind: 'repository', fileIds: [], ruleIds: [], nodeId: 'repository' },
    counts: { total: index + 1, passed: index + 1, failed: 0, skipped: 0, todo: 0 },
    testCases: [],
    importedAt: '2026-12-11T20:00:00.000Z',
    importedStateRevision: state.stateRevision,
  }));
  runs[2].scope.ruleIds = ['archived-run'];
  const analysisPath = path.join(state.workspace, 'analysis.json');
  const saved = JSON.parse(await readFile(analysisPath, 'utf8'));
  saved.verificationRuns = runs;
  await writeFile(analysisPath, JSON.stringify(saved));

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  assert.equal(workspace.state().verificationRuns.length, 45);

  const summary = workspace.state({ summary: true });
  assert.equal(summary.latestRuleRuns['archived-run'].id, runs[2].id);
  assert.deepEqual(summary.verificationRuns.map((run) => run.id),
    runs.slice(-20).map((run) => run.id));
  assert.equal(Object.isFrozen(summary.verificationRuns[0]), true);
  assert.equal(Object.isFrozen(summary.verificationRuns[0].staleRuleIds), true);
  assert.equal(summary.verificationRuns.find((run) => run.id === 'verification:history-40').stale, true);
  assert.deepEqual(summary.verificationHistory, {
    total: 45, returned: 20, nextOffset: 20, hasMore: true, limit: 20,
  });

  const page = workspace.listVerifications({ offset: 20, limit: 10 });
  assert.deepEqual(page.items.map((run) => run.id),
    runs.slice(15, 25).reverse().map((run) => run.id));
  assert.equal(page.items[0].stale, true);
  assert.equal(page.items[0].counts.total, 25);
  assert.deepEqual({ total: page.total, returned: page.returned, nextOffset: page.nextOffset, hasMore: page.hasMore }, {
    total: 45, returned: 10, nextOffset: 30, hasMore: true,
  });
  const oldest = workspace.listVerifications({ offset: 40, limit: 10 });
  assert.equal(oldest.returned, 5);
  assert.equal(oldest.nextOffset, null);
  assert.equal(oldest.hasMore, false);

  const server = createApp(workspace);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/browser-state`);
  assert.equal(response.status, 200);
  const browser = await response.json();
  assert.deepEqual(browser.verificationRuns.map((run) => run.id),
    runs.slice(-20).map((run) => run.id));
  assert.deepEqual(browser.verificationHistory, summary.verificationHistory);
});
