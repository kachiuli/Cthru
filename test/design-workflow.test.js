import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { runDesignCli } from '../src/design-cli.js';
import { scanRepository } from '../src/analysis/scanner.js';
import { buildDesignCatalog } from '../src/server/design-context.js';
import { captureBaseline, newDesign } from '../src/design/document.js';
import { verifyDesign } from '../src/design/verify.js';

const run = promisify(execFile);
const example = new URL('../examples/checkout/', import.meta.url);

test('a scanner-backed lazy import cannot pass preservation after becoming eager', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'cthru-load-kind-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const repo = path.join(base, 'subject'), spec = path.join(base, 'lazy.cthru.json');
  await mkdir(repo);
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'load-kind', type: 'module' }));
  await writeFile(path.join(repo, 'storage.js'), 'export const value = 1;\n');
  await writeFile(path.join(repo, 'app.js'),
    "export async function load(){ return (await import('./storage.js')).value; }\n");
  const snapshot = await scanRepository(repo);
  const catalog = await buildDesignCatalog({ repositoryId: 'repository:fixture', snapshot, rules: [] });
  const reference = catalog.refs.find(item => item.sourcePath === 'app.js' && item.targetPath === 'storage.js');
  assert.deepEqual({ kind: reference.kind, bindings: reference.bindings }, { kind: 'dynamic-import', bindings: [] });
  const design = captureBaseline(newDesign(catalog, 'Keep lazy loading'), catalog, [reference.id]);
  design.intent.objective = 'Keep Storage loading lazy.';
  design.changes.push({ id: 'change:keep-lazy', kind: 'preserve', refIds: [reference.id] });
  await writeFile(spec, JSON.stringify(design));

  await writeFile(path.join(repo, 'app.js'), "import './storage.js';\nexport function load(){ return 1; }\n");
  const report = await runDesignCli(['verify', spec, '--repo', repo]);
  const current = report.results.find(item => item.id === 'change:keep-lazy');
  assert.notEqual(current.status, 'implemented');
  assert.match(current.reason, /missing|changed|conflict/i);
});

test('a changed imported function cannot pass preservation by keeping the same local alias', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'cthru-binding-identity-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const repo = path.join(base, 'subject');
  await mkdir(repo);
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'alias-fixture', type: 'module' }));
  await writeFile(path.join(repo, 'storage.js'),
    'export const savedReceipt = id => id; export const emptyReceipt = () => null; export const readReceipt = savedReceipt;\n');
  const writeCheckout = (imported, alias = true) => writeFile(path.join(repo, 'checkout.js'),
    `import { ${imported}${alias ? ' as readReceipt' : ''} } from './storage.js';\nexport const receipt = id => readReceipt(id);\n`);
  await writeCheckout('savedReceipt');

  const snapshot = await scanRepository(repo);
  const catalog = await buildDesignCatalog({ repositoryId: 'repository:fixture', snapshot, rules: [] });
  const reference = catalog.refs.find(item => item.sourcePath === 'checkout.js');
  const design = captureBaseline(newDesign(catalog, 'Keep saved receipts'), catalog, [reference.id]);
  design.changes.push({
    id: 'change:keep-saved-receipt', kind: 'preserve', refIds: [reference.id],
    description: 'Keep importing savedReceipt from storage.',
  });
  const spec = path.join(base, 'receipt.cthru.json');
  await writeFile(spec, JSON.stringify(design));
  assert.equal((await runDesignCli(['verify', spec, '--repo', repo])).results[0].status, 'implemented');

  const legacy = structuredClone(design);
  legacy.baseline.refs[reference.id].bindings = ['readReceipt'];
  const legacySpec = path.join(base, 'legacy-receipt.cthru.json');
  await writeFile(legacySpec, JSON.stringify(legacy));
  // The older string-only format cannot prove which exported name fed this
  // alias, even before the source changes.
  assert.equal((await runDesignCli(['verify', legacySpec, '--repo', repo])).results[0].status, 'requires-review');

  await writeCheckout('readReceipt', false);
  assert.equal(
    (await runDesignCli(['verify', legacySpec, '--repo', repo])).results[0].status,
    'requires-review',
  );

  const unaliasedSnapshot = await scanRepository(repo);
  const unaliasedCatalog = await buildDesignCatalog({
    repositoryId: 'repository:fixture', snapshot: unaliasedSnapshot, rules: [],
  });
  const unaliasedReference = unaliasedCatalog.refs.find(item => item.sourcePath === 'checkout.js');
  const unaliasedLegacy = captureBaseline(
    newDesign(unaliasedCatalog, 'Keep direct receipt reads'),
    unaliasedCatalog,
    [unaliasedReference.id],
  );
  unaliasedLegacy.baseline.refs[unaliasedReference.id].bindings = ['readReceipt'];
  unaliasedLegacy.changes.push({
    id: 'change:keep-direct-receipt', kind: 'preserve', refIds: [unaliasedReference.id],
  });
  const unaliasedSpec = path.join(base, 'unaliased-legacy.cthru.json');
  await writeFile(unaliasedSpec, JSON.stringify(unaliasedLegacy));
  assert.equal(
    (await runDesignCli(['verify', unaliasedSpec, '--repo', repo])).results[0].status,
    'implemented',
  );

  await writeCheckout('emptyReceipt');
  const changed = await runDesignCli(['verify', spec, '--repo', repo]);
  assert.equal(changed.results[0].status, 'requires-review');
  assert.match(changed.results[0].reason, /could not be identified reliably/i);
});

