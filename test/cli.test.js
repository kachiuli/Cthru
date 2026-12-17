import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';
import { SCANNER_VERSION } from '../src/scanner-version.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('a detached viewer reports its owner, protects shutdown, stops and can reopen the same workspace', async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cthru-viewer-lifecycle-'));
  const subject = path.join(tmp, 'repo');
  await mkdir(subject);
  await writeFile(path.join(subject, 'main.js'), "import { readFile as read } from 'node:fs/promises';\nexport { read };\n");
  await writeFile(path.join(subject, 'tsconfig.json'), JSON.stringify({ extends: 'missing-package/tsconfig' }));
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const env = { ...process.env, CTHRU_PORT: String(port), CTHRU_WORKSPACE: path.join(tmp, 'workspace') };
  const cmd = async (...args) => JSON.parse((await exec(process.execPath, [cli, ...args], { env })).stdout);
  t.after(async () => {
    await cmd('stop').catch(() => {});
    await rm(tmp, { recursive: true, force: true });
  });
  assert.equal((await cmd('status')).status, 'offline');
  const version = await cmd('--json', '--version');
  const scan = await cmd('viewer', subject);
  const viewer = await cmd('status');
  assert.equal(viewer.version, version.version);
  assert.equal(viewer.status, 'running');
  assert.equal(viewer.repositoryId, scan.repositoryId);
  assert.ok(viewer.pid > 0 && viewer.canStop);
  const denied = await fetch(scan.viewerUrl + '/api/stop', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(denied.status, 403);
  const { items: [edge] } = await cmd('query', 'edges');
  assert.equal(edge.bindingCount, 1);
  assert.equal(edge.bindingsTruncated, false);
  assert.ok(Object.values(edge.bindings[0]).includes('readFile'));
  assert.equal(edge.sourcePath, 'main.js');
  assert.equal(edge.targetPath, null);
  assert.equal(edge.description, 'main.js imports from node:fs/promises (readFile as read).');
  const warnings = await cmd('query', 'warnings', '--limit', '1');
  assert.equal(warnings.items[0].kind, 'scanner-warning');
  assert.match(warnings.items[0].message, /missing-package/);
  assert.equal((await cmd('query', 'errors')).total, 0);
  assert.equal((await cmd('stop')).status, 'stopped');
  assert.equal((await cmd('status')).status, 'offline');
  assert.equal((await cmd('viewer', subject)).snapshotRevision, scan.snapshotRevision);
});

test('an inventory cap can omit tiny files even with a large byte budget, then be raised independently', async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cthru-inventory-cli-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const repo = path.join(tmp, 'repo');
  await mkdir(repo);
  await writeFile(path.join(repo, 'main.ts'), "import './tile.svg';");
  await writeFile(path.join(repo, 'tile.svg'), '<svg/>');
  for (const name of ['a.txt','b.txt','c.txt']) await writeFile(path.join(repo, name), '');
  const store = path.join(tmp, 'analysis');
  const workspace = createWorkspace(store);
  const server = createApp(workspace);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {...process.env, CTHRU_PORT:String(server.address().port), CTHRU_WORKSPACE:store};
  const cmd = async (...args) => JSON.parse((await exec(process.execPath,[cli,...args],{env})).stdout);

  const limited = await cmd('scan',repo,'--budget-mib','96','--max-files','4');
  assert.equal(limited.coverage.inventoryCandidates,5);
  assert.equal(limited.coverage.inventoriedFiles,4);
  assert.equal(limited.coverage.omittedByInventoryLimit,1);
  assert.equal(limited.coverage.inventoryTruncated,true);
  assert.equal(limited.coverage.skippedByLimit,0);
  assert.equal((await cmd('refresh')).coverage.omittedByInventoryLimit,1);
  const raised = await cmd('scan',repo,'--max-files','12000');
  assert.deepEqual(raised.scanSettings,{budgetMiB:96,maxFiles:12000,scope:['**']});
  assert.equal(raised.coverage.inventoriedFiles,5);
  assert.equal(raised.coverage.omittedByInventoryLimit,0);
  assert.equal(raised.coverage.inventoryTruncated,false);
  assert.notEqual(raised.snapshotRevision,limited.snapshotRevision);
  assert.equal((await cmd('refresh')).snapshotRevision,raised.snapshotRevision);
  const reopened = createWorkspace(store);
  await reopened.initialize(repo);
  assert.deepEqual(reopened.state().snapshot.scanSettings,raised.scanSettings);
});

