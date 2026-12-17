import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/server/http.js';
import { checkoutDirectory, createWorkspace } from '../src/server/workspace.js';
import { authorityPassageFingerprint } from '../src/server/poteto-project.js';
import { temporaryDirectory, temporarySubject } from '../scripts/temporary-subject.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

test('explicit repair archives a missing structural snapshot and keeps interpretations stale', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-workspace-repair-');
  const repository = path.join(temporary, 'subject');
  const storage = path.join(temporary, 'workspace');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export function app() { return 1; }\n');
  let workspace = createWorkspace(storage);
  let state = await workspace.scan(repository);
  const file = state.snapshot.files.find(candidate => candidate.path === 'app.js');
  state = await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    roles: [{
      nodeId: file.id,
      title: 'Application',
      responsibility: 'Returns the fixture value.',
      basis: 'inferred',
      evidence: [{ fileId: file.id, startLine: 1, endLine: 1 }],
    }],
  });
  const folder = checkoutDirectory(repository, storage);
  const { files, edges, components, packages, ...metadata } = state.snapshot;
  await writeFile(path.join(folder, 'analysis.json'), JSON.stringify({
    ...state,
    version: 3,
    snapshot: metadata,
    snapshotFile: `snapshot-${'0'.repeat(64)}.json`,
  }));
  workspace = createWorkspace(storage);
  await assert.rejects(workspace.scan(repository), {
    code: 'ANALYSIS_SNAPSHOT_MISSING', message: /missing.*cthru repair <repository-path>/i,
  });
  const repaired = await workspace.repair(repository);
  assert.equal(repaired.agentAnalysis.roles.length, 1);
  assert.equal(repaired.agentAnalysis.roles[0].stale, true);
  assert.match(repaired.agentAnalysis.roles[0].staleReasons.join(' '), /repaired/i);
  assert.ok(repaired.validationErrors.some(error => error.code === 'ANALYSIS_REPAIRED'));
  assert.ok((await readdir(folder)).some(name => name.startsWith('analysis-before-repair-')));
});

test('a content-identical rescan invalidates Git-dependent design context', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-design-git-refresh-');
  const repository = path.join(temporary, 'subject');
  await mkdir(path.join(repository, '.git'), { recursive: true });
  await writeFile(path.join(repository, '.git', 'config'), '[remote "origin"]\nurl = https://github.com/example/first.git\n');
  await writeFile(path.join(repository, 'app.js'), 'export const app = true;\n');
  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  const server = createApp(workspace);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = await listen(server);
  const firstRequest = guarded(state, {
    repositoryId: state.repositoryId,
    inventoryRevision: state.snapshot.inventoryRevision,
    stateRevision: state.stateRevision,
    scannedAt: state.snapshot.scannedAt,
    statements: true,
  });
  const first = await post(baseUrl, '/api/design-catalog', firstRequest);
  assert.equal(first.value.repository.remote, 'github.com/example/first');
  await writeFile(path.join(repository, '.git', 'config'), '[remote "origin"]\nurl = https://github.com/example/second.git\n');
  state = (await post(baseUrl, '/api/refresh', guarded(state))).value;
  const reloaded = await post(baseUrl, '/api/updates', {
    repositoryId: firstRequest.repositoryId ?? first.value.repository.id,
    revision: firstRequest.revision,
    inventoryRevision: firstRequest.inventoryRevision,
    scannedAt: firstRequest.scannedAt,
    browser: true,
  });
  assert.ok(reloaded.value.snapshot, 'a rescan returns the compact snapshot even when source hashes are unchanged');
  const stale = await post(baseUrl, '/api/design-catalog', { ...firstRequest, checkOnly: true });
  assert.equal(stale.value.code, 'SCAN_STALE');
  const second = await post(baseUrl, '/api/design-catalog', guarded(state, {
    inventoryRevision: state.snapshot.inventoryRevision,
    stateRevision: state.stateRevision,
    scannedAt: state.snapshot.scannedAt,
    statements: true,
  }));
  assert.equal(second.value.repository.remote, 'github.com/example/second');
});

