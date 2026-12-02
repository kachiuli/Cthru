import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('a shell agent can find nodes, inspect later source lines and save an authorized rule through the browser service', async (t) => {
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
  const located = await cmd('viewer', '.');
  assert.equal(located.root, workspace.state().snapshot.root);
  const page = await cmd('snapshot', '--query', 'persistRoom', '--kind', 'symbol');
  assert.equal(page.matched, 1);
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
  assert.equal((await cmd('snapshot', '--full')).snapshot.files.length, 56);
  const context = await cmd('context', page.items[0].id);
  assert.equal(context.snapshotRevision, located.snapshotRevision);
  const first = await cmd('search', 'persistRoom', '--file', 'entry.js');
  assert.equal(first.matched, 0);
  assert.equal(first.nextLine, 201);
  const tail = await cmd('search', 'persistRoom', '--file', 'entry.js', '--start', '201');
  assert.equal(tail.matches[0].line, 214);
  assert.equal(tail.nextLine, null);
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

  const nodeId = page.items[0].id;
  const fileId = context.selection.fileIds[0];
  const updateFile = path.join(tmp, 'agent-update.json');
  const update = await cmd('template');
  update.roles.push({
    nodeId,
    title: 'Return the room ID',
    responsibility: 'Read the identifier from a room.',
    basis: 'inferred',
    evidence: [{ fileId, startLine: 214, endLine: 214 }],
  });
  await writeFile(updateFile, JSON.stringify(update));
  await cmd('submit', updateFile);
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
