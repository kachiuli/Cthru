import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createWorkspace } from '../src/server/workspace.js';
import { createApp } from '../src/server/http.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const example = new URL('../examples/poteto-web-storage.yaml', import.meta.url);

test('a second checkout receives the same policy before editing and the browser and CI agree afterwards', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-handoff-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const original = path.join(temp, 'original');
  const clone = path.join(temp, 'colleague');
  const workspaceDir = path.join(temp, 'analysis');
  await mkdir(original);
  async function file(root, name, text) {
    const destination = path.join(root, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, text);
  }
  const git = (cwd, ...args) => exec('git', args, { cwd, windowsHide: true });
  const cmd = (root, ...args) => exec(process.execPath, [cli, 'poteto', ...args, '--repo', root],
    { cwd: temp, env: { ...process.env, CTHRU_WORKSPACE: workspaceDir, OPENAI_API_KEY: '' }, windowsHide: true });
  await git(original, 'init', '-q');
  await file(original, 'apps/web/package.json', '{"name":"web","type":"module"}');
  await file(original, 'packages/storage/package.json', '{"name":"storage","type":"module"}');
  await file(original, 'packages/storage/internal/read.js', 'export const value = 1;\n');
  await file(original, 'AGENTS.md', '# Team conventions\n\nKeep existing instructions.\n');
  const patchFile = path.join(temp, 'adoption.patch');
  await writeFile(patchFile, (await cmd(original, 'init', '--format', 'patch')).stdout);
  await git(original, 'apply', '--check', patchFile);
  await git(original, 'apply', patchFile);
  assert.match(await readFile(path.join(original,'AGENTS.md'),'utf8'), /Keep existing instructions/);
  await file(original, '.poteto/rules/web-storage.yaml', await readFile(example, 'utf8'));
  const profilePath = path.join(original, '.poteto/project.yaml');
  await writeFile(profilePath, (await readFile(profilePath, 'utf8')).replace(/ci: advisory\b/, 'ci: all'));
  // A new rule changes the generated instructions' policy fingerprint.
  const update = await cmd(original, 'init', '--format', 'patch');
  if (update.stdout) {
    await writeFile(patchFile, update.stdout);
    await git(original, 'apply', patchFile);
  }
  await git(original,'add','.');
  await git(original,'-c','user.name=Cthru','-c','user.email=fixture@example.invalid','commit','-qm','Adopt reviewed rules');
  await git(temp,'clone','-q',original,clone);
  const prospective = 'apps/web/new-reader.js';
  const args = ['instructions', '--path', prospective, '--task', 'implement'];
  const first = JSON.parse((await cmd(original, ...args)).stdout);
  const second = JSON.parse((await cmd(clone, ...args)).stdout);
  assert.equal(first.projectId, second.projectId);
  assert.deepEqual(first.matches, second.matches);
  assert.match(second.matches[0].instruction, /storage service/);
  assert.equal(JSON.parse((await cmd(clone, 'sync', '--check')).stdout).ok, true);
  await file(clone, prospective, "import {value} from '../../packages/storage/internal/read.js';\nexport {value};\n");
  await assert.rejects(cmd(clone, 'check'), error => error.code === 4 && error.stdout.includes('web-storage'));
  const workspace = createWorkspace(workspaceDir);
  await workspace.initialize(clone);
  const state = workspace.state();
  assert.equal(state.rules[0].evaluation.findings[0].status, 'violation-found');
  const server = createApp(workspace);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = async (op, data) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${op}`, {method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({root:state.snapshot.root,
        revision:state.snapshot.revision,stateRevision:state.stateRevision,...data})});
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const delivery = await post('poteto-delivery', { path:prospective, task:'implement', ruleId:'web-storage' });
  assert.equal(delivery.instruction, second.matches[0].instruction);
  const raw = state.rules[0].raw;
  const exported = await post('poteto-rule-patch',{ruleId:'web-storage',previousRaw:raw,raw:raw.replace('through the service','through the documented service')});
  await writeFile(patchFile, exported.patch);
  await git(clone,'apply','--check',patchFile);
  assert.equal(await readFile(path.join(clone,'.poteto/rules/web-storage.yaml'),'utf8'), raw);
});