test('local rule authority tracks the cited passage across save, refresh and reopen', async t => {
  const dir = await temporaryDirectory(t, 'cthru-workspace-authority-');
  const repo = path.join(dir, 'subject'), store = path.join(dir, 'workspace');
  await mkdir(path.join(repo, '.poteto'), { recursive: true });
  await writeFile(path.join(repo, '.poteto/project.yaml'), 'schemaVersion: 1\nprojectId: checkout\nauthority: [README.md]\n');
  const guidance = 'Checkout keeps receipts direct.\nOther guidance.\n';
  await writeFile(path.join(repo, 'README.md'), guidance);
  const workspace = createWorkspace(store);
  await workspace.initialize(repo);
  const rule = boundaryRule + `authority:\n  - path: README.md\n    startLine: 1\n    endLine: 1\n    fingerprint: ${authorityPassageFingerprint(guidance, 1)}\n`;
  const saved = await workspace.saveRule(rule, null, null, workspace.state().stateRevision);
  assert.equal(saved.rules[0].authorityReview[0].status, 'current');
  const fingerprint = saved.verificationRuleFingerprints['server-boundary'];
  await writeFile(path.join(repo, 'README.md'), guidance + 'More unrelated guidance.\n');
  assert.equal((await workspace.refresh()).verificationRuleFingerprints['server-boundary'], fingerprint);
  await writeFile(path.join(repo, 'README.md'), 'Changed receipt policy.\n');
  const changed = await workspace.refresh();
  assert.equal(changed.rules[0].authorityReview[0].status, 'changed');
  assert.notEqual(changed.verificationRuleFingerprints['server-boundary'], fingerprint);
  const reopened = createWorkspace(store);
  await reopened.initialize(repo);
  assert.equal(reopened.state().rules[0].authorityReview[0].status, 'changed');
});

test('scan settings retain inventory, distinguish parse limits, and survive refresh and reopen', async t => {
  const dir = await temporaryDirectory(t, 'cthru-scan-settings-');
  const repo = path.join(dir, 'subject');
  await mkdir(repo);
  await writeFile(path.join(repo, 'entry.ts'), 'export const id = 1;');
  await writeFile(path.join(repo, 'large.ts'), '// ' + 'a'.repeat(1048576));
  await writeFile(path.join(repo, 'test.js'), 'export const candidate = true;');
  await writeFile(path.join(repo, 'README.md'), 'Current guidance');
  const store = path.join(dir, 'analysis');
  const workspace = createWorkspace(store);
  const first = await workspace.scan(repo, { budgetMiB: 1, scope: ['*.ts'] });
  const coverage = first.snapshot.coverage;
  assert.deepEqual([coverage.inventoriedFiles, coverage.parsedFiles, coverage.excludedFiles,
    coverage.unsupportedFiles, coverage.skippedByLimit, coverage.skippedByError], [4, 1, 1, 1, 1, 0]);
  const second = await workspace.scan(repo, { budgetMiB: 2 });
  assert.equal(second.snapshot.coverage.parsedFiles, 2);
  assert.notEqual(second.snapshot.revision, first.snapshot.revision);
  const warm = await workspace.scan(repo);
  assert.equal(warm.snapshot.coverage.reusedParsedFiles, warm.snapshot.coverage.parsedFiles);
  assert.deepEqual((await workspace.refresh()).snapshot.scanSettings, { budgetMiB: 2, maxFiles: 10_000, scope: ['*.ts'] });
  const reopened = createWorkspace(store);
  await reopened.initialize(repo);
  assert.equal(reopened.state().snapshot.revision, second.snapshot.revision);
});

test('preview reports both limits, preserves the selected scope and estimates omitted inventory without rescanning', async t => {
  const dir = await temporaryDirectory(t,'cthru-preview-inventory-');
  const repo = path.join(dir,'subject');
  await mkdir(repo);
  for (const file of ['entry.ts','other.js','text.txt','another.txt']) await writeFile(path.join(repo,file),'');
  const workspace = createWorkspace(path.join(dir,'analysis'));
  const limited = await workspace.scan(repo,{budgetMiB:96,maxFiles:3,scope:['*.ts']});
  const server = createApp(workspace);
  const url = await listen(server);
  t.after(() => close(server));
  const preview = maxFiles => post(url,'/api/scan-preview',guarded(limited,{scanSettings:{maxFiles}}));
  for (const [cap,retained,omitted] of [[2,2,2],[12000,4,0]]) {
    const {response,value} = await preview(cap);
    assert.equal(response.status,200);
    assert.deepEqual([value.maxFiles,value.budgetMiB,value.inventoryCandidates,value.inventoriedFiles,
      value.omittedByInventoryLimit,value.inventoryTruncated],[cap,96,4,retained,omitted,omitted>0]);
    assert.deepEqual(value.patterns,[{pattern:'*.ts',count:1}]);
  }
  for (const invalid of [null,0,-1,3.5,'12000',100001]) {
    const {response,value} = await preview(invalid);
    assert.equal(response.ok,false);
    assert.match(value.error,/inventory limit/i);
  }
  assert.equal(workspace.state().snapshot.coverage.omittedByInventoryLimit,1);
});

