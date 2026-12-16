import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWorkspace } from '../src/server/workspace.js';
import { portableAnalysis, reattachUpdate, searchArea } from '../src/server/agent-tools.js';

async function subject(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cthru-agent-tools-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'first');
  await mkdir(repo);
  await writeFile(path.join(repo, 'a.ts'), '// match\n'.repeat(415));
  await writeFile(path.join(repo, 'b.ts'), '// match');
  const workspace = createWorkspace(path.join(dir, 'workspace'));
  await workspace.scan(repo);
  return {dir, repo, workspace, file: workspace.state().snapshot.files.find(f => f.path === 'a.ts')};
}

test('area search resumes across result limits, windows and files, pinned to one selection and revision', async t => {
  const {workspace, file,repo} = await subject(t);
  const find = (cursor, selectionId) => searchArea(workspace.state(), {literal:'match', cursor, selectionId});
  const first = await find();
  assert.equal(first.matches.length, 80);
  const hits = [...first.matches];
  for (let page = first; page.nextCursor;) {
    page = await find(page.nextCursor);
    hits.push(...page.matches);
    assert.ok(hits.length <= 416);
  }
  assert.deepEqual(hits.map(m => m.path + ':' + m.line),
    [...Array.from({length:415}, (_, i) => 'a.ts:' + (i+1)), 'b.ts:1']);
  assert.equal((await find(null, file.id)).totalFiles, 1);
  await assert.rejects(find(first.nextCursor, file.id), {code:'CURSOR_MISMATCH'});
  await assert.rejects(find(null, 'file:absent.ts'));
  await workspace.reviewAction({...workspace.metadata(), action:'mark-reviewed'});
  await assert.rejects(find(first.nextCursor), {code:'STATE_STALE'});
  const before = await find();
  await writeFile(path.join(repo,'000.bin'),Buffer.alloc(2048));
  await workspace.refresh();
  assert.equal(workspace.metadata().snapshotRevision, before.snapshotRevision);
  assert.notEqual(workspace.metadata().inventoryRevision,before.inventoryRevision);
  await assert.rejects(find(before.nextCursor), {code:'INVENTORY_STALE'});
  assert.throws(() => workspace.query({collection:'files',offset:1,inventoryRevision:before.inventoryRevision}),
    {code:'INVENTORY_STALE'});
});

test('a moved checkout can reattach interpretations without replacing independent work or certifying changed code', async t => {
  const {workspace, repo, dir, file} = await subject(t);
  const role = {nodeId:file.id, title:'Sample', responsibility:'Record search samples.', basis:'inferred',
    evidence:[{fileId:file.id, startLine:1, endLine:2}]};
  const diagram = {id:'diagram:search',kind:'activity',title:'Search sample',basis:'inferred',
    evidence:[{fileId:file.id,startLine:1,endLine:2}],
    nodes:[{id:'start',label:'Start'},{id:'match',label:'Read match'}],
    edges:[{id:'next',source:'start',target:'match',label:'continue'}]};
  await workspace.submitAnalysis({schemaVersion:1, ...workspace.metadata(), roles:[role], diagrams:[diagram]});
  const transfer = JSON.parse(JSON.stringify(await portableAnalysis(workspace.state())));
  assert.equal(JSON.stringify(transfer).includes(repo), false);
  assert.equal(transfer.roles[0].stale, undefined);
  assert.equal(transfer.diagrams[0].id,diagram.id);
  const target = path.join(dir, 'moved');
  await cp(repo, target, {recursive:true});
  const next = createWorkspace(path.join(dir, 'second-workspace'));
  await next.scan(target);
  const update = () => reattachUpdate(next.state(), transfer);
  await assert.rejects(reattachUpdate(next.state(), {...transfer, roles:null}), /transfer/);
  await assert.rejects(reattachUpdate(next.state(), {...transfer, projectKey:'different'}), /origin/);
  await next.submitAnalysis(await update());
  assert.equal(next.state().agentAnalysis.roles[0].responsibility, role.responsibility);
  assert.equal(next.state().agentAnalysis.diagrams[0].title,diagram.title);
  await assert.rejects(update, /empty destination/);
  await writeFile(path.join(target, 'a.ts'), '// changed');
  await next.refresh();
  await assert.rejects(update, {code:'SNAPSHOT_STALE'});
  await assert.rejects(() => portableAnalysis(next.state()), /stale roles/);
});
