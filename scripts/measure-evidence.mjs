// Reproduce the review's fully loaded Verification lens, independent of Chrome.
import assert from 'node:assert/strict';
import { buildIndex } from '../src/web/items.js';
import { renderLens } from '../src/web/lenses.js';

const files = Array.from({ length: 4000 }, (_, i) => ({
  id: 'file:' + i, path: 'lib/' + i + '.js', symbols: [], exports: [],
  supported: true, analysisStatus: 'parsed',
}));
const snapshot = { name: 'review', revision: 'now', files, components: [], packages: [], edges: [] };
const agentAnalysis = { groups: [], relationships: [], roles: [], assessments: [], evidenceLinks: [] };
const idx = buildIndex(snapshot, agentAnalysis);
const testCases = Array.from({ length: 200 }, (_, i) => ({
  id: 'case:order-' + i, title: i === 199 ? 'receipts are retrieved by ID' : 'order ' + i,
  fileId: files.at(-1).id, status: i === 199 ? 'failed' : 'passed', startLine: i + 1, endLine: i + 1,
}));
const verificationRuns = Array.from({ length: 40 }, (_, i) => ({
  id: 'verification:unit-' + i, command: 'node --test', snapshotRevision: 'now',
  scope: { kind: 'repository', fileIds: [], ruleIds: [] }, status: 'failed', testCases,
}));
const view = { snapshot, agentAnalysis, verificationRuns, rules: [] };
const render = () => renderLens(view, 'Verification', null, idx, { filter: 'receipts' });
const html = render();
const rows = html.match(/<article><header>/g)?.length ?? 0;
assert.equal(rows, 40, 'One matching case per run');
assert.doesNotMatch(html, /<strong>order [0-9]+<\/strong>/);
const samples = Array.from({ length: 7 }, () => {
  const start = performance.now();
  render();
  return performance.now() - start;
});
console.log({ rows, bytes: Buffer.byteLength(html), medianMs: +samples.sort((a,b) => a-b)[3].toFixed(2) });