test('a local file limit survives refresh and restart until the project scan settings change', async t => {
  const {root, repository} = await temporarySubject(t, 'cthru-project-scan-');
  const store = path.join(root, 'analysis');
  const profile = path.join(repository, '.poteto', 'project.yaml');
  await mkdir(path.dirname(profile));
  const setLimit = limit => writeFile(profile,
    `schemaVersion: 1\nprojectId: team\nscan: {budgetMiB: 96, maxFiles: ${limit}}\n`);
  await setLimit(12000);
  const workspace = createWorkspace(store);
  await workspace.scan(repository, {maxFiles: 16000});
  const refreshed = (await workspace.refresh()).snapshot;
  assert.deepEqual(refreshed.scanSettings, {budgetMiB:96, maxFiles:16000, scope:['**']});
  assert.deepEqual(refreshed.scanSettingsSource, {budgetMiB:'project', maxFiles:'workspace', scope:'default'});
  const reopened = createWorkspace(store);
  await reopened.initialize(repository);
  assert.equal(reopened.state().snapshot.scanSettings.maxFiles, 16000);
  await setLimit(14000);
  assert.equal((await reopened.refresh()).snapshot.scanSettings.maxFiles, 14000);
});

test('an invalid Poteto profile retains the last map and reviewed scan settings', async t => {
  const { root: temporary, repository } = await temporarySubject(t, 'cthru-invalid-profile-');
  await mkdir(path.join(repository, '.poteto'), { recursive: true });
  await mkdir(path.join(repository, 'apps'));
  await mkdir(path.join(repository, 'lib'));
  await writeFile(path.join(repository, 'apps', 'app.ts'), 'export const app = true;\n');
  await writeFile(path.join(repository, 'lib', 'hidden.ts'), 'export const hidden = true;\n');
  const profile = path.join(repository, '.poteto', 'project.yaml');
  await writeFile(profile, 'schemaVersion: 1\nprojectId: retained-scope\nscan:\n  budgetMiB: 96\n  scope: [apps/**]\n');
  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  const first = await workspace.scan(repository);
  assert.deepEqual(first.snapshot.scanSettings, { budgetMiB: 96, maxFiles: 10_000, scope: ['apps/**'] });
  assert.deepEqual([first.snapshot.coverage.parsedFiles, first.snapshot.coverage.excludedFiles], [1, 1]);

  await writeFile(profile, 'schemaVersion: [\n');
  await writeFile(path.join(repository, 'apps', 'added.ts'), 'export const newFile = true;\n');
  await assert.rejects(workspace.scan(repository, { scope: ['**'] }), { code: 'POTETO_PROFILE_INVALID' });
  const retained = await workspace.refresh();
  assert.ok(retained.ruleErrors.some(message => message.includes('last valid map')));
  assert.equal(retained.snapshot.revision, first.snapshot.revision);
  assert.deepEqual(retained.snapshot.scanSettings, { budgetMiB: 96, maxFiles: 10_000, scope: ['apps/**'] });
  assert.deepEqual([retained.snapshot.coverage.parsedFiles, retained.snapshot.coverage.excludedFiles], [1, 1]);

  await writeFile(profile, 'schemaVersion: 1\nprojectId: retained-scope\nscan:\n  scope: [lib/**]\n');
  const repaired = await workspace.refresh();
  assert.equal(repaired.potetoProject.errors.length, 0);
  assert.deepEqual(repaired.snapshot.scanSettings.scope, ['lib/**']);
  assert.equal(repaired.snapshot.coverage.excludedFiles, 2);

  await rm(profile);
  const removed = await workspace.refresh();
  assert.equal(removed.potetoProject.present, false);
  assert.equal(removed.potetoProject.profile, null);
  assert.equal(removed.ruleErrors.length, 0);
});

test('a damaged recent-checkout pointer cannot block an explicit open or the server lock', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-last-pointer-');
  const repository = path.join(temporary, 'subject');
  const storage = path.join(temporary, 'workspace');
  await mkdir(repository);
  await mkdir(storage);
  await writeFile(path.join(repository, 'app.js'), 'export const ready = true;\n');
  await writeFile(path.join(storage, 'last.json'), '{broken');
  const workspace = createWorkspace(storage);
  const release = await workspace.acquireServerLock();
  await release();
  await assert.rejects(workspace.initialize(), { code: 'RECENT_PROJECT_INVALID' });
  assert.equal(await readFile(path.join(storage, 'last.json'), 'utf8'), '{broken');
  await workspace.initialize(repository);
  assert.equal(workspace.state().snapshot.root, await realpath(repository));
  assert.equal(await readFile(path.join(storage, 'last.json'), 'utf8'), JSON.stringify({ root: workspace.state().snapshot.root }));

  await writeFile(path.join(storage, 'last.json'), '{}');
  const invalidShape = createWorkspace(storage);
  await assert.rejects(invalidShape.initialize(), { code: 'RECENT_PROJECT_INVALID' });
  assert.equal(await readFile(path.join(storage, 'last.json'), 'utf8'), '{}');
  await invalidShape.initialize(repository);
  assert.equal(invalidShape.state().snapshot.root, await realpath(repository));
});

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function requestJson(baseUrl, pathname, options = {}) {
  const response = await fetch(baseUrl + pathname, options);
  const value = await response.json();
  return { response, value };
}

