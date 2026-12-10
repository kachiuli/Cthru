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
