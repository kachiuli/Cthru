import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWorkspace } from '../src/server/workspace.js';
import { reviewMarkdown } from '../src/change-review-text.js';
import { createApp } from '../src/server/http.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

async function createCheckout(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cthru-change-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'subject'),
    base = path.join(dir, 'workspace');
  await cp(new URL('../examples/checkout/subject/', import.meta.url), repo, { recursive: true });
  const ws = createWorkspace(base);
  await ws.scan(repo);
  return { repo, base, ws };
}
const action = (ws, fields) => ws.reviewAction({ ...ws.metadata(), ...fields });

test('the CLI and viewer share a marked baseline, versioned answers and an exportable report', async (t) => {
  const { ws, base, repo } = await createCheckout(t);
  const server = createApp(ws);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port,
    url = 'http://127.0.0.1:' + port;
  const args = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const cli = async (...command) =>
    (
      await promisify(execFile)(process.execPath, [args, ...command], {
        env: { ...process.env, CTHRU_PORT: String(port), CTHRU_WORKSPACE: base },
        windowsHide: true,
      })
    ).stdout;
  await cli('mark-reviewed');
  const report = JSON.parse(await cli('review', '--selection', 'file:storage%2Fstorage.js'));
  const { root, revision, stateRevision } = {
    root: repo,
    revision: report.snapshotRevision,
    stateRevision: report.stateRevision,
  };
  const direct = await fetch(url + '/api/change-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ root, revision, stateRevision, selectionId: report.selection.id }),
  });
  assert.deepEqual(await direct.json(), report);
  assert.match(await cli('review', '--markdown'), /## Source dependencies/);
  const input = path.join(base, 'action.json');
  await writeFile(
    input,
    JSON.stringify({
      action: 'ask',
      selectionId: report.selection.id,
      question: 'Which operation retrieves receipts?',
      repositoryId: report.repositoryId,
      snapshotRevision: report.snapshotRevision,
      stateRevision,
    })
  );
  const saved = JSON.parse(await cli('review-save', input));
  assert.ok(saved.requestId);
  assert.match(
    JSON.parse(
      await cli(
        'viewer',
        '--view',
        'review',
        '--selection',
        report.selection.id,
        '--request',
        saved.requestId
      )
    ).viewerUrl,
    /view=review&request=/
  );
  await assert.rejects(cli('review-save', input), (e) => e.code === 3);
});

test('operation impact stays specific and baseline compares a selective order redirect across reopening', async (t) => {
  const { ws, repo, base } = await createCheckout(t);
  const storage = ws.state().snapshot.files.find((f) => f.path === 'storage/storage.js');
  const submit = storage.symbols.find((s) => s.name === 'submitOrder');
  const review = await ws.changeReview({ selectionId: submit.id, depth: 2 });
  assert.equal(review.sections.dependencies.items.filter((r) => r.level === 1).length, 1);
  assert.match(review.sections.dependencies.items[0].title, /submitOrder/);
  assert.match(review.sections.dependencies.items[1].reason, /unconfirmed/);
  const edgeId = review.sections.dependencies.items[0].id;
  assert.deepEqual(
    (await ws.changeReview({ selectionId: edgeId })).sections.dependencies.items.map((r) => r.id),
    [edgeId]
  );
  assert.equal(review.baseline, null);
  await action(ws, { action: 'mark-reviewed' });
  assert.equal(ws.state().reviewMemory, undefined, 'keep baseline out of the opening browser payload');
  const checkoutFile = path.join(repo, 'checkout', 'checkout.js'),
    original = await readFile(checkoutFile, 'utf8');
  await mkdir(path.join(repo, 'services'));
  await writeFile(
    path.join(repo, 'services', 'order-service.js'),
    "export {submitOrder} from '../storage/storage.js';\n"
  );
  await writeFile(
    checkoutFile,
    original.replace(
      "import { submitOrder } from '../storage/storage.js';",
      "import { submitOrder } from '../services/order-service.js';"
    )
  );
  await ws.refresh();
  const reopened = createWorkspace(base);
  await reopened.initialize(repo);
  const changed = await reopened.changeReview({});
  const delta = changed.sections.changes.items.filter((r) => r.kind === 'dependency');
  assert.ok(
    delta.some(
      (r) =>
        r.status === 'changed' &&
        /submitOrder/.test(r.title) &&
        r.detail.includes('services/order-service.js')
    )
  );
  assert.ok(!delta.some((r) => r.title.includes('readReceipt')));
  const unchanged = reopened
    .state()
    .snapshot.edges.find((edge) => edge.bindings.some((binding) => binding.name === 'readReceipt'));
  const receiptReview = await reopened.changeReview({ selectionId: unchanged.id });
  assert.equal(
    receiptReview.sections.changes.items.filter((r) => r.kind === 'dependency').length,
    0,
    'a changed sibling import is not attributed to the preserved receipt operation'
  );
  assert.ok(!reviewMarkdown(changed).includes('return submitOrder('));
  const scoped = await reopened.changeReview({ selectionId: 'file:checkout%2Fcheckout.js', excerpts: true });
  assert.ok(scoped.excerpts.some((r) => r.text?.includes('import')));
  await action(reopened, { action: 'mark-reviewed' });
  await writeFile(checkoutFile, original);
  await reopened.refresh();
  const drift = await reopened.changeReview({});
  assert.match(
    drift.sections.changes.items.find((r) => r.kind === 'dependency').detail,
    /order-service.js became checkout\/checkout.js → storage\/storage.js/
  );
  await reopened.scan(repo, { scope: ['storage/**'] });
  const limited = await reopened.changeReview({});
  assert.ok(limited.baseline.settingsChanged);
  assert.ok(limited.sections.changes.items.some((r) => r.status === 'unknown' && r.kind === 'dependency'));
});