function post(baseUrl, pathname, value) {
  return requestJson(baseUrl, pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
}

function guarded(state, fields = {}) {
  return { root: state.snapshot.root, revision: state.snapshot.revision, ...fields };
}

test('read-only POST requests remain usable while a refresh is pending', async t => {
  let startRefresh;
  let finishRefresh;
  const refreshStarted = new Promise(resolve => { startRefresh = resolve; });
  const refreshHeld = new Promise(resolve => { finishRefresh = resolve; });
  const workspace = {
    workspaceBase: 'temporary',
    guard() {},
    async refresh() { startRefresh(); await refreshHeld; return { refreshed: true }; },
    query() { return { queried: true }; },
    listVerifications(request) {
      return {
        repositoryId: 'repository:subject', snapshotRevision: 'revision', stateRevision: 'state:1',
        offset: request.offset, limit: request.limit, total: 41, returned: 20,
        nextOffset: 40, hasMore: true, items: [{ id: 'verification:page' }],
      };
    },
  };
  const server = createApp(workspace);
  t.after(async () => { finishRefresh(); if (server.listening) await close(server); });
  const baseUrl = await listen(server);
  const refresh = post(baseUrl, '/api/refresh', { root: 'subject', revision: 'revision' });
  await refreshStarted;
  const query = post(baseUrl, '/api/query', {
    root: 'subject', revision: 'revision', stateRevision: 'state:1', collection: 'nodes',
  });
  const verifications = post(baseUrl, '/api/verifications', {
    root: 'subject', revision: 'revision', stateRevision: 'state:1', offset: 20, limit: 20,
  });
  const result = await Promise.race([
    Promise.all([query, verifications]),
    new Promise(resolve => setTimeout(() => resolve(null), 200)),
  ]);
  assert.equal(result?.[0].response.status, 200);
  assert.equal(result?.[0].value.queried, true);
  assert.equal(result?.[1].response.status, 200);
  assert.equal(result?.[1].value.nextOffset, 40);
  assert.deepEqual(result?.[1].value.items.map(item => item.id), ['verification:page']);
  const unpinned = post(baseUrl, '/api/query', {
    root: 'subject', revision: 'revision', collection: 'nodes',
  });
  const blocked = await Promise.race([
    unpinned,
    new Promise(resolve => setTimeout(() => resolve(null), 30)),
  ]);
  assert.equal(blocked, null);
  finishRefresh();
  assert.equal((await refresh).response.status, 200);
  assert.equal((await unpinned).response.status, 200);
});

test('a live source read is rejected when the active checkout changes before it returns', async t => {
  let releaseSource;
  let sourceStarted;
  const started = new Promise(resolve => { sourceStarted = resolve; });
  const held = new Promise(resolve => { releaseSource = resolve; });
  let active = { root: 'old-root', revision: 'old-revision' };
  const workspace = {
    workspaceBase: 'temporary',
    guard(request) {
      if (request.root !== active.root || request.revision !== active.revision)
        throw Object.assign(new Error('The active snapshot changed.'), {
          code: 'SNAPSHOT_STALE', status: 409,
        });
    },
    async source() {
      sourceStarted();
      await held;
      return { text: 'old source' };
    },
    async refresh() {
      active = { root: 'new-root', revision: 'new-revision' };
      return { refreshed: true };
    },
  };
  const server = createApp(workspace);
  t.after(async () => { releaseSource(); if (server.listening) await close(server); });
  const baseUrl = await listen(server);
  const source = post(baseUrl, '/api/source', {
    root: 'old-root', revision: 'old-revision', fileId: 'file:old',
  });
  await started;
  assert.equal((await post(baseUrl, '/api/refresh', {
    root: 'old-root', revision: 'old-revision',
  })).response.status, 200);
  releaseSource();
  const result = await source;
  assert.equal(result.response.status, 409);
  assert.equal(result.value.code, 'SNAPSHOT_STALE');
});

test('opening a design validates its checkout before replacing the active workspace', async t => {
  const temporary = await temporaryDirectory(t, 'cthru-atomic-design-open-');
  const original = path.join(temporary, 'original');
  await mkdir(original);
  await writeFile(path.join(original, 'app.js'), 'export const original = true;\n');
  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  const state = await workspace.scan(original);
  const server = createApp(workspace);
  t.after(async () => { if (server.listening) await close(server); });
  const baseUrl = await listen(server);
  const checkout = path.join(projectRoot, 'examples', 'checkout', 'subject');
  const design = JSON.parse(await readFile(path.join(projectRoot, 'examples', 'checkout', 'unfinished.cthru.json'), 'utf8'));

  const malformed = await post(baseUrl, '/api/open', { path: checkout, design: {} });
  assert.equal(malformed.response.status, 400);
  assert.equal(workspace.state().snapshot.root, state.snapshot.root);

  const unconfirmed = await post(baseUrl, '/api/open', { path: checkout, design });
  assert.equal(unconfirmed.response.status, 409);
  assert.equal(unconfirmed.value.code, 'DESIGN_REPOSITORY_CONFIRMATION_REQUIRED');
  assert.equal(workspace.state().snapshot.root, state.snapshot.root);
  await assert.rejects(readFile(path.join(checkoutDirectory(checkout, path.join(temporary, 'workspace')), 'analysis.json')), {
    code: 'ENOENT',
  });

  const confirmed = await post(baseUrl, '/api/open', { path: checkout, design, confirmRepository: true });
  assert.equal(confirmed.response.status, 200);
  assert.equal(confirmed.value.snapshot.root, await realpath(checkout));
});

const boundaryRule = `id: server-boundary
title: Server boundary
requirement: Server code must not import analysis implementation files.
categories:
  - Codebase
  - Static analysis
scope:
  include:
    - src/server/**
  exclude: []
rationale: Keep request handling separate from repository analysis.
check:
  kind: forbid-import
  targets:
    - src/analysis/**
`;

test('workspace HTTP workflow persists safe rule and refresh updates', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-workspace-test-');
  assert.ok(path.basename(temporaryRoot).startsWith('cthru-workspace-test-'));

  const repository = path.join(temporaryRoot, 'subject');
  const storage = path.join(temporaryRoot, 'workspace');
  const serverFile = path.join(repository, 'src', 'server', 'app.js');
  const analysisFile = path.join(repository, 'src', 'analysis', 'scanner.js');
  await mkdir(path.dirname(serverFile), { recursive: true });
  await mkdir(path.dirname(analysisFile), { recursive: true });
  await writeFile(path.join(repository, 'package.json'), JSON.stringify({ name: 'workspace-fixture', type: 'module' }));
  await writeFile(analysisFile, 'export function inspect(path) { return { path }; }\n');
  await writeFile(serverFile, 'import { inspect } from "../analysis/scanner.js";\nexport function open(path) { return inspect(path); }\n');

  const workspace = createWorkspace(storage);
  const server = createApp(workspace);
  t.after(async () => {
    if (server.listening) await close(server);
  });
  const baseUrl = await listen(server);

  const openedResponse = await post(baseUrl, '/api/open', { path: repository });
  assert.equal(openedResponse.response.status, 200);
  let state = openedResponse.value;
  assert.equal(state.snapshot.name, 'workspace-fixture');
  assert.equal(state.snapshot.files.length, 3);
  const serverRecord = state.snapshot.files.find((file) => file.path === 'src/server/app.js');
  const analysisRecord = state.snapshot.files.find((file) => file.path === 'src/analysis/scanner.js');
  assert.ok(serverRecord);
  assert.ok(analysisRecord);
  const recheck = guarded(state, {
    checkOnly: true, inventoryRevision: state.snapshot.inventoryRevision, stateRevision: state.stateRevision,
  });
  assert.deepEqual((await post(baseUrl, '/api/design-catalog', recheck)).value, { unchanged: true });
  assert.match((await post(baseUrl, '/api/design-catalog', guarded(state, { checkOnly: true }))).value.error,
    /requires inventory and workspace revisions/);
  const staleInventory = await post(baseUrl, '/api/design-catalog', { ...recheck, inventoryRevision: 'old' });
  assert.equal(staleInventory.value.code, 'INVENTORY_STALE');
  assert.ok(serverRecord.symbols.some((symbol) => symbol.name === 'open'));
  assert.ok(state.snapshot.edges.some((edge) => (
    edge.sourceId === serverRecord.id
    && edge.targetId === analysisRecord.id
    && edge.kind === 'import'
    && edge.resolution === 'internal'
    && edge.typeOnly === false
  )));

  const source = await post(baseUrl, '/api/source', guarded(state, { fileId: serverRecord.id, startLine: 1, endLine: 2 }));
  assert.equal(source.response.status, 200);
  assert.match(source.value.text, /import \{ inspect \}/);

  const example = await requestJson(baseUrl, '/api/example');
  assert.equal(example.response.status, 200);
  assert.match(example.value.raw, /id: inspect-import-boundary/);

  const preview = await post(baseUrl, '/api/preview', guarded(state, { raw: boundaryRule, name: null }));
  assert.equal(preview.response.status, 200);
  assert.equal(preview.value.status, 'violation-found');
  assert.deepEqual(preview.value.included, [serverRecord.id]);
  assert.equal(preview.value.findings[0].targetFileId, analysisRecord.id);

  const saved = await post(baseUrl, '/api/rules', guarded(state, {
    raw: boundaryRule,
    name: null,
    previousRaw: null,
  }));
  assert.equal(saved.response.status, 200);
  assert.equal((await post(baseUrl, '/api/design-catalog', recheck)).value.code, 'STATE_STALE');
  state = saved.value;
  assert.equal(state.rules.length, 1);
  assert.equal(state.rules[0].evaluation.status, 'violation-found');
  assert.deepEqual(state.rules[0].evaluation.added, []);
  assert.equal(state.rules[0].evaluation.comparedWithSaved, false);
  const unchanged = await post(baseUrl, '/api/preview', guarded(state, { raw: boundaryRule, name: 'server-boundary.yaml' }));
  assert.equal(unchanged.value.comparedWithSaved, true);
  assert.deepEqual(unchanged.value.added, []);
  assert.deepEqual(unchanged.value.removed, []);
  const ruleFile = path.join(state.workspace, 'rules', 'server-boundary.yaml');
  assert.equal(await readFile(ruleFile, 'utf8'), boundaryRule);

  const revisedRule = boundaryRule.replace('src/server/**', 'src/analysis/**');
  await writeFile(ruleFile, revisedRule);
  const refreshedRule = await post(baseUrl, '/api/refresh', guarded(state));
  assert.equal(refreshedRule.response.status, 200);
  state = refreshedRule.value;
  assert.equal(state.rules[0].raw, revisedRule);
  assert.deepEqual(state.rules[0].evaluation.included, [analysisRecord.id]);
  assert.deepEqual(state.rules[0].evaluation.added, []);
  assert.equal(state.rules[0].evaluation.status, 'no-violation-found');

  const rejectedOverwrite = await post(baseUrl, '/api/rules', guarded(state, {
    raw: boundaryRule,
    name: 'server-boundary.yaml',
    previousRaw: boundaryRule,
  }));
  assert.equal(rejectedOverwrite.response.status, 400);
  assert.match(rejectedOverwrite.value.error, /changed on disk/);
  assert.equal(await readFile(ruleFile, 'utf8'), revisedRule);

  const oldRevision = state.snapshot.revision;
  await writeFile(analysisFile, 'export function inspect(path) { return { path, refreshed: true }; }\n');
  const staleRead = await post(baseUrl, '/api/source', guarded(state, { fileId: analysisRecord.id }));
  assert.equal(staleRead.response.status, 400);
  assert.match(staleRead.value.error, /changed and must be refreshed/);

  const refreshedSource = await post(baseUrl, '/api/refresh', guarded(state));
  assert.equal(refreshedSource.response.status, 200);
  state = refreshedSource.value;
  assert.notEqual(state.snapshot.revision, oldRevision);
  const staleRequest = await post(baseUrl, '/api/preview', {
    root: state.snapshot.root,
    revision: oldRevision,
    raw: revisedRule,
    name: 'server-boundary.yaml',
  });
  assert.equal(staleRequest.response.status, 409);
  assert.equal(staleRequest.value.code, 'SNAPSHOT_STALE');
  assert.match(staleRequest.value.error, /active snapshot changed/);

  await close(server);
  const reopened = createWorkspace(storage);
  await reopened.initialize(repository);
  assert.equal(reopened.state().rules[0].raw, revisedRule);
  assert.deepEqual(reopened.state().rules[0].evaluation.added, []);
  assert.equal(reopened.state().snapshot.revision, state.snapshot.revision);
});

