import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkspace } from '../src/server/workspace.js';

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split('/'));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

const evidence = (file) => [{ fileId: file.id, startLine: 1, endLine: 1 }];
const update = (state, records) => ({
  schemaVersion: 1,
  repositoryId: state.repositoryId,
  snapshotRevision: state.snapshot.revision,
  stateRevision: state.stateRevision,
  ...records,
});
const role = (nodeId, title, file) => ({
  nodeId,
  title,
  responsibility: `${title} in the fixture.`,
  basis: 'inferred',
  evidence: evidence(file),
});
const relationship = (id, sourceId, targetId, file) => ({
  id,
  sourceId,
  targetId,
  type: 'import',
  description: 'Represents the resolved import connection.',
  basis: 'inferred',
  evidence: evidence(file),
});

test('config-only resolution changes stale affected roles and relationships but not unrelated records', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-resolution-freshness-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await write(repository, 'app.ts', "import { value } from '@data'; export { value };\n");
  await write(repository, 'a.ts', "export const value = 'a';\n");
  await write(repository, 'b.ts', "export const value = 'b';\n");
  await write(repository, 'unrelated.ts', 'export const unrelated = true;\n');
  const config = (target) =>
    JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@data': [target] } } });
  await write(repository, 'tsconfig.json', config('./a.ts'));

  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const file = (name) => state.snapshot.files.find((item) => item.path === name);
  const app = file('app.ts');
  const a = file('a.ts');
  const unrelated = file('unrelated.ts');
  assert.equal(state.snapshot.edges.find((edge) => edge.sourceId === app.id).targetId, a.id);
  state = await workspace.submitAnalysis(
    update(state, {
      roles: [role(app.id, 'Application role', app), role(unrelated.id, 'Unrelated role', unrelated)],
      relationships: [relationship('relationship:resolved-data', app.id, a.id, app)],
    })
  );
  const savedFilename = path.join(state.workspace, 'analysis.json');
  const saved = JSON.parse(await readFile(savedFilename, 'utf8'));
  for (const record of [...saved.agentAnalysis.roles, ...saved.agentAnalysis.relationships]) {
    delete record.structuralDependencies;
    delete record.snapshotRevision;
  }
  await writeFile(savedFilename, JSON.stringify(saved));

  await write(repository, 'tsconfig.json', config('./b.ts'));
  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  const b = file('b.ts');
  assert.equal(state.snapshot.edges.find((edge) => edge.sourceId === app.id).targetId, b.id);
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === app.id).stale, true);
  assert.equal(state.agentAnalysis.relationships[0].stale, true);
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === unrelated.id).stale, false);

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === app.id).stale, true);
  state = await workspace.submitAnalysis(
    update(state, {
      roles: [role(app.id, 'Application role', app)],
      relationships: [relationship('relationship:resolved-data', app.id, b.id, app)],
    })
  );
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === app.id).stale, false);
  assert.equal(state.agentAnalysis.relationships[0].stale, false);
  assert.ok(state.agentAnalysis.roles.find((record) => record.nodeId === app.id).structuralDependencies);
  assert.equal(
    state.agentAnalysis.roles.find((record) => record.nodeId === app.id).snapshotRevision,
    state.snapshot.revision
  );
});

