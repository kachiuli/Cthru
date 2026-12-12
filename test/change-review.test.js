import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWorkspace } from '../src/server/workspace.js';
import { reviewMarkdown } from '../src/change-review-text.js';
import { createApp } from '../src/server/http.js';
import { reviewNotes } from '../src/server/review-memory.js';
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

test('review follows individual operations across shared, split and redirected imports', async t => {
  const { ws, repo } = await createCheckout(t);
  const file = path.join(repo, 'checkout/checkout.js');
  const split = await readFile(file, 'utf8');
  await writeFile(file, split.replace(/^import .*\r?\nimport .*\r?\n/,
    "import { submitOrder, readReceipt } from '../storage/storage.js';\n"));
  await ws.refresh();
  await action(ws, { action: 'mark-reviewed' });
  const receipt = ws.state().snapshot.files.flatMap(f => f.symbols).find(s => s.name === 'readReceipt');
  const differences = async selectionId => (await ws.changeReview({ selectionId })).sections.changes.items
    .filter(row => row.kind === 'dependency');
  await writeFile(file, split);
  await ws.refresh();
  assert.deepEqual(await differences('repository'), []);
  await writeFile(path.join(repo, 'service.js'), 'export function submitOrder() {}');
  await writeFile(file, split.replace('../storage/storage.js', '../service.js'));
  await ws.refresh();
  assert.deepEqual(await differences(receipt.id), []);
  assert.deepEqual((await differences('repository')).map(row => row.title), ['submitOrder · Runtime import']);
  await action(ws, { action: 'mark-reviewed' });
  await writeFile(file, split.replace(/^import .*\r?\nimport .*\r?\n/,
    "import { submitOrder, readReceipt } from '../storage/storage.js';\n"));
  await ws.refresh();
  assert.deepEqual(await differences(receipt.id), []);
});

test('a negative answer needs unresolved evidence, abandoned investigations remain recoverable', async t => {
  const { ws } = await createCheckout(t);
  const file = ws.state().snapshot.files.find(f => f.path === 'checkout/checkout.js');
  const role = { nodeId: file.id, basis: 'documented', title: 'Checkout', responsibility: 'Accept orders.',
    evidence: [{fileId: file.id, startLine: 1, endLine: 3}] };
  const submit = role => ws.submitAnalysis({schemaVersion: 1, ...ws.metadata(), roles: [role]});
  await submit(role);
  const {requestId} = await action(ws, {action:'ask', selectionId:file.id, question:'Is there another service?'});
  const input = {action:'answer', id:requestId, outcome:'no-supported-connection', answer:'No evidence here.',
    recordIds:['role:' + file.id]};
  await assert.rejects(action(ws,input), /unresolved/);
  await action(ws, {action:'archive-request', id:requestId});
  assert.equal((await ws.changeReview({})).sections.requests.total,0);
  assert.equal((await ws.changeReview({requestId})).sections.requests.items[0].archived,true);
  const replacement = await action(ws,{action:'ask',selectionId:'repository',question:'Which services exist?',supersedes:requestId});
  assert.equal((await ws.changeReview(replacement)).sections.requests.items[0].supersedes,requestId);
  await action(ws, {action:'restore-request', id:requestId});
  await submit({...role,basis:'unresolved',responsibility:'Inspected both imports. No other service was established.'});
  await action(ws,input);
});

test('unresolved analysis cannot establish a supported investigation answer', async t => {
  const { ws } = await createCheckout(t);
  const file = ws.state().snapshot.files.find(f => f.path === 'checkout/checkout.js');
  const roleId = 'role:' + file.id;
  await ws.submitAnalysis({ schemaVersion: 1, ...ws.metadata(), roles: [{
    nodeId: file.id,
    basis: 'unresolved',
    title: 'Checkout responsibility unclear',
    responsibility: 'The source was inspected, but ownership was not established.',
    evidence: [{ fileId: file.id, startLine: 1, endLine: 3 }],
  }] });
  const { requestId } = await action(ws, {
    action: 'ask', selectionId: file.id, question: 'Does Checkout own order submission?',
  });
  await assert.rejects(action(ws, {
    action: 'answer', id: requestId, outcome: 'supported',
    answer: 'Ownership is established.', recordIds: [roleId],
  }), /affirmative analysis/i);
  await action(ws, {
    action: 'answer', id: requestId, outcome: 'partial',
    answer: 'The cited source is current, but ownership remains unresolved.', recordIds: [roleId],
  });
  const report = await ws.changeReview({ requestId });
  const result = report.sections.requests.items[0].results[0];
  assert.equal(result.status, 'current');
  assert.equal(result.evidenceStatus, 'unresolved');
  assert.equal(result.basis, 'unresolved');
  assert.match(reviewMarkdown(report), /evidence unresolved · freshness current/i);
});