test('invalid inventory limits stop before the CLI opens a viewer', async () => {
  for (const value of ['0','-1','1.5','nonsense','100001','1e30']) {
    await assert.rejects(exec(process.execPath,[cli,'scan','.', '--max-files=' + value]),error => {
      assert.equal(error.code,2);
      assert.match(JSON.parse(error.stderr).error,/--max-files.*1 to 100000/);
      return true;
    });
  }
});

test('a slow viewer returns one stable timeout diagnostic', async (t) => {
  const server = createServer((_req, res) => {
    setTimeout(() => res.end('{}'), 2_200);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {...process.env, CTHRU_PORT:String(server.address().port)};

  await assert.rejects(exec(process.execPath,[cli,'status','--json'],{env}),error => {
    assert.equal(error.code,1);
    const lines = error.stderr.trim().split('\n');
    assert.equal(lines.length,1);
    assert.deepEqual(JSON.parse(lines[0]),{
      ok:false,
      code:'VIEWER_TIMEOUT',
      error:'The Cthru viewer did not respond within 2 seconds.',
    });
    return true;
  });
});

test('an identified viewer can finish scanning after one transient health timeout', async (t) => {
  let healthRequests = 0;
  const root = process.cwd();
  const server = createServer((req,res) => {
    res.setHeader('Content-Type','application/json');
    if (req.url === '/api/health') {
      healthRequests += 1;
      if (healthRequests === 2) {
        // Health can stall while waiting for the body, even after HTTP 200.
        res.flushHeaders();
        setTimeout(() => res.end('{}'),2_200);
        return;
      }
      res.end(JSON.stringify({
        app:'Cthru',apiVersion:2,scannerVersion:SCANNER_VERSION,
        initializing:healthRequests === 1,
        scanProgress:healthRequests === 1 ? {phase:'parse'} : null,
      }));
      return;
    }
    if (req.url === '/api/meta') {
      res.end(JSON.stringify({
        root,repositoryId:'repository:scan',repositoryName:'scan',
        snapshotRevision:'snapshot:scan',stateRevision:'state:scan',
      }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {...process.env,CTHRU_PORT:String(server.address().port)};

  const output = JSON.parse((await exec(process.execPath,[cli,'viewer','--json'],{env})).stdout);
  assert.equal(output.root,root);
  assert.equal(output.snapshotRevision,'snapshot:scan');
  assert.equal(healthRequests,3);
});

test('a viewer mismatch during an initial scan is not retried', async (t) => {
  let healthRequests = 0;
  const server = createServer((_req,res) => {
    healthRequests += 1;
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({
      app:'Cthru',apiVersion:2,
      scannerVersion:healthRequests === 1 ? SCANNER_VERSION : 'workspace-scan-obsolete',
      initializing:true,
    }));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {...process.env,CTHRU_PORT:String(server.address().port)};

  await assert.rejects(exec(process.execPath,[cli,'viewer','--json'],{env}),error => {
    assert.equal(JSON.parse(error.stderr).code,'VIEWER_MISMATCH');
    return true;
  });
  assert.equal(healthRequests,2);
});

test('the CLI rejects a running viewer with missing or obsolete scanner semantics', async (t) => {
  let version;
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ app: 'Cthru', apiVersion: 2, scannerVersion: version }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { ...process.env, CTHRU_PORT: String(server.address().port) };
  for (version of [undefined, 'workspace-scan-v5']) {
    await assert.rejects(exec(process.execPath, [cli, 'viewer'], { env }), error => {
      const result = JSON.parse(error.stderr);
      return result.code === 'VIEWER_MISMATCH' && result.error.includes('Restart');
    });
  }
});

test('an older viewer cannot silently discard submitted contract details or grouped test cases', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cthru-cli-capabilities-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  let capabilities = { remove: true, evidenceLinks: true, namedTestCases: true };
  let analysisRequests = 0;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/health') {
      res.end(JSON.stringify({
        app: 'Cthru', apiVersion: 2, scannerVersion: SCANNER_VERSION, workspaceBase: tmp,
      }));
      return;
    }
    if (req.url === '/api/meta') {
      res.end(JSON.stringify({
        root: tmp,
        repositoryId: 'repository:test',
        repositoryName: 'test',
        snapshotRevision: 'snapshot:test',
        stateRevision: 'state:test',
        analysisCapabilities: capabilities,
      }));
      return;
    }
    if (req.url === '/api/analysis') analysisRequests += 1;
    res.statusCode = 500;
    res.end(JSON.stringify({ error: 'The CLI should reject before submission.' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = { ...process.env, CTHRU_PORT: String(server.address().port) };
  const updateFile = path.join(tmp, 'update.json');
  await writeFile(updateFile, JSON.stringify({testCaseChunks: [[{id: 'case:receipt', status: 'failed'}]]}));
  await assert.rejects(
    exec(process.execPath, [cli, 'verification-import', updateFile], { env }),
    (error) => JSON.parse(error.stderr).code === 'VIEWER_MISMATCH'
  );
  await writeFile(updateFile, JSON.stringify({diagrams:[{id:'diagram:old-viewer'}]}));
  await assert.rejects(
    exec(process.execPath, [cli, 'submit', updateFile], { env }),
    (error) => JSON.parse(error.stderr).code === 'VIEWER_MISMATCH'
  );
  const submit = async (relationship) => {
    await writeFile(updateFile, JSON.stringify({
      schemaVersion: 1,
      repositoryId: 'repository:test',
      snapshotRevision: 'snapshot:test',
      stateRevision: 'state:test',
      relationships: [relationship],
    }));
    await assert.rejects(
      exec(process.execPath, [cli, 'submit', updateFile], { env }),
      (error) => JSON.parse(error.stderr).code === 'VIEWER_MISMATCH'
    );
  };

  await submit({
    id: 'relationship:contract', sourceId: 'file:client', targetId: 'file:server', type: 'api',
    contractSides: { source: { summary: 'Expectation', evidence: [] } },
  });
  capabilities = { ...capabilities, contractSides: true };
  await submit({
    id: 'relationship:expectation', sourceId: 'file:client', targetId: null, type: 'api',
  });
  assert.equal(analysisRequests, 0);
});

test('a shell agent can find nodes, inspect later source lines and save an authorized rule through the browser service', async (t) => {
  // Arrange enough files and source lines to force real pagination through the public CLI.
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cthru-shell-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'subject');
  await mkdir(repo);
  await writeFile(
    path.join(repo, 'entry.js'),
    '\n'.repeat(213) + 'export function persistRoom(room) { return room.id; }\n'
  );
  await Promise.all(
    Array.from({ length: 55 }, (_, index) =>
      writeFile(
        path.join(repo, `extra-${String(index).padStart(2, '0')}.js`),
        `export const value${index} = ${index};\n`
      )
    )
  );
  const workspaceBase = path.join(tmp, 'analysis');
  const workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repo);
  const server = createApp(workspace);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = {
    ...process.env,
    OPENAI_API_KEY: '',
    CTHRU_PORT: String(server.address().port),
    CTHRU_WORKSPACE: workspaceBase,
  };
  const cmd = async (...args) =>
    JSON.parse((await exec(process.execPath, [cli, ...args], { cwd: repo, env })).stdout);
  // Phase 1: locate the running viewer and preserve a selected symbol in its shareable URL.
  const located = await cmd('viewer', '.');
  assert.equal(located.root, workspace.state().snapshot.root);
  const page = await cmd('snapshot', '--query', 'persistRoom', '--kind', 'symbol');
  assert.equal(page.matched, 1);
  const linked = await cmd('viewer', '.', '--selection', page.items[0].id);
  const fragment = new URLSearchParams(new URL(linked.viewerUrl).hash.slice(1));
  assert.equal(fragment.get('repository'), located.repositoryId);
  assert.equal(fragment.get('selection'), page.items[0].id);
  assert.equal(fragment.has('view'), false);
  const queueLink = await cmd('viewer', '--selection', page.items[0].id, '--view', 'investigations');
  const queueFragment = new URLSearchParams(new URL(queueLink.viewerUrl).hash.slice(1));
  assert.equal(queueFragment.get('view'), 'investigations');
  assert.equal(queueFragment.get('selection'), page.items[0].id);
  await assert.rejects(cmd('viewer', '.', '--selection', 'group:missing'), /missing from the current workspace/);
  // Phase 2: retrieve later repository, selection and investigation pages without a full-state transfer.
  const laterPage = await cmd('snapshot', '--kind', 'file', '--offset', '40', '--limit', '10');
  assert.equal(laterPage.total, 56);
  assert.equal(laterPage.returned, 10);
  assert.equal(laterPage.nextOffset, 50);
  const packages = await cmd('snapshot', '--kind', 'package');
  const selectedPage = await cmd(
    'query',
    'files',
    '--selection',
    packages.items[0].id,
    '--offset',
    '40',
    '--limit',
    '2',
    '--snapshot',
    located.snapshotRevision,
    '--state',
    located.stateRevision
  );
  assert.equal(selectedPage.total, 56);
  assert.equal(selectedPage.returned, 2);
  assert.equal(selectedPage.nextOffset, 42);
  const investigations = await cmd(
    'query',
    'investigations',
    '--selection',
    packages.items[0].id,
    '--category',
    'explanation',
    '--limit',
    '2'
  );
  assert.equal(investigations.returned, 2);
  assert.ok(investigations.total > investigations.returned);
  assert.ok(investigations.items.every((entry) => entry.category === 'explanation'));
  assert.equal((await cmd('snapshot', '--full')).snapshot.files.length, 56);
  const context = await cmd('context', page.items[0].id);
  assert.equal(context.snapshotRevision, located.snapshotRevision);
  const first = await cmd('search', 'persistRoom', '--file', 'entry.js');
  assert.equal(first.matched, 0);
  assert.equal(first.nextLine, 201);
  const tail = await cmd('search', 'persistRoom', '--file', 'entry.js', '--start', '201');
  assert.equal(tail.matches[0].line, 214);
  assert.equal(tail.nextLine, null);
  // Phase 3: preview and save the same rule file the browser will read, guarded by state revision.
  const ruleFile = path.join(tmp, 'rooms.yaml');
  await writeFile(
    ruleFile,
    'id: room-contract\ntitle: Room contract\nrequirement: Return the room identifier.\ncategories: [Codebase]\ninclude: [entry.js]\nrationale: Returning callers need a stable identifier.\n'
  );
  const draft = await cmd('rule-preview', ruleFile);
  assert.deepEqual(draft.preview.included, [workspace.state().snapshot.files[0].id]);
  await cmd('rule-save', ruleFile, '--state', String(draft.stateRevision));
  assert.equal(workspace.state().rules[0].rule.id, 'room-contract');
  for (const [option, revision, code] of [
    ['--state', located.stateRevision, 'STATE_STALE'],
    ['--snapshot', 'sha256:obsolete', 'SNAPSHOT_STALE'],
  ]) {
    await assert.rejects(cmd('query', 'files', '--offset', '42', option, revision), error =>
      error.code === 3 && JSON.parse(error.stderr).code === code);
  }
  await assert.rejects(cmd('rule-save', ruleFile, '--state', String(draft.stateRevision)), (error) => {
    assert.equal(error.code, 3);
    assert.ok(JSON.parse(error.stderr).error);
    return true;
  });

  // Phase 4: submit one source-backed role and observe the lightweight browser update contract.
  const nodeId = page.items[0].id;
  const fileId = context.selection.fileIds[0];
  const updateFile = path.join(tmp, 'agent-update.json');
  const update = await cmd('template');
  assert.equal(update.analysisCapabilities.testCaseChunks, true);
  assert.equal(update.analysisCapabilities.diagrams, true);
  assert.equal(update.analysisCapabilities.contractSides, true);
  assert.equal(update.analysisCapabilities.clientExpectations, true);
  assert.equal(update.schemaGuidance.clientExpectation.targetId, null);
  assert.deepEqual(update.evidenceLinks, []);
  assert.deepEqual(update.diagrams, []);
  assert.deepEqual(update.remove.evidenceLinks, []);
  assert.deepEqual(update.remove.diagrams, []);
  update.roles.push({
    nodeId,
    title: 'Return the room ID',
    responsibility: 'Read the identifier from a room.',
    basis: 'inferred',
    evidence: [{ fileId, startLine: 214, endLine: 214 }],
  });
  await writeFile(updateFile, JSON.stringify(update));
  await cmd('submit', updateFile);
  const updates = async revision => (await fetch(located.viewerUrl + '/api/updates', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repositoryId: located.repositoryId, revision }),
  })).json();
  const scannedAt = workspace.state().snapshot.scannedAt;
  const delta = await updates(located.snapshotRevision);
  assert.equal(Object.hasOwn(delta, 'snapshot'), false);
  assert.equal(delta.agentAnalysis.roles[0].nodeId, nodeId);
  assert.equal(delta.snapshotRevision, located.snapshotRevision);
  const raw = await readFile(ruleFile, 'utf8');
  await writeFile(path.join(workspace.state().workspace, 'rules', 'room-contract.yaml'),
    raw.replace('Room contract', 'Externally edited contract'));
  const rulesUpdate = await updates(located.snapshotRevision);
  assert.equal(rulesUpdate.rules[0].rule.title, 'Externally edited contract');
  assert.notEqual(rulesUpdate.stateRevision, delta.stateRevision);
  assert.equal(workspace.state().snapshot.scannedAt, scannedAt);
  const full = await updates('sha256:obsolete');
  assert.equal(full.snapshot.revision, located.snapshotRevision);
  // Phase 5: source drift marks the role stale; an explicit retraction removes it from CLI and browser state.
  await writeFile(
    path.join(repo, 'entry.js'),
    '\n'.repeat(213) + 'export function persistRoom(room) { return room.key; }\n'
  );
  const refreshed = await cmd('refresh');
  const stale = await cmd(
    'analysis',
    '--stale',
    '--kind',
    'role',
    '--offset',
    '0',
    '--limit',
    '1',
    '--snapshot',
    refreshed.snapshotRevision,
    '--state',
    refreshed.stateRevision
  );
  assert.equal(stale.total, 1);
  assert.equal(stale.nextOffset, null);
  assert.equal(stale.items[0].nodeId, nodeId);
  assert.ok(stale.items[0].staleReason);
  await assert.rejects(
    cmd('analysis', '--stale', '--snapshot', refreshed.snapshotRevision, '--state', located.stateRevision),
    (error) => JSON.parse(error.stderr).code === 'STATE_STALE'
  );
  const retraction = await cmd('template');
  retraction.remove.roles.push(nodeId);
  await writeFile(updateFile, JSON.stringify(retraction));
  await cmd('submit', updateFile);
  assert.equal((await cmd('analysis', '--kind', 'role', '--query', nodeId)).matched, 0);
  assert.deepEqual(workspace.state().agentAnalysis.roles, []);
});

test('source and search continuations are lossless, bounded, and pinned to one snapshot', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cthru-source-cursor-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'subject');
  await mkdir(repo);
  const firstLine = `${'🙂'.repeat(20_000)} NEEDLE`;
  const remaining = Array.from({ length: 120 }, (_, index) => `line ${index + 2} needle`);
  const raw = [firstLine, ...remaining].join('\n');
  const filename = path.join(repo, 'large.js');
  await writeFile(filename, raw);

  const workspaceBase = path.join(tmp, 'analysis');
  const workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repo);
  const server = createApp(workspace);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const env = {
    ...process.env,
    OPENAI_API_KEY: '',
    CTHRU_PORT: String(port),
    CTHRU_WORKSPACE: workspaceBase,
  };
  const cmd = async (...args) =>
    JSON.parse((await exec(process.execPath, [cli, ...args], { cwd: repo, env })).stdout);

  const snapshot = await cmd('viewer', '.');
  const context = await cmd('context', 'file:large.js');
  const excerpt = context.sourceExcerpts.find(item => item.path === 'large.js');
  assert.equal(excerpt.textTruncated, true);
  assert.equal(excerpt.endLineComplete, false);
  let reconstructedExcerpt = excerpt.text;
  let continuation = excerpt.continuation;
  while (continuation) {
    const page = await cmd(...continuation);
    reconstructedExcerpt += page.text;
    continuation = page.nextCursor ? ['source', page.fileId, '--cursor', page.nextCursor] : null;
  }
  assert.equal(reconstructedExcerpt, raw.split('\n').slice(0, excerpt.requestedEndLine).join('\n'));
  let source = await cmd(
    'source',
    'large.js',
    '--start',
    '1',
    '--end',
    '1',
    '--snapshot',
    snapshot.snapshotRevision
  );
  let reconstructed = source.text;
  assert.ok(source.textBytes <= source.textByteLimit);
  assert.equal(Object.hasOwn(source, 'nextLine'), false);
  assert.equal(source.continuationRequiresCursor, true);
  while (source.nextCursor) {
    source = await cmd('source', 'large.js', '--cursor', source.nextCursor);
    reconstructed += source.text;
  }
  assert.equal(reconstructed, firstLine);
  assert.equal(source.windowComplete, true);
  assert.equal(source.fileComplete, false);
  assert.equal(source.nextLine, 2);
  assert.equal(source.nextCursor, null);

  const state = workspace.state();
  const browserSourceResponse = await fetch(`http://127.0.0.1:${port}/api/source`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      root: state.snapshot.root,
      revision: state.snapshot.revision,
      fileId: 'large.js',
      startLine: 1,
      endLine: 1,
    }),
  });
  assert.equal(browserSourceResponse.status, 200);
  assert.equal((await browserSourceResponse.json()).text, firstLine);

  const firstSearch = await cmd(
    'search',
    'needle',
    '--file',
    'large.js',
    '--start',
    '1',
    '--end',
    '121'
  );
  assert.equal(firstSearch.matched, 80);
  assert.equal(firstSearch.endLine, 80);
  assert.equal(firstSearch.nextLine, 81);
  assert.equal(firstSearch.limitReason, 'match-count');
  assert.ok(firstSearch.matchesBytes <= firstSearch.matchesByteLimit);
  assert.match(firstSearch.matches[0].text, /NEEDLE/i);
  const secondSearch = await cmd(
    'search',
    'needle',
    '--file',
    'large.js',
    '--cursor',
    firstSearch.nextCursor
  );
  assert.equal(secondSearch.matched, 41);
  assert.equal(secondSearch.matches[0].line, 81);
  assert.equal(secondSearch.matches.at(-1).line, 121);
  assert.equal(secondSearch.nextCursor, null);
  assert.equal(secondSearch.nextLine, null);
  assert.equal(secondSearch.windowComplete, true);
  assert.equal(secondSearch.fileComplete, true);

  await assert.rejects(
    cmd('source', 'large.js', '--snapshot', 'sha256:obsolete'),
    (error) => error.code === 3 && JSON.parse(error.stderr).code === 'SNAPSHOT_STALE'
  );
  await writeFile(filename, `${raw}\nchanged\n`);
  await workspace.refresh();
  await assert.rejects(
    cmd('search', 'needle', '--file', 'large.js', '--cursor', firstSearch.nextCursor),
    (error) => error.code === 3 && JSON.parse(error.stderr).code === 'SNAPSHOT_STALE'
  );
});