test('aggregate endpoint membership additions stale repository, package, component, and directory records', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-membership-freshness-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await write(repository, 'package.json', JSON.stringify({ name: 'membership-fixture' }));
  await write(repository, 'src/feature/one.js', 'export const one = 1;\n');
  const workspaceBase = path.join(temporary, 'workspace');
  let workspace = createWorkspace(workspaceBase);
  let state = await workspace.scan(repository);
  const one = state.snapshot.files.find((file) => file.path === 'src/feature/one.js');
  const pkg = state.snapshot.packages.find((item) => item.path === '.');
  const component = state.snapshot.components.find((item) => item.path === 'src/feature');
  const directoryId = `directory:${encodeURIComponent('src/feature')}`;
  const aggregateIds = ['repository', pkg.id, component.id, directoryId];
  state = await workspace.submitAnalysis(
    update(state, {
      groups: [
        {
          id: 'group:explicit-feature',
          title: 'Explicit feature',
          parentId: 'repository',
          fileIds: [one.id],
          evidence: evidence(one),
        },
      ],
      roles: [
        ...aggregateIds.map((id) => role(id, `Role for ${id}`, one)),
        role(one.id, 'File role', one),
        role('group:explicit-feature', 'Explicit group role', one),
      ],
      relationships: [relationship('relationship:aggregate-members', pkg.id, component.id, one)],
    })
  );

  await write(repository, 'src/feature/two.js', 'export const two = 2;\n');
  state = await workspace.refresh();
  for (const id of aggregateIds) {
    assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === id).stale, true, id);
  }
  assert.equal(state.agentAnalysis.relationships[0].stale, true);
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === one.id).stale, false);
  assert.equal(
    state.agentAnalysis.roles.find((record) => record.nodeId === 'group:explicit-feature').stale,
    false
  );

  workspace = createWorkspace(workspaceBase);
  await workspace.initialize(repository);
  state = workspace.state();
  for (const id of aggregateIds) {
    assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === id).stale, true, id);
  }
  state = await workspace.submitAnalysis(
    update(state, {
      roles: aggregateIds.map((id) => role(id, `Role for ${id}`, one)),
      relationships: [relationship('relationship:aggregate-members', pkg.id, component.id, one)],
    })
  );
  for (const id of aggregateIds) {
    assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === id).stale, false, id);
  }

  await rm(path.join(repository, 'src', 'feature', 'two.js'));
  state = await workspace.refresh();
  for (const id of aggregateIds) {
    assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === id).stale, true, id);
  }
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === one.id).stale, false);
});

test('public export resolution changes stale the importing role and semantic import relationship', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-export-freshness-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await write(repository, 'pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n');
  await write(repository, 'package.json', JSON.stringify({ name: 'fixture', private: true }));
  const coreManifest = (target, includeUnused = false) =>
    JSON.stringify({
      name: '@acme/core',
      exports: { './value': target, ...(includeUnused ? { './unused': './src/b.ts' } : {}) },
    });
  await write(repository, 'packages/core/package.json', coreManifest('./src/a.ts'));
  await write(repository, 'packages/core/src/a.ts', "export const value = 'a';\n");
  await write(repository, 'packages/core/src/b.ts', "export const value = 'b';\n");
  await write(
    repository,
    'apps/api/package.json',
    JSON.stringify({ name: '@acme/api', dependencies: { '@acme/core': 'workspace:*' } })
  );
  await write(
    repository,
    'apps/api/src/app.ts',
    "import { value } from '@acme/core/value'; export { value };\n"
  );
  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  const app = state.snapshot.files.find((file) => file.path === 'apps/api/src/app.ts');
  const a = state.snapshot.files.find((file) => file.path === 'packages/core/src/a.ts');
  assert.equal(state.snapshot.edges.find((edge) => edge.sourceId === app.id).targetId, a.id);
  state = await workspace.submitAnalysis(
    update(state, {
      roles: [role(app.id, 'API application role', app)],
      relationships: [relationship('relationship:public-export', app.id, a.id, app)],
    })
  );
  await write(repository, 'packages/core/package.json', coreManifest('./src/a.ts', true));
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.roles[0].stale, false);
  assert.equal(state.agentAnalysis.relationships[0].stale, false);

  await write(repository, 'packages/core/package.json', coreManifest('./src/b.ts', true));
  state = await workspace.refresh();
  const b = state.snapshot.files.find((file) => file.path === 'packages/core/src/b.ts');
  assert.equal(state.snapshot.edges.find((edge) => edge.sourceId === app.id).targetId, b.id);
  assert.equal(state.agentAnalysis.roles[0].stale, true);
  assert.equal(state.agentAnalysis.relationships[0].stale, true);
});