test('a saved supported answer is visibly reopened when only unresolved evidence remains', async t => {
  const { ws } = await createCheckout(t);
  const file = ws.state().snapshot.files.find(f => f.path === 'checkout/checkout.js');
  const roleId = 'role:' + file.id;
  const role = {
    nodeId: file.id, basis: 'inferred', title: 'Checkout', responsibility: 'Checkout owns order submission.',
    evidence: [{ fileId: file.id, startLine: 1, endLine: 3 }],
  };
  await ws.submitAnalysis({ schemaVersion: 1, ...ws.metadata(), roles: [role] });
  const { requestId } = await action(ws, {
    action: 'ask', selectionId: file.id, question: 'Does Checkout own order submission?',
  });
  await action(ws, {
    action: 'answer', id: requestId, outcome: 'supported',
    answer: 'Checkout owns order submission.', recordIds: [roleId],
  });
  await ws.submitAnalysis({ schemaVersion: 1, ...ws.metadata(), roles: [{
    ...role, basis: 'unresolved', responsibility: 'The source was inspected, but ownership is unresolved.',
  }] });
  const report = await ws.changeReview({ requestId });
  const saved = report.sections.requests.items[0];
  assert.equal(saved.outcome, 'supported', 'the historical answer is retained');
  assert.equal(saved.answerStatus, 'needs review');
  assert.equal(saved.results[0].evidenceStatus, 'unresolved');
  assert.match(reviewMarkdown(report), /supported.*Answer evidence needs review/i);
});

test('workflow steps need matching endpoints or a visible gap', async t => {
  const { ws } = await createCheckout(t);
  const [file,store] = ['checkout/checkout.js','storage/storage.js'].map(p=>ws.state().snapshot.files.find(f=>f.path===p));
  const relationships = ['order','receipt'].map((name,i)=>({
    id:'relationship:'+name, type:'call', sourceId:file.symbols[i].id, targetId:store.symbols[i].id,
    basis:'inferred',description:'Calls storage for '+name, evidence:[{fileId:file.id,startLine:1,endLine:8}]
  }));
  await ws.submitAnalysis({schemaVersion:1,...ws.metadata(),relationships});
  const input = {action:'save-workflow', steps:relationships.map(r=>r.id),title:'Order and receipt'};
  await assert.rejects(action(ws,input), /gap/);
  await action(ws,{...input,gaps:['The caller between these operations is unknown.']});
  assert.match((await ws.changeReview({})).sections.workflows.items[0].gaps.join(' '), /unknown/);
  await ws.submitAnalysis({schemaVersion:1,...ws.metadata(),
    relationships:[{...relationships[0], basis:'unresolved'}]});
  await assert.rejects(action(ws,{...input,steps:[relationships[0].id]}), /gap/);
});

test('review identifies type-only members separately from runtime bindings', async t => {
  const { ws,repo } = await createCheckout(t);
  await action(ws,{action:'mark-reviewed'});
  await writeFile(path.join(repo,'consumer.ts'),
    "import { type Receipt, readReceipt } from './storage/storage.js';\nexport const lookup = () => readReceipt();\n");
  await ws.refresh();
  const rows = (await ws.changeReview({})).sections.changes.items.filter(row=>row.kind==='dependency');
  assert.match(rows.find(row=>row.title.startsWith('Receipt')).title, /Type-only/);
  assert.match(rows.find(row=>row.title.startsWith('readReceipt')).title, /Runtime/);
});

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
  const hits = JSON.parse(await cli('search','readReceipt','--selection','directory:checkout'));
  assert.equal(hits.matches.length, 2);
  assert.ok(hits.matches.every(m=>m.path==='checkout/checkout.js'));
  assert.equal(hits.nextCursor,null);
  const all = JSON.parse(await cli('search','readReceipt'));
  assert.ok(all.matches.some(m=>m.path==='storage/storage.js'));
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
  assert.match(reviewMarkdown(limited), /3 excluded/);
  await action(reopened, { action: 'mark-reviewed' });
  await reopened.scan(repo, { scope: ['**'] });
  const widened = await reopened.changeReview({});
  assert.ok(widened.baseline.settingsChanged);
  assert.ok(widened.sections.changes.items.some((r) => r.kind === 'file' && r.status === 'unknown' &&
    /coverage changed/i.test(r.detail)));
  assert.ok(!widened.sections.changes.items.some((r) => r.status === 'added'),
    'newly observable files and dependencies are not presented as source additions');
});

