import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

test('scan settings retain inventory, distinguish parse limits, and survive refresh and reopen', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cthru-scan-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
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
  assert.deepEqual((await workspace.refresh()).snapshot.scanSettings, { budgetMiB: 2, scope: ['*.ts'] });
  const reopened = createWorkspace(store);
  await reopened.initialize(repo);
  assert.equal(reopened.state().snapshot.revision, second.snapshot.revision);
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
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'cthru-workspace-test-'));
  assert.ok(path.basename(temporaryRoot).startsWith('cthru-workspace-test-'));
  t.after(async () => rm(temporaryRoot, { recursive: true, force: true }));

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
  assert.equal(staleRequest.response.status, 400);
  assert.match(staleRequest.value.error, /active snapshot changed/);

  await close(server);
  const reopened = createWorkspace(storage);
  await reopened.initialize(repository);
  assert.equal(reopened.state().rules[0].raw, revisedRule);
  assert.deepEqual(reopened.state().rules[0].evaluation.added, []);
  assert.equal(reopened.state().snapshot.revision, state.snapshot.revision);
});

test('invalid external rule edits retain the last usable rule as stale', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'cthru-rule-refresh-test-'));
  assert.ok(path.basename(temporaryRoot).startsWith('cthru-rule-refresh-test-'));
  t.after(async () => rm(temporaryRoot, { recursive: true, force: true }));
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

test('unknown explicit rule selectors are rejected and retain the last usable rule', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'cthru-rule-selector-test-'));
  t.after(async () => rm(temporaryRoot, { recursive: true, force: true }));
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
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'cthru-relative-reopen-test-'));
  t.after(async () => rm(temporaryRoot, { recursive: true, force: true }));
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
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'cthru-self-scan-test-'));
  assert.ok(path.basename(temporaryRoot).startsWith('cthru-self-scan-test-'));
  t.after(async () => rm(temporaryRoot, { recursive: true, force: true }));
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