test('a shared import redirects one binding while its reordered receipt companion remains direct', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'cthru-shared-binding-flow-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const repo = path.join(base, 'subject');
  await mkdir(repo);
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'shared-binding', type: 'module' }));
  await writeFile(path.join(repo, 'storage.js'), [
    'export const submitOrder = order => order;',
    'export const readReceipt = id => id;',
  ].join('\n'));
  await writeFile(path.join(repo, 'checkout.js'), [
    "import { submitOrder, readReceipt } from './storage.js';",
    'export { submitOrder, readReceipt };',
  ].join('\n'));
  const before = await scanRepository(repo);
  const catalog = await buildDesignCatalog({ repositoryId: 'repository:fixture', snapshot: before, rules: [] });
  const imported = catalog.refs.filter(ref => !ref.aggregateOnly && ref.sourcePath === 'checkout.js');
  const submit = imported.find(ref => ref.bindings[0].name === 'submitOrder');
  const receipt = imported.find(ref => ref.bindings[0].name === 'readReceipt');
  const design = newDesign(catalog, 'Route only submission');
  design.modules.push({ id: 'proposed:order-service', name: 'Order Service', path: 'order-service.js' });
  captureBaseline(design, catalog, [submit.id], { parallel: true });
  assert.deepEqual(Object.keys(design.baseline.refs).sort(), [receipt.id, submit.id].sort(),
    'parallel capture keeps the sibling binding without a duplicate statement aggregate');
  design.changes.push(
    { id: 'change:route-submit', kind: 'redirect', refIds: [submit.id], targetId: 'proposed:order-service' },
    { id: 'change:keep-receipt', kind: 'preserve', refIds: [receipt.id] },
  );
  await writeFile(path.join(repo, 'checkout.js'), [
    "import { readReceipt } from './storage.js';",
    "import { submitOrder } from './order-service.js';",
    'export { submitOrder, readReceipt };',
  ].join('\n'));
  await writeFile(path.join(repo, 'order-service.js'), "export { submitOrder } from './storage.js';\n");
  const after = await scanRepository(repo);
  const implemented = await buildDesignCatalog({ repositoryId: 'repository:fixture', snapshot: after, rules: [] });
  design.bindings['proposed:order-service'] = implemented.nodes.find(node => node.path === 'order-service.js').id;
  const report = verifyDesign(design, implemented);
  assert.equal(report.results.find(item => item.id === 'change:route-submit').status, 'implemented');
  assert.equal(report.results.find(item => item.id === 'change:keep-receipt').status, 'implemented');
});