test('invalid external rule edits retain the last usable rule as stale', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-rule-refresh-test-');
  assert.ok(path.basename(temporaryRoot).startsWith('cthru-rule-refresh-test-'));
  const repository = path.join(temporaryRoot, 'subject');
  await mkdir(path.join(repository, 'src', 'server'), { recursive: true });
  await writeFile(path.join(repository, 'src', 'server', 'app.js'), 'export const value = 1;\n');

  const workspace = createWorkspace(path.join(temporaryRoot, 'workspace'));
  await workspace.scan(repository);
  const saved = await workspace.saveRule(boundaryRule, null, null);
  const ruleFile = path.join(saved.workspace, 'rules', 'server-boundary.yaml');
  await writeFile(ruleFile, 'id: [invalid');
  const refreshed = await workspace.refresh();

  assert.equal(refreshed.rules.length, 1);
  assert.equal(refreshed.rules[0].raw, boundaryRule);
  assert.equal(refreshed.rules[0].stale, true);
  assert.equal(refreshed.ruleErrors.length, 1);
  assert.match(refreshed.ruleErrors[0], /Invalid YAML/);
  assert.equal(await readFile(ruleFile, 'utf8'), 'id: [invalid');
});

test('a stale last-valid rule can repair the exact malformed YAML observed on refresh', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-rule-repair-test-');
  const repository = path.join(temporaryRoot, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const value = 1;\n');
  const workspace = createWorkspace(path.join(temporaryRoot, 'workspace'));
  let state = await workspace.scan(repository);
  state = await workspace.saveRule(boundaryRule, null, null, state.stateRevision);
  const ruleFile = path.join(state.workspace, 'rules', 'server-boundary.yaml');
  const malformed = 'id: [invalid';
  await writeFile(ruleFile, malformed);
  state = await workspace.reloadRules();

  assert.equal(state.rules[0].raw, boundaryRule);
  assert.equal(state.rules[0].diskRaw, malformed);
  assert.equal(
    workspace.query({ collection: 'rules', ruleId: 'server-boundary', limit: 1 }).items[0].diskRaw,
    malformed
  );
  const malformedRevision = state.stateRevision;
  const changedMalformed = 'id: [still-invalid';
  await writeFile(ruleFile, changedMalformed);
  state = await workspace.reloadRules();
  assert.notEqual(state.stateRevision, malformedRevision);
  assert.equal(state.rules[0].diskRaw, changedMalformed);
  const repaired = boundaryRule.replace('title: Server boundary', 'title: Repaired server boundary');
  state = await workspace.saveRule(
    repaired,
    'server-boundary.yaml',
    changedMalformed,
    state.stateRevision
  );
  assert.equal(state.rules[0].rule.title, 'Repaired server boundary');
  assert.equal(state.rules[0].stale, false);
  assert.deepEqual(state.ruleErrors, []);
  assert.equal(state.rules[0].diskRaw, repaired);
  assert.equal(await readFile(ruleFile, 'utf8'), repaired);
});

