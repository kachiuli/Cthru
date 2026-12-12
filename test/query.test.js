import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';

const count = 520;

async function post(url, endpoint, body) {
  const response = await fetch(`${url}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert.equal(response.status, 200, value.error);
  return value;
}

test('bounded queries page real later files, symbols, edges, findings, and large semantic groups', async (t) => {
  // Arrange two 500-file directories joined by a chain so every paged collection has later results.
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-query-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  const firstDirectory = path.join(repository, 'src', 'a');
  const secondDirectory = path.join(repository, 'src', 'b');
  await mkdir(firstDirectory, { recursive: true });
  await mkdir(secondDirectory, { recursive: true });
  const filename = (index) => `${String(index).padStart(4, '0')}-${'x'.repeat(108)}.js`;
  await Promise.all(
    Array.from({ length: count }, (_, index) => {
      const bucket = index < count / 2 ? 'a' : 'b';
      const directory = bucket === 'a' ? firstDirectory : secondDirectory;
      let dependency = '';
      if (index + 1 < count) {
        const targetBucket = index + 1 < count / 2 ? 'a' : 'b';
        const prefix = targetBucket === bucket ? './' : '../b/';
        dependency = `import ${JSON.stringify(prefix + filename(index + 1))}; `;
      }
      return writeFile(
        path.join(directory, filename(index)),
        `${dependency}export function item${index}() { return ${index}; }\n`
      );
    })
  );

  const workspace = createWorkspace(path.join(temporary, 'workspace'));
  let state = await workspace.scan(repository);
  assert.equal(state.snapshot.files.length, count);
  assert.equal(state.snapshot.edges.length, count - 1);
  const ruleRaw = `id: bounded-imports
title: Bounded import findings
requirement: Fixture files must not import other fixture files.
categories: [Static analysis]
scope:
  include: [src/**]
rationale: The fixture needs enough findings to verify later pages.
check:
  kind: forbid-import
  targets: [src/**]
`;
  state = await workspace.saveRule(ruleRaw, null, null, state.stateRevision);
  const allFileIds = state.snapshot.files.map((file) => file.id);
  const firstFile = state.snapshot.files[0];
  const update = {
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    groups: [
      {
        id: 'group:large-fixture',
        title: 'Large fixture',
        parentId: 'repository',
        fileIds: allFileIds,
        evidence: [{ fileId: firstFile.id, startLine: 1, endLine: 1 }],
      },
    ],
    assessments: [
      {
        ruleId: 'bounded-imports',
        fileIds: allFileIds,
        assessment: 'not-evaluated',
        reasoning: 'This record exists to verify a bounded large-scope request.',
        uncertainty: '',
        evidence: [],
      },
    ],
  };
  assert.ok(Buffer.byteLength(JSON.stringify(update)) > 128 * 1024);

  // Phase 1: publish a large semantic group through the compact mutation response.
  const server = createApp(workspace);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const guard = { root: state.snapshot.root, revision: state.snapshot.revision };
  const submitted = await post(url, 'analysis', { ...guard, update, compactResponse: true });
  assert.equal(submitted.analysis.groups, 1);
  assert.equal(submitted.files, count);
  state = workspace.state();
  const directoryId = `directory:${encodeURIComponent('src/a')}`;
  const directoryUpdate = {
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    roles: [
      {
        nodeId: directoryId,
        title: 'First fixture directory',
        responsibility: 'Contains the first fixture half.',
        basis: 'inferred',
        evidence: [{ fileId: firstFile.id, startLine: 1, endLine: 1 }],
      },
    ],
    relationships: [
      {
        id: 'relationship:directory-boundary',
        sourceId: directoryId,
        targetId: state.snapshot.files.at(-1).id,
        type: 'import',
        description: 'The first directory reaches the second directory.',
        basis: 'inferred',
        evidence: [{ fileId: firstFile.id, startLine: 1, endLine: 1 }],
      },
    ],
  };
  await post(url, 'analysis', { ...guard, update: directoryUpdate, compactResponse: true });
  assert.equal(workspace.state().agentAnalysis.roles.at(-1).stale, false);

  // Phase 2: page independently through files, symbols, edges and deterministic findings.
  const query = (collection, request = {}) => post(url, 'query', { ...guard, collection, ...request });
  const files = await query('files', { offset: 500, limit: 10 });
  assert.equal(files.total, count);
  assert.equal(files.returned, 10);
  assert.equal(files.nextOffset, 510);
  assert.match(files.items[0].path, /0500-/);
  assert.ok(files.items[0].analysisStatus);

  const symbols = await query('symbols', { offset: 500, limit: 10 });
  assert.equal(symbols.total, count);
  assert.match(symbols.items[0].name, /item500/);
  const edges = await query('edges', { offset: 500, limit: 10 });
  assert.equal(edges.total, count - 1);
  assert.equal(edges.returned, 10);
  assert.ok(Object.hasOwn(edges.items[0], 'resolutionKind'));
  const findings = await query('findings', { ruleId: 'bounded-imports', offset: 500, limit: 10 });
  assert.equal(findings.total, count - 1);
  assert.equal(findings.returned, 10);

  // Phase 3: directory selection limits totals before pagination rather than dropping later members.
  const selected = await query('files', {
    selection: { kind: 'directory', id: directoryId },
    offset: 250,
    limit: 10,
  });
  assert.equal(selected.total, count / 2);
  assert.equal(selected.returned, 10);
  const intersected = await query('findings', {
    selection: { kind: 'directory', id: directoryId },
    ruleId: 'bounded-imports',
    offset: 250,
    limit: 20,
  });
  assert.equal(intersected.total, count / 2);
  assert.equal(intersected.returned, 10);

  // Phase 4: bounded context reports complete totals for every continuation collection.
  const context = await post(url, 'context', {
    ...guard,
    selection: { kind: 'auto', id: 'group:large-fixture' },
  });
  assert.equal(context.selection.fileCount, count);
  assert.equal(context.pages.files.total, count);
  assert.equal(context.pages.symbols.total, count);
  assert.equal(context.pages.edges.total, count - 1);
  assert.equal(context.pages.ruleFindings.total, count - 1);

  // Phase 5: adding one directory member makes only dependent records stale and keeps them pageable.
  await writeFile(path.join(firstDirectory, 'new-member.js'), 'export const added = true;\n');
  state = await workspace.refresh();
  assert.equal(state.agentAnalysis.roles.find((record) => record.nodeId === directoryId).stale, true);
  assert.equal(
    state.agentAnalysis.relationships.find((record) => record.id === 'relationship:directory-boundary').stale,
    true
  );
  const stalePage = await post(url, 'query', {
    root: state.snapshot.root,
    revision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    collection: 'analysis',
    stale: true,
    offset: 1,
    limit: 1,
  });
  assert.ok(stalePage.total >= 2);
  assert.equal(stalePage.returned, 1);
  assert.equal(stalePage.nextOffset, stalePage.total > 2 ? 2 : null);
  assert.equal(stalePage.items[0].stale, true);
  assert.ok(stalePage.items[0].staleReason);
});
