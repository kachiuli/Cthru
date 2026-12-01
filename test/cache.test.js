import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkspace } from '../src/server/workspace.js';

test('cached interpretations survive unrelated edits, become stale after supporting changes, and survive failed regeneration', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cthru-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'fixture');
  await mkdir(root);
  await writeFile(
    path.join(root, 'room.js'),
    "import { saved } from './storage.js';\nexport function loadRoom() { return saved; }\n"
  );
  await writeFile(path.join(root, 'storage.js'), 'export const saved = {};\n');
  await writeFile(path.join(root, 'notes.txt'), 'fixture notes');
  const w = createWorkspace(path.join(dir, 'analysis'));
  const state = await w.scan(root);
  const file = state.snapshot.files.find((f) => f.path === 'room.js');
  const selection = { kind: 'file', id: file.id };
  const cacheKey = JSON.stringify([selection.kind, selection.id]);
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'fixture-key-for-mocked-transport';
  t.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  });
  const result = {
    title: 'Load room',
    role: 'Reads the saved room.',
    basis: 'inferred',
    inputs: [],
    outputs: ['Saved room'],
    effects: [],
    dependencies: [],
    consumers: [],
    disagreements: [],
    references: [{ fileId: file.id, startLine: 1, endLine: 2 }],
    groups: [],
    relationships: [],
    ruleAssociations: [],
    evidence: [],
  };
  let fail = false;
  const transport = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      fail
        ? { error: { message: 'fixture failure' } }
        : {
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }],
          },
      { status: fail ? 503 : 200 }
    )
  );
  const entry = await w.explain(selection);
  await writeFile(path.join(root, 'notes.txt'), 'unrelated update');
  let next = await w.refresh();
  assert.equal(next.explanations[cacheKey].stale, false);
  assert.equal((await w.explain(selection)).generatedAt, entry.generatedAt);
  assert.equal(transport.mock.callCount(), 1);
  await writeFile(path.join(root, 'storage.js'), 'export const saved = { room: 1 };\n');
  next = await w.refresh();
  assert.equal(next.explanations[cacheKey].stale, true);
  await w.explain(selection);
  await w.saveRule(
    'id: rooms\ntitle: Room state\nrequirement: Keep saved rooms recoverable.\ncategories: [Codebase]\ninclude: [room.js]\nrationale: Support returning users.\n',
    null,
    null
  );
  assert.equal(w.state().explanations[cacheKey].stale, true);
  fail = true;
  await assert.rejects(() => w.explain(selection), /provider|OpenAI/i);
  const reopened = createWorkspace(path.join(dir, 'analysis'));
  await reopened.initialize();
  assert.equal(reopened.state().explanations[cacheKey].result.title, 'Load room');
  assert.equal(reopened.state().explanations[cacheKey].stale, true);
  assert.equal(reopened.state().investigations[cacheKey].status, 'failed');
});