test('saving one rule rejects an unseen external edit to another rule', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-rule-competition-test-');
  const repository = path.join(temporaryRoot, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const value = 1;\n');
  const workspace = createWorkspace(path.join(temporaryRoot, 'workspace'));
  let state = await workspace.scan(repository);
  const ruleA = boundaryRule.replaceAll('server-boundary', 'rule-a').replace('Server boundary', 'Rule A');
  const ruleB = boundaryRule.replaceAll('server-boundary', 'rule-b').replace('Server boundary', 'Rule B');
  state = await workspace.saveRule(ruleA, null, null, state.stateRevision);
  state = await workspace.saveRule(ruleB, null, null, state.stateRevision);
  const ruleBFile = path.join(state.workspace, 'rules', 'rule-b.yaml');
  await writeFile(ruleBFile, ruleB.replace('title: Rule B', 'title: Rule B externally changed'));

  await assert.rejects(
    workspace.saveRule(
      ruleA.replace('title: Rule A', 'title: Rule A edited'),
      'rule-a.yaml',
      ruleA,
      state.stateRevision
    ),
    (error) => error.code === 'RULES_STALE'
  );
  assert.equal(workspace.state().rules.find((entry) => entry.name === 'rule-a.yaml').rule.title, 'Rule A');
});

test('saving one rule rolls back when another rule changes during the write', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-rule-write-race-test-');
  const repository = path.join(temporaryRoot, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const value = 1;\n');
  let intervene = false;
  let competingFile;
  let competingRaw;
  const workspace = createWorkspace(path.join(temporaryRoot, 'workspace'), {
    afterRuleWrite: async () => {
      if (!intervene) return;
      intervene = false;
      await writeFile(competingFile, competingRaw);
    },
  });
  let state = await workspace.scan(repository);
  const ruleA = boundaryRule.replaceAll('server-boundary', 'rule-a').replace('Server boundary', 'Rule A');
  const ruleB = boundaryRule.replaceAll('server-boundary', 'rule-b').replace('Server boundary', 'Rule B');
  state = await workspace.saveRule(ruleA, null, null, state.stateRevision);
  state = await workspace.saveRule(ruleB, null, null, state.stateRevision);
  const ruleAFile = path.join(state.workspace, 'rules', 'rule-a.yaml');
  competingFile = path.join(state.workspace, 'rules', 'rule-b.yaml');
  competingRaw = ruleB.replace('title: Rule B', 'title: Rule B changed during save');
  intervene = true;

  await assert.rejects(
    workspace.saveRule(
      ruleA.replace('title: Rule A', 'title: Rule A edited'),
      'rule-a.yaml',
      ruleA,
      state.stateRevision
    ),
    (error) => error.code === 'RULES_STALE'
  );
  assert.equal(await readFile(ruleAFile, 'utf8'), ruleA);
  assert.equal(await readFile(competingFile, 'utf8'), competingRaw);
  assert.equal(workspace.state().rules.find((entry) => entry.rule.id === 'rule-a').raw, ruleA);
});

