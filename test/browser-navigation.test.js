import assert from 'node:assert/strict';
import test from 'node:test';

import { buildIndex, prefersSemanticMode } from '../src/web/items.js';
import { renderLens } from '../src/web/lenses.js';

const snapshot = {
  name: 'navigation',
  packages: [],
  components: [{ id: 'component:src', name: 'src', path: 'src', fileIds: ['file:code'] }],
  files: [
    { id: 'file:code', path: 'src/feature.js', componentId: 'component:src', supported: true,
      language: 'javascript', symbols: [], exports: [] },
    { id: 'file:guide', path: 'docs/architecture.md', componentId: 'component:docs', supported: false,
      language: 'markdown', symbols: [], exports: [] },
  ],
  edges: [],
};
const analysis = {
  groups: [{ id: 'group:feature', title: 'Feature', parentId: 'repository', fileIds: ['file:code'],
    evidence: [{ fileId: 'file:guide', startLine: 4, endLine: 8 }], stale: false }],
  roles: [],
  relationships: [{ id: 'relationship:feature-api', sourceId: 'group:feature', targetId: 'file:code',
    type: 'api', operation: 'GET /feature', description: 'Reads the feature', basis: 'documented',
    inputs: [], outputs: [], effects: [], errors: [], evidence: [], stale: false }],
  assessments: [],
};

test('semantic groups and relationships select the semantic architecture mode', () => {
  const idx = buildIndex(snapshot, analysis);
  assert.equal(prefersSemanticMode(idx.get('group', 'group:feature'), idx), true);
  assert.equal(prefersSemanticMode(idx.get('relationship', 'relationship:feature-api'), idx), true);
  assert.equal(prefersSemanticMode(idx.get('file', 'file:code'), idx), false);
});

test('Prose lens carries a relevant group citation into a member-file selection', () => {
  const idx = buildIndex(snapshot, analysis);
  const html = renderLens(
    { snapshot, agentAnalysis: analysis, rules: [] },
    'Prose',
    idx.get('file', 'file:code'),
    idx,
    {}
  );
  assert.match(html, /docs\/architecture\.md:4/);
  assert.match(html, /Feature/);
});
