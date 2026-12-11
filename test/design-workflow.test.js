import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { runDesignCli } from '../src/design-cli.js';

const run = promisify(execFile);
const example = new URL('../examples/checkout/', import.meta.url);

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
  const recorded = path.join(base,'checkpoint.cthru.json');
  const implemented = await cli('verify',spec,'--record',recorded);
  assert.equal(status(implemented,'change:route-orders'),'implemented');
  assert.equal(status(implemented,'change:service-to-storage'),'implemented');
  assert.equal(status(implemented,'change:keep-receipts'),'implemented');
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