test('a failed shared-state persist rolls the rule file back to its prior content', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-rule-rollback-test-');
  const repository = path.join(temporaryRoot, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'app.js'), 'export const value = 1;\n');
  const workspace = createWorkspace(path.join(temporaryRoot, 'workspace'));
  let state = await workspace.scan(repository);
  state = await workspace.saveRule(boundaryRule, null, null, state.stateRevision);
  const ruleFile = path.join(state.workspace, 'rules', 'server-boundary.yaml');
  const analysisFile = path.join(state.workspace, 'analysis.json');
  await rm(analysisFile);
  await mkdir(analysisFile);

  const revised = boundaryRule.replace('title: Server boundary', 'title: Must roll back');
  await assert.rejects(
    workspace.saveRule(revised, 'server-boundary.yaml', boundaryRule, state.stateRevision),
    /operation not permitted|directory|rename/i
  );
  assert.equal(await readFile(ruleFile, 'utf8'), boundaryRule);
  assert.equal(workspace.state().rules[0].rule.title, 'Server boundary');
});

test('unknown explicit rule selectors are rejected and retain the last usable rule', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-rule-selector-test-');
  const repository = path.join(temporaryRoot, 'subject');
  const serverFile = path.join(repository, 'src', 'server', 'app.js');
  const analysisFile = path.join(repository, 'src', 'analysis', 'scanner.js');
  await mkdir(path.dirname(serverFile), { recursive: true });
  await mkdir(path.dirname(analysisFile), { recursive: true });
  await writeFile(serverFile, 'import "../analysis/scanner.js";\n');
  await writeFile(analysisFile, 'export const scanner = true;\n');

  const workspace = createWorkspace(path.join(temporaryRoot, 'workspace'));
  await workspace.scan(repository);
  const valid = boundaryRule.replace('src/analysis/**', 'file:src%2Fanalysis%2Fscanner.js');
  const invalid = valid.replace('scanner.js', 'missing.js');
  let state = await workspace.saveRule(valid, null, null);
  const ruleFile = path.join(state.workspace, 'rules', 'server-boundary.yaml');

  const excludedDraft = valid.replace('exclude: []', 'exclude: [src/server/app.js]');
  const preview = workspace.preview(excludedDraft, 'server-boundary.yaml');
  assert.equal(preview.findingChanges.comparedWithSaved, true);
  assert.equal(preview.findingChanges.removed[0].reasonCode, 'excluded');

  assert.throws(() => workspace.preview(invalid, 'server-boundary.yaml'), /unknown explicit file selector/i);
  await assert.rejects(
    workspace.saveRule(invalid, 'server-boundary.yaml', valid, state.stateRevision),
    /unknown explicit file selector/i
  );
  assert.equal(await readFile(ruleFile, 'utf8'), valid);

  await writeFile(ruleFile, invalid);
  state = await workspace.refresh();
  assert.equal(state.rules[0].raw, valid);
  assert.equal(state.rules[0].stale, true);
  assert.equal(state.rules[0].evaluation.status, 'violation-found');
  assert.match(state.ruleErrors[0], /unknown explicit file selector/i);
  assert.equal(await readFile(ruleFile, 'utf8'), invalid);
});

