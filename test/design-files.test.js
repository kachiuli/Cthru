import assert from 'node:assert/strict';
import test from 'node:test';
import { newDesign } from '../src/design/document.js';
import { createDesignFiles } from '../src/web/design-files.js';

function file(name, text = '') {
  return { name, text,
    async getFile() { return { name, size: Buffer.byteLength(this.text), text: async () => this.text }; },
    async createWritable() {
      let buffer;
      return { write: async value => { buffer = value; }, close: async () => { this.text = buffer; } };
    },
  };
}
function platform() {
  const storage = new Map();
  return {
    storage,
    confirm: () => true, addEventListener() {}, removeEventListener() {},
    localStorage: { getItem:k=>storage.get(k), setItem:(k,v)=>storage.set(k,v), removeItem:k=>storage.delete(k) },
    async showSaveFilePicker() { return this.file; }, async showOpenFilePicker() { return [this.file]; },
  };
}
const catalog = { repository:{name:'Checkout', anchor:'fixture'}, snapshotRevision:'revision:one' };

test('drafts retain notes, choices and layout across restart, save-as and failed file operations', async () => {
  const browser = platform();
  const original = browser.file = file('Draft.cthru.json');
  let session = createDesignFiles('test',{platform:browser});
  session.replace(newDesign(catalog,'Checkout service'));
  session.edit(doc => {
    doc.intent.notes = 'Choose a service boundary later.';
    doc.modules.push({id:'proposed:service',name:'Order Service'});
    doc.changes.push({id:'change:delivery',kind:'add',sourceId:'proposed:service',targetId:null,refIds:[]});
    doc.layout.positions['proposed:service'] = {x:120,y:240};
  });
  const saved = structuredClone(session.doc);
  await session.save();
  assert.deepEqual(JSON.parse(original.text),saved);
  session.close();
  assert.equal(session.dirty,false);
  session.dispose();
  session = createDesignFiles('test',{platform:browser});
  await session.open();
  assert.deepEqual(session.doc,saved);
  session.edit(doc=>{doc.intent.notes='Different route';});
  session.undo(); assert.deepEqual(session.doc,saved);
  session.redo(); assert.equal(session.doc.intent.notes,'Different route');
  browser.file = file('Broken.cthru.json','{}');
  await assert.rejects(session.open());
  assert.equal(session.doc.intent.notes,'Different route');
  browser.confirm = () => false;
  assert.equal(session.close(),false);
  browser.confirm = () => true;
  const alternative = browser.file = file('Alternative.cthru.json');
  session.edit(doc => { doc.status = 'ready'; });
  await session.save(true);
  assert.equal(session.doc.status, 'ready');
  assert.deepEqual(JSON.parse(original.text),saved);
  assert.notEqual(session.doc.id,saved.id);
  assert.equal(session.doc.id,JSON.parse(alternative.text).id);
  alternative.text += ' ';
  await assert.rejects(session.save(),/changed outside/);
  session.edit(doc=>{doc.intent.questions='Which retries are allowed?';});
  session.dispose();
  const recovery = createDesignFiles('test',{platform:browser});
  assert.equal(recovery.recover(),true);
  assert.equal(recovery.doc.intent.questions,'Which retries are allowed?');
  assert.equal(recovery.dirty,true);
  recovery.dispose();
});

test('corrupt recovery is non-blocking and remains recoverable until explicitly replaced or discarded', async () => {
  const browser = platform();
  const key = 'cthru.design.recovery.v1:corrupt-test';
  const corrupt = '{"doc":';
  browser.storage.set(key, corrupt);
  const session = createDesignFiles('corrupt-test', { platform: browser });

  assert.equal(session.recover(), false);
  assert.match(session.recoveryError, /could not be opened/i);
  assert.equal(browser.storage.get(key), corrupt, 'failed recovery must preserve the original bytes');

  browser.file = file('Valid.cthru.json', JSON.stringify(newDesign(catalog, 'Valid design')));
  assert.equal(await session.open(), true);
  assert.equal(session.doc.name, 'Valid design');
  assert.equal(session.recoveryError, null);
  assert.notEqual(browser.storage.get(key), corrupt, 'opening a valid design is an explicit replacement');

  browser.storage.set(key, corrupt);
  assert.equal(session.discardRecovery(), true);
  assert.equal(browser.storage.has(key), false);
  session.dispose();
});
