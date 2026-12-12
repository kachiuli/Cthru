import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const digest = text => createHash('sha256').update(text).digest('hex');
const stored = new WeakMap();
const blobName = /^snapshot-[0-9a-f]{64}\.json$/;
const publishing = new Set();
const repairCommand = '`cthru repair <repository-path>`';

export async function atomicWrite(filename, text) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
    await rename(temporary, filename);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function fileStamp(file) {
  const info = await lstat(file);
  if (!info.isFile()) throw new Error('Expected a regular snapshot file.');
  return [info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/');
}

export async function readAnalysis(folder) {
  const filename = path.join(folder, 'analysis.json');
  let missing;
  for (let attempt = 0; ; attempt++) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(filename, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    if ([1, 2].includes(manifest?.version)) return manifest;
    const { version, snapshotFile, ...state } = manifest ?? {};
    if (version !== 3 || typeof snapshotFile !== 'string' || !blobName.test(snapshotFile))
      throw new Error('Unsupported or damaged analysis manifest.');
    const file = path.join(folder, snapshotFile);
    try {
      const stamp = await fileStamp(file);
      const text = await readFile(file, 'utf8');
      if (snapshotFile !== 'snapshot-' + digest(text) + '.json')
        throw Object.assign(
          new Error(`Snapshot integrity check failed. Restore the matching workspace backup or run ${repairCommand}.`),
          { code: 'ANALYSIS_SNAPSHOT_DAMAGED' }
        );
      let facts;
      try {
        facts = JSON.parse(text);
      } catch {
        throw Object.assign(
          new Error(`Structural snapshot is not valid JSON. Restore the matching workspace backup or run ${repairCommand}.`),
          { code: 'ANALYSIS_SNAPSHOT_DAMAGED' }
        );
      }
      if (![facts.files, facts.edges, facts.components, facts.packages].every(Array.isArray))
        throw Object.assign(
          new Error(`Structural snapshot is incomplete. Restore the matching workspace backup or run ${repairCommand}.`),
          { code: 'ANALYSIS_SNAPSHOT_DAMAGED' }
        );
      state.snapshot = { ...state.snapshot, ...facts };
      for (const item of state.snapshot.files) item.exportRecords = item.exports;
      stored.set(state.snapshot, { file, stamp });
      return { ...state, version: 2 };
    } catch (error) {
      // A read-only CLI can overlap the server publishing a newer scan.
      if (error.code !== 'ENOENT' || missing === snapshotFile || attempt >= 3) {
        if (error.code === 'ENOENT')
          throw Object.assign(
            new Error(`Structural snapshot ${snapshotFile} is missing. Restore it with analysis.json from the same backup or run ${repairCommand}.`),
            { code: 'ANALYSIS_SNAPSHOT_MISSING', snapshotFile }
          );
        throw error;
      }
      missing = snapshotFile;
    }
  }
}

/** Archive a damaged version-3 manifest before a deliberate structural rebuild. */
export async function archiveDamagedAnalysis(folder) {
  const filename = path.join(folder, 'analysis.json');
  const raw = await readFile(filename, 'utf8');
  const manifest = JSON.parse(raw);
  if (manifest?.version !== 3 || typeof manifest.snapshotFile !== 'string' || !blobName.test(manifest.snapshotFile))
    throw new Error('Only a damaged version-3 workspace can be repaired this way.');
  try {
    await readAnalysis(folder);
    throw new Error('The workspace snapshot is healthy. No repair was performed.');
  } catch (error) {
    if (!['ANALYSIS_SNAPSHOT_MISSING', 'ANALYSIS_SNAPSHOT_DAMAGED'].includes(error.code)) throw error;
  }
  const suffix = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID();
  const archive = `analysis-before-repair-${suffix}.json`;
  await atomicWrite(path.join(folder, archive), raw);
  const blob = path.join(folder, manifest.snapshotFile);
  try {
    await atomicWrite(path.join(folder, `snapshot-before-repair-${suffix}.json`), await readFile(blob, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { snapshotFile, ...state } = manifest;
  return { state: { ...state, version: 2 }, archive };
}

/** The viewer's workspace lock excludes other processes. Also protect direct
 * callers in this process from racing a publication against blob cleanup. */
export async function writeAnalysis(folder, candidate, previous) {
  if (publishing.has(folder)) throw new Error('A workspace update is in progress. Retry the change.');
  publishing.add(folder);
  try {
    await publish(folder, candidate, previous);
  } finally {
    publishing.delete(folder);
  }
}

async function publish(folder, candidate, previous) {
  const manifest = path.join(folder, 'analysis.json');
  const { snapshot } = candidate;
  const { files, edges, components, packages, ...metadata } = snapshot;
  const prior = stored.get(snapshot);
  let published = prior;
  let snapshotFile;
  if (files.length + edges.length < 2000) {
    // Keep small workspaces in their original single-file format.
    await atomicWrite(manifest, JSON.stringify(candidate));
    published = { inline: true };
  } else {
    if (prior && path.dirname(prior.file) === folder) {
      if (await fileStamp(prior.file) !== prior.stamp)
        throw new Error('Stored snapshot changed. Reopen the workspace before editing.');
      snapshotFile = path.basename(prior.file);
    } else {
      // Normalized exports and exportRecords are the same array.
      const facts = JSON.stringify({ files: files.map(({ exportRecords, ...file }) => file), edges, components, packages });
      snapshotFile = 'snapshot-' + digest(facts) + '.json';
      const file = path.join(folder, snapshotFile);
      const last = stored.get(previous);
      if (last?.file === file && await fileStamp(file) === last.stamp) published = last;
      else {
        await atomicWrite(file, facts);
        published = { file, stamp: await fileStamp(file) };
      }
    }
    await atomicWrite(manifest, JSON.stringify({ ...candidate, version: 3, snapshot: metadata, snapshotFile }));
  }
  stored.set(snapshot, published);
  if (prior === published || prior?.inline) return;
  // Only after a successful scan, retire blobs left by prior or interrupted scans.
  for (const name of await readdir(folder).catch(() => [])) {
    if (name !== snapshotFile && blobName.test(name))
      await unlink(path.join(folder, name)).catch(() => {});
  }
}