test('relative-path initialization restores the canonical last snapshot after a failed scan', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-relative-reopen-test-');
  const repository = path.join(temporaryRoot, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'index.js'), 'export const ready = true;\n');
  const storage = path.join(temporaryRoot, 'workspace');
  const relativeRepository = path.relative(process.cwd(), repository);
  const first = createWorkspace(storage);
  const saved = await first.scan(relativeRepository);
  const reopened = createWorkspace(storage);

  await assert.rejects(reopened.initialize(relativeRepository, { budgetMiB: 0 }), /Scan budget/);
  assert.equal(reopened.state().snapshot.root, saved.snapshot.root);
  assert.equal(reopened.state().snapshot.revision, saved.snapshot.revision);
});

test('Cthru scans itself with a known server-to-analysis relationship', async (t) => {
  const temporaryRoot = await temporaryDirectory(t, 'cthru-self-scan-test-');
  assert.ok(path.basename(temporaryRoot).startsWith('cthru-self-scan-test-'));
  const workspace = createWorkspace(path.join(temporaryRoot, 'workspace'));
  const state = await workspace.scan(projectRoot);

  const workspaceFile = state.snapshot.files.find((file) => file.path === 'src/server/workspace.js');
  const scannerFile = state.snapshot.files.find((file) => file.path === 'src/analysis/scanner.js');
  assert.ok(workspaceFile);
  assert.ok(scannerFile);
  assert.ok(workspaceFile.symbols.some((symbol) => symbol.name === 'createWorkspace'));
  assert.ok(state.snapshot.edges.some((edge) => (
    edge.sourceId === workspaceFile.id
    && edge.targetId === scannerFile.id
    && edge.kind === 'import'
    && edge.resolution === 'internal'
  )));
  assert.ok(state.snapshot.revision);
});