test('default imports are attributed to the default export rather than a same-named local export', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cthru-default-consumer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'subject');
  await mkdir(repo);
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'default-consumer', type: 'module' }));
  await writeFile(path.join(repo, 'storage.js'), [
    'export default function loadData() { return 1; }',
    'export function localAlias() { return 2; }',
  ].join('\n'));
  await writeFile(path.join(repo, 'app.js'), [
    "import localAlias from './storage.js';",
    'export const value = localAlias();',
  ].join('\n'));
  const ws = createWorkspace(path.join(dir, 'workspace'));
  await ws.scan(repo);
  const storage = ws.state().snapshot.files.find(file => file.path === 'storage.js');
  const loadData = storage.symbols.find(symbol => symbol.name === 'loadData');
  const namedAlias = storage.symbols.find(symbol => symbol.name === 'localAlias');
  const defaultDependencies = (await ws.changeReview({ selectionId: loadData.id })).sections.dependencies.items;
  const namedDependencies = (await ws.changeReview({ selectionId: namedAlias.id })).sections.dependencies.items;
  assert.equal(defaultDependencies.filter(item => item.level === 1).length, 1);
  assert.match(defaultDependencies[0].title, /default as localAlias/);
  assert.equal(namedDependencies.filter(item => item.level === 1).length, 0);
});

test('symbol impact labels only its binding from a shared import statement', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cthru-shared-import-impact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'subject');
  await mkdir(repo);
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'shared-impact', type: 'module' }));
  await writeFile(path.join(repo, 'storage.js'), [
    'export function submitOrder(order) { return order; }',
    'export function readReceipt(id) { return id; }',
  ].join('\n'));
  await writeFile(path.join(repo, 'checkout.js'), [
    "import { submitOrder, readReceipt } from './storage.js';",
    'export const checkout = order => submitOrder(order);',
    'export const receipt = id => readReceipt(id);',
  ].join('\n'));
  const ws = createWorkspace(path.join(dir, 'workspace'));
  await ws.scan(repo);
  const storage = ws.state().snapshot.files.find((file) => file.path === 'storage.js');
  const submit = storage.symbols.find((symbol) => symbol.name === 'submitOrder');
  const receipt = storage.symbols.find((symbol) => symbol.name === 'readReceipt');
  const submitRow = (await ws.changeReview({ selectionId: submit.id })).sections.dependencies.items[0];
  const receiptRow = (await ws.changeReview({ selectionId: receipt.id })).sections.dependencies.items[0];
  assert.match(submitRow.title, /submitOrder/);
  assert.doesNotMatch(submitRow.title, /readReceipt/);
  assert.match(receiptRow.title, /readReceipt/);
  assert.doesNotMatch(receiptRow.title, /submitOrder/);
  assert.equal(submitRow.id, receiptRow.id, 'source navigation retains the shared scanner edge ID');
});

test('investigations keep dependency identity across import reordering and reject unrelated evidence', async (t) => {
  const { ws, repo, base } = await createCheckout(t);
  const snapshot = ws.state().snapshot;
  const checkout = snapshot.files.find((file) => file.path === 'checkout/checkout.js');
  const submit = checkout.symbols.find((symbol) => symbol.name === 'checkout');
  const receipt = checkout.symbols.find((symbol) => symbol.name === 'receipt');
  await ws.submitAnalysis({ schemaVersion: 1, ...ws.metadata(), roles: [
    { nodeId: submit.id, title: 'Submit an order', responsibility: 'Send the order to storage.', basis: 'inferred',
      evidence: [{ fileId: checkout.id, startLine: submit.startLine, endLine: submit.endLine }] },
    { nodeId: receipt.id, title: 'Retrieve a receipt', responsibility: 'Read one saved receipt.', basis: 'inferred',
      evidence: [{ fileId: checkout.id, startLine: receipt.startLine, endLine: receipt.endLine }] },
  ] });
  const submitEdge = ws.state().snapshot.edges.find((edge) =>
    edge.bindings.some((binding) => (binding.imported ?? binding.name) === 'submitOrder'));
  const relevanceRequest = await action(ws, { action: 'ask', selectionId: submit.id,
    question: 'What does the checkout function establish?' });
  await assert.rejects(action(ws, { action: 'answer', id: relevanceRequest.requestId,
    outcome: 'no-supported-connection', answer: 'Only the receipt path was inspected.',
    recordIds: ['role:' + receipt.id] }), /does not apply/);
  const request = await action(ws, { action: 'ask', selectionId: submitEdge.id,
    memberIds: [submitEdge.id], question: 'Where does order submission go?' });

  const source = path.join(repo, 'checkout', 'checkout.js');
  const lines = (await readFile(source, 'utf8')).split(/\r?\n/);
  [lines[0], lines[1]] = [lines[1], lines[0]];
  await writeFile(source, lines.join('\n'));
  await ws.refresh();
  const reopened = createWorkspace(base);
  await reopened.initialize(repo);
  const currentSubmitEdge = reopened.state().snapshot.edges.find((edge) =>
    edge.bindings.some((binding) => (binding.imported ?? binding.name) === 'submitOrder'));
  const followed = await reopened.changeReview({ selectionId: submitEdge.id, requestId: request.requestId });
  const saved = followed.sections.requests.items[0];
  assert.deepEqual(followed.sections.dependencies.items.map(item => item.id), [currentSubmitEdge.id]);
  assert.deepEqual(saved.memberIds, [currentSubmitEdge.id]);
  assert.equal(saved.selectionStatus, 'current');
});