test('a named workflow, investigation reply and human review track their source across sessions', async (t) => {
  const { ws, repo, base } = await createCheckout(t);
  const state = ws.state(),
    snap = state.snapshot;
  const checkout = snap.files.find((f) => f.path === 'checkout/checkout.js'),
    storage = snap.files.find((f) => f.path === 'storage/storage.js');
  const id = 'relationship:receipt',
    source = checkout.symbols.find((s) => s.name === 'receipt'),
    target = storage.symbols.find((s) => s.name === 'readReceipt');
  const pins = () => ({ schemaVersion: 1, ...ws.metadata() });
  const existing = await action(ws, {
    action: 'ask',
    selectionId: source.id,
    question: 'Where are receipts retrieved?',
  });
  const record = {
    id,
    type: 'call',
    operation: 'readReceipt',
    sourceId: source.id,
    targetId: target.id,
    description: 'Checkout obtains the receipt from Storage.',
    evidence: [{ fileId: checkout.id, startLine: source.startLine, endLine: source.endLine }],
    basis: 'inferred',
  };
  const assertionRef = {
    fileId: snap.files.find((f) => f.path === 'check.mjs').id,
    startLine: 6,
    endLine: 6,
  };
  const evidenceLink = {
    id: 'evidence:receipt',
    kind: 'test-assertion',
    nodeId: source.id,
    title: 'Reads the stored order',
    description: 'The assertion checks the receipt for order A.',
    testCase: 'retrieve receipt',
    assertionRef,
    implementationRef: record.evidence[0],
    evidence: [assertionRef, ...record.evidence],
  };
  await ws.submitAnalysis({
    ...pins(),
    evidenceLinks: [evidenceLink],
    relationships: [record],
    roles: [
      {
        nodeId: source.id,
        title: 'Return the saved receipt',
        responsibility: 'Retrieve this order’s receipt from Storage.',
        basis: 'inferred',
        evidence: record.evidence,
      },
    ],
  });
  const roleId = 'role:' + source.id;
  assert.equal((await ws.changeReview({ selectionId: source.id })).sections.tests.items[0].outcomeCount, 0);
  await ws.importVerification({
    ...pins(),
    id: 'verification:receipt',
    command: 'fixture test results',
    status: 'passed',
    scope: { nodeId: 'repository' },
    testCases: [
      {
        id: 'case:receipt',
        title: 'retrieve receipt',
        fileId: assertionRef.fileId,
        evidenceLinkId: evidenceLink.id,
        status: 'passed',
      },
    ],
  });
  await action(ws, {
    action: 'endorse',
    id: roleId,
    reviewer: 'Maintainer',
    reason: 'Checked the return path.',
    decision: 'endorsed',
  });
  await action(ws, { action: 'mark-reviewed' });
  await action(ws, {
    action: 'answer',
    id: existing.requestId,
    outcome: 'supported',
    answer: 'Checkout calls the Storage reader.',
    recordIds: [id],
  });
  await action(ws, {
    action: 'save-workflow',
    title: 'Retrieve receipt',
    steps: [id],
    gaps: ['No runtime observation recorded.'],
  });
  await action(ws, {
    action: 'endorse',
    id,
    reviewer: 'Maintainer',
    reason: 'Read the implementation',
    decision: 'endorsed',
  });
  await assert.rejects(action(ws, { action: 'ask', stateRevision: 'obsolete' }), /current change review/);
  const reopened = createWorkspace(base);
  await reopened.initialize(repo);
  const report = await reopened.changeReview({ selectionId: source.id });
  assert.equal(report.sections.workflows.items[0].steps[0].status, 'current');
  assert.equal(report.sections.requests.items[0].outcome, 'supported');
  assert.equal(
    (await reopened.changeReview({ selectionId: checkout.id })).sections.requests.items[0].id,
    existing.requestId
  );
  assert.equal(report.sections.interpretations.items.find((r) => r.id === roleId).locateId, source.id);
  assert.equal(report.sections.endorsements.items[0].status, 'current');
  assert.equal(report.sections.tests.items[0].outcomes[0].status, 'passed');
  assert.equal(report.sections.tests.items[0].outcomes[0].stale, false);
  assert.match(reviewMarkdown(report), /retrieve receipt — passed/);
  assert.match(reviewMarkdown(report), /No runtime observation/);
  const f = path.join(repo, 'checkout', 'checkout.js');
  await writeFile(f, (await readFile(f, 'utf8')).replace('return readReceipt(id);', 'return null;'));
  await reopened.refresh();
  const latest = await reopened.changeReview({});
  assert.ok(latest.sections.changes.items.some((row) => row.id === roleId && row.status === 'needs review'));
  assert.equal(latest.sections.endorsements.items.find((r) => r.id === roleId).status, 'needs review');
  assert.equal(latest.sections.workflows.items[0].steps[0].status, 'needs review');
  assert.equal(latest.sections.endorsements.items[0].status, 'needs review');
  await assert.rejects(
    action(reopened, { action: 'endorse', id, reviewer: 'x', reason: 'x', decision: 'endorsed' }),
    /Refresh/
  );
});
