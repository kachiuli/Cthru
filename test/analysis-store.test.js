import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { archiveDamagedAnalysis, readAnalysis, writeAnalysis } from '../src/server/analysis-store.js';

test('large maps share immutable facts across edits, survive failed publication, and detect tampering', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cthru-storage-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const files = Array.from({ length: 2100 }, (_, i) => {
    const exports = ['member' + i];
    return { path: 'file' + i, exports, exportRecords: exports };
  });
  const before = {
    version: 2,
    snapshot: { files, edges: [], components: [], packages: [], revision: '1' },
    stateRevision: 'a',
  };
  const manifest = path.join(folder, 'analysis.json');
  await writeFile(manifest, JSON.stringify(before));
  assert.deepEqual(await readAnalysis(folder), before, 'legacy snapshots still load');
  await writeAnalysis(folder, before);
  const blobs = async () => (await readdir(folder)).filter(name => name.startsWith('snapshot-'));
  const [name] = await blobs();
  const file = path.join(folder, name);
  const original = await stat(file);
  const edited = { ...before, stateRevision: 'b' };
  await writeAnalysis(folder, edited);
  assert.equal((await stat(file)).mtimeMs, original.mtimeMs);
  assert.ok((await stat(manifest)).size < original.size / 20);
  assert.deepEqual(await readAnalysis(folder), edited);
  const same = { ...edited, snapshot: { ...before.snapshot, scannedAt: 'later' } };
  const scan = writeAnalysis(folder, same, before.snapshot);
  await assert.rejects(writeAnalysis(folder, edited), /in progress/);
  await scan;
  assert.equal((await stat(file)).mtimeMs, original.mtimeMs);
  assert.deepEqual(await readAnalysis(folder), same);

  const changed = { ...edited, snapshot: { ...edited.snapshot, files: files.slice(1), revision: '2' } };
  // The next snapshot can be written, but the new manifest cannot be serialized.
  await assert.rejects(writeAnalysis(folder, { ...changed, error: 1n }), /BigInt/);
  assert.deepEqual(await readAnalysis(folder), same);
  await writeAnalysis(folder, changed);
  assert.equal((await blobs()).length, 1);
  assert.deepEqual(await readAnalysis(folder), changed);
  const active = path.join(folder, (await blobs())[0]);
  await writeFile(active, '{}');
  await assert.rejects(readAnalysis(folder), /integrity.*cthru repair <repository-path>/i);
  await assert.rejects(writeAnalysis(folder, changed), /changed/);
  await rm(active);
  await assert.rejects(readAnalysis(folder), /missing.*cthru repair <repository-path>/i);
  const recovery = await archiveDamagedAnalysis(folder);
  assert.match(recovery.archive, /^analysis-before-repair-/);
  assert.equal(recovery.state.stateRevision, changed.stateRevision);
  assert.ok((await readdir(folder)).includes(recovery.archive));
});