test('a portable Checkout design finds a selective redirect, preserves receipts and detects its return', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-flow-'));
  t.after(() => rm(base, { recursive:true, force:true }));
  const repo = path.join(base, 'subject'), spec = path.join(base, 'order.cthru.json');
  await cp(new URL('subject', example), repo, { recursive:true });
  await cp(new URL('order-service.cthru.json', example), spec);
  const cli = (command, file, ...args) => runDesignCli([command,file,'--repo',repo,'--confirm-repository',...args]);
  const original = await cli('verify', spec);
  assert.equal(original.reconciliation.compatible, true);
  const assessmentPath = path.join(base, 'assessment.json');
  const attachedPath = path.join(base, 'attached.cthru.json');
  const replacedPath = path.join(base, 'replaced.cthru.json');
  const removedPath = path.join(base, 'removed.cthru.json');
  const assessment = {
    id:'assessment:receipt-preservation', kind:'assessment', requirementId:'change:keep-receipts',
    outcome:'supported', text:'The direct receipt lookup remains present.', designId:original.designId,
    designRevision:original.designRevision, designFingerprint:original.designFingerprint,
    snapshotRevision:original.snapshotRevision, stateRevision:original.stateRevision,
    evidence:[{fileId:'file:checkout%2Fcheckout.js',startLine:1,endLine:2}],
    createdAt:'2026-12-10T00:00:00.000Z',
  };
  await writeFile(assessmentPath, JSON.stringify(assessment));
  await cli('attach', spec, assessmentPath, '--out', attachedPath);
  const attached = JSON.parse(await readFile(attachedPath, 'utf8'));
  assert.match(attached.agentResults[0].assessmentFingerprint, /^sha256:/);
  await writeFile(assessmentPath, JSON.stringify({ ...assessment, outcome:'contradicted', text:'Review found a conflict.' }));
  await cli('attach', attachedPath, assessmentPath, '--replace', '--out', replacedPath);
  const replaced = JSON.parse(await readFile(replacedPath, 'utf8'));
  assert.equal(replaced.agentResults.length, 1);
  assert.equal(replaced.agentResults[0].outcome, 'contradicted');
  await runDesignCli(['remove-result', replacedPath, assessment.id, '--out', removedPath]);
  assert.equal(JSON.parse(await readFile(removedPath, 'utf8')).agentResults.length, 0);
  const status = (report, id) => report.results.find(item => item.id === id)?.status;
  assert.equal(status(original, 'change:keep-receipts'), 'implemented');
  assert.equal(status(original, 'change:route-orders'), 'outstanding');
  const checkout = path.join(repo,'checkout','checkout.js');
  const before = await readFile(checkout,'utf8');
  const revised = before.replace("import { submitOrder } from '../storage/storage.js';",
    "import { submitOrder } from '../services/order-service.js';");
  await mkdir(path.join(repo,'services'));
  await writeFile(path.join(repo,'services','order-service.js'),"export { submitOrder } from '../storage/storage.js';\n");
  await writeFile(checkout,revised);
  assert.match((await run(process.execPath,['check.mjs'],{cwd:repo})).stdout,/receipt retrieval/);

  const changed = await cli('verify', spec);
  assert.equal(status(changed, 'change:route-orders'), 'partial',
    'the structural redirect alone does not prove its stated purpose');
  assert.equal(status(changed, 'change:service-to-storage'), 'partial',
    'the structural import alone does not prove its stated purpose');
  const assessedRoute = path.join(base, 'assessed-route.cthru.json');
  const assessedService = path.join(base, 'assessed-service.cthru.json');
  const assessedObjective = path.join(base, 'assessed-objective.cthru.json');
  const attachAssessment = async (input, output, result) => {
    await writeFile(assessmentPath, JSON.stringify({
      ...result,
      kind: 'assessment', outcome: 'supported', ruleIds: [],
      designId: changed.designId, designRevision: changed.designRevision,
      designFingerprint: changed.designFingerprint, snapshotRevision: changed.snapshotRevision,
      stateRevision: changed.stateRevision, createdAt: '2026-12-10T00:05:00.000Z',
    }));
    await cli('attach', input, assessmentPath, '--out', output);
  };
  await attachAssessment(spec, assessedRoute, {
    id: 'assessment:route-order-purpose', requirementId: 'change:route-orders',
    text: 'Checkout now routes submitOrder through Order Service.',
    evidence: [{ fileId: 'file:checkout%2Fcheckout.js', startLine: 1, endLine: 1 }],
  });
  await attachAssessment(assessedRoute, assessedService, {
    id: 'assessment:service-storage-purpose', requirementId: 'change:service-to-storage',
    text: 'Order Service delegates submitOrder to Storage.',
    evidence: [{ fileId: 'file:services%2Forder-service.js', startLine: 1, endLine: 1 }],
  });
  await attachAssessment(assessedService, assessedObjective, {
    id: 'assessment:objective', requirementId: 'intent:objective',
    text: 'The intended Order Service boundary is present on the order submission path.',
    evidence: [
      { fileId: 'file:checkout%2Fcheckout.js', startLine: 1, endLine: 1 },
      { fileId: 'file:services%2Forder-service.js', startLine: 1, endLine: 1 },
    ],
  });
  const recorded = path.join(base,'checkpoint.cthru.json');
  const implemented = await cli('verify',assessedObjective,'--record',recorded);
  assert.equal(status(implemented,'change:route-orders'),'implemented');
  assert.equal(status(implemented,'change:service-to-storage'),'implemented');
  assert.equal(status(implemented,'change:keep-receipts'),'implemented');
  assert.equal(status(implemented,'intent:objective'),'implemented');
  assert.equal(status(implemented,'proposed:order-service'),'partial');
  await assert.rejects(cli('verify',spec,'--record',recorded),{code:'EEXIST'});
  // Restore the original direct submission while keeping the receipt operation intact.
  await writeFile(checkout,before);
  const drift = await cli('verify',recorded);
  const row = drift.results.find(r=>r.id==='change:route-orders');
  assert.equal(row.regressed,true);
  assert.notEqual(row.status,'implemented');
  assert.equal(status(drift,'change:keep-receipts'),'implemented');
  const followup = await cli('prompt',recorded,'--purpose','follow-up');
  assert.match(followup.prompt,/change:route-orders/);
  assert.ok(followup.agentRequest.includes('design diff'));
});
