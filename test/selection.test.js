import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFilesForNode,
  evidenceLinkRelevant,
  recordRelevantToSelection,
  selectionFiles,
} from '../src/selection.js';

const snapshot = {
  files: [
    {
      id: 'file:client',
      path: 'src/client.js',
      symbols: [
        { id: 'symbol:load', startLine: 2, endLine: 5 },
        { id: 'symbol:sibling', startLine: 7, endLine: 9 },
      ],
    },
    { id: 'file:handler', path: 'src/server/handler.js', symbols: [] },
    { id: 'file:docs', path: 'docs/architecture.md', symbols: [] },
  ],
  components: [{ id: 'component:src', fileIds: ['file:client', 'file:handler'] }],
  packages: [],
  edges: [
    { id: 'edge:client-handler', sourceId: 'file:client', targetId: 'file:handler' },
  ],
};

const analysis = {
  groups: [{ id: 'group:feature', fileIds: ['file:client', 'file:handler'] }],
  relationships: [
    {
      id: 'relationship:http',
      sourceId: 'symbol:load',
      targetId: 'directory:src%2Fserver',
      evidence: [{ fileId: 'file:docs', startLine: 1, endLine: 3 }],
    },
    {
      id: 'relationship:other',
      sourceId: 'symbol:sibling',
      targetId: 'file:handler',
      evidence: [{ fileId: 'file:client', startLine: 7, endLine: 9 }],
    },
    { id: 'relationship:cycle-a', sourceId: 'relationship:cycle-b', targetId: 'file:client' },
    {
      id: 'relationship:cycle-b',
      sourceId: 'relationship:cycle-a',
      targetId: 'directory:src%2Fserver',
    },
  ],
};

test('node-to-file resolution follows directory and relationship endpoints without cycling', () => {
  const filesForNode = createFilesForNode(snapshot, analysis);
  assert.deepEqual(filesForNode('directory:src%2Fserver'), ['file:handler']);
  assert.deepEqual(new Set(filesForNode('relationship:http')), new Set(['file:client', 'file:handler']));
  assert.deepEqual(
    new Set(filesForNode('relationship:cycle-a')),
    new Set(['file:client', 'file:handler'])
  );
});

test('selection separates governed subjects from cited context', () => {
  const filesForNode = createFilesForNode(snapshot, analysis);
  const selected = selectionFiles(
    { kind: 'relationship', id: 'relationship:http' },
    filesForNode,
    snapshot,
    analysis
  );
  assert.deepEqual(new Set(selected.subjectFileIds), new Set(['file:client', 'file:handler']));
  assert.deepEqual(
    new Set(selected.contextFileIds),
    new Set(['file:client', 'file:handler', 'file:docs'])
  );
});

test('symbol relevance is exact and aggregate connections admit only member relationships', () => {
  const filesForNode = createFilesForNode(snapshot, analysis);
  const symbolSelection = {
    kind: 'symbol',
    id: 'symbol:load',
    symbol: snapshot.files[0].symbols[0],
    fileIds: ['file:client'],
  };
  const selectedFiles = new Set(['file:client']);
  assert.equal(
    recordRelevantToSelection({ nodeId: 'symbol:load' }, symbolSelection, selectedFiles, filesForNode),
    true
  );
  assert.equal(
    recordRelevantToSelection(
      { nodeId: 'symbol:sibling' },
      symbolSelection,
      selectedFiles,
      filesForNode
    ),
    false
  );
  assert.equal(
    recordRelevantToSelection(
      {
        id: 'relationship:line-overlap',
        sourceId: 'file:handler',
        targetId: 'file:docs',
        evidence: [{ fileId: 'file:client', startLine: 4, endLine: 4 }],
      },
      symbolSelection,
      selectedFiles,
      filesForNode
    ),
    true
  );
  assert.equal(
    recordRelevantToSelection(
      analysis.relationships.find((record) => record.id === 'relationship:other'),
      symbolSelection,
      selectedFiles,
      filesForNode
    ),
    false
  );

  const connection = {
    kind: 'connection',
    id: 'connection:client-handler',
    record: {
      members: ['relationship:http'],
      source: 'file:client',
      target: 'file:handler',
    },
  };
  assert.equal(
    recordRelevantToSelection(analysis.relationships[0], connection, selectedFiles, filesForNode),
    true
  );
  assert.equal(
    recordRelevantToSelection(analysis.relationships[1], connection, selectedFiles, filesForNode),
    false
  );
  assert.equal(
    recordRelevantToSelection(
      { nodeId: 'file:client' },
      connection,
      selectedFiles,
      filesForNode
    ),
    true
  );
  assert.equal(
    recordRelevantToSelection(
      { nodeId: 'symbol:removed', stale: true },
      { kind: 'repository', id: 'repository' },
      new Set(snapshot.files.map((file) => file.id)),
      filesForNode
    ),
    true
  );
});

test('evidence links follow their attached subject, not merely cited or endpoint files', () => {
  const filesForNode = createFilesForNode(snapshot, analysis);
  const selectedFiles = new Set(['file:client', 'file:handler']);
  const connection = {
    kind: 'connection',
    id: 'connection:client-handler',
    record: { members: ['relationship:http'], source: 'file:client', target: 'file:handler' },
  };
  assert.equal(
    evidenceLinkRelevant(
      { nodeId: 'relationship:http', evidence: [{ fileId: 'file:docs' }] },
      connection,
      selectedFiles,
      filesForNode
    ),
    true
  );
  assert.equal(
    evidenceLinkRelevant(
      { nodeId: 'symbol:sibling', evidence: [{ fileId: 'file:handler' }] },
      connection,
      selectedFiles,
      filesForNode
    ),
    false
  );
  assert.equal(
    evidenceLinkRelevant(
      { nodeId: 'symbol:sibling', evidence: [{ fileId: 'file:docs' }] },
      { kind: 'symbol', id: 'symbol:load' },
      new Set(['file:client']),
      filesForNode
    ),
    false
  );
  assert.equal(
    evidenceLinkRelevant(
      { nodeId: 'symbol:sibling', evidence: [{ fileId: 'file:docs' }] },
      { kind: 'file', id: 'file:client' },
      new Set(['file:client']),
      filesForNode
    ),
    true
  );
});