test('archived investigations remain retrievable and report sections page independently', async (t) => {
  const { ws } = await createCheckout(t);
  const snapshot = ws.state().snapshot;
  const checkout = snapshot.files.find((file) => file.path === 'checkout/checkout.js');
  const submit = checkout.symbols.find((symbol) => symbol.name === 'checkout');
  await ws.submitAnalysis({ schemaVersion: 1, ...ws.metadata(), roles: [{
    nodeId: submit.id, title: 'Submit an order', responsibility: 'Send the order to storage.', basis: 'inferred',
    evidence: [{ fileId: checkout.id, startLine: submit.startLine, endLine: submit.endLine }],
  }] });
  const request = await action(ws, { action: 'ask', selectionId: submit.id, question: 'What sends the order?' });
  await action(ws, { action: 'answer', id: request.requestId, outcome: 'supported',
    answer: 'The checkout function sends it.', recordIds: ['role:' + submit.id] });
  await action(ws, { action: 'archive-request', id: request.requestId });
  assert.equal((await ws.changeReview({})).sections.requests.total, 0);
  const archived = await ws.changeReview({ includeArchived: true, limit: 1, offsets: { dependencies: 1 } });
  assert.equal(archived.sections.requests.items[0].archived, true);
  assert.equal(archived.sections.dependencies.offset, 1);
  assert.equal(archived.sections.requests.offset, 0);
  await action(ws, { action: 'restore-request', id: request.requestId });
  assert.equal((await ws.changeReview({})).sections.requests.items[0].archived, false);
});

test('legacy dependency investigations require review after the source snapshot changes', async (t) => {
  const { ws } = await createCheckout(t);
  const edge = ws.state().snapshot.edges[0];
  const notes = reviewNotes({
    ...ws.state(),
    reviewMemory: {
      baseline: null,
      workflows: [], endorsements: [],
      requests: [{
        id: 'request:legacy', selectionId: edge.id, question: 'Old question',
        snapshotRevision: 'sha256:older', outcome: 'open', results: [],
      }],
    },
  });
  assert.equal(notes.requests[0].selectionStatus, 'needs review');
});

test('change review preserves unresolved assessment status and uncertainty', async (t) => {
  const { ws } = await createCheckout(t);
  await ws.saveRule(`
id: review-evidence
title: Review checkout evidence
requirement: Checkout behavior needs supporting evidence.
categories: [Prose]
scope:
  include: [checkout/**]
rationale: Keep review limits explicit.
`, null, null, ws.state().stateRevision);
  const entry = ws.state().rules.find((item) => item.rule.id === 'review-evidence');
  await ws.submitAnalysis({
    schemaVersion: 1,
    ...ws.metadata(),
    assessments: [{
      ruleId: entry.rule.id,
      fileIds: entry.evaluation.included,
      assessment: 'unresolved',
      reasoning: 'The source was inspected.',
      uncertainty: 'No public contract was found.',
      evidence: [],
    }],
  });
  const report = await ws.changeReview({});
  const assessment = report.sections.interpretations.items.find((item) =>
    item.id === 'assessment:review-evidence');
  assert.equal(assessment.assessment, 'unresolved');
  assert.equal(assessment.uncertainty, 'No public contract was found.');
  assert.match(reviewMarkdown(report), /Assessment unresolved/);
  assert.match(reviewMarkdown(report), /Uncertainty No public contract was found/);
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
