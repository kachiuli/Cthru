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
