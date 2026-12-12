import assert from 'node:assert/strict';
import test from 'node:test';
import { designFileText, newDesign } from '../src/design/document.js';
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
    localStorage: { get length() { return storage.size; }, key:i=>[...storage.keys()][i],
      getItem:k=>storage.get(k), setItem:(k,v)=>storage.set(k,v), removeItem:k=>storage.delete(k) },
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
  const parentRevision = session.doc.revision;
  await session.save(true);
  assert.equal(session.doc.status, 'ready');
  assert.deepEqual(JSON.parse(original.text),saved);
  assert.notEqual(session.doc.id,saved.id);
  assert.deepEqual(session.doc.lineage, {
    parentDesignId: saved.id, parentRevision, rationale: '',
  });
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

  const currentKey = [...browser.storage.keys()].find(key => key.startsWith('cthru.design.recovery.v2:'));
  browser.storage.set(currentKey, corrupt);
  assert.equal(session.discardRecovery(), true);
  assert.equal(browser.storage.has(currentKey), false);
  session.dispose();
});

test('legacy recovery migrates only after a strong repository check and keeps the old draft', () => {
  const browser = platform();
  const matching = newDesign(catalog, 'Matching draft');
  browser.storage.set('cthru.design.recovery.v1:fixture', JSON.stringify({ doc: matching, filename: '', dirty: true }));
  const session = createDesignFiles('repository:strong', {
    platform: browser,
    legacyRecoveryKeys: ['fixture'],
    acceptLegacyRecovery: design => design.baseline.snapshotRevision === catalog.snapshotRevision,
  });
  assert.equal(session.recover(), true);
  assert.equal(session.doc.name, 'Matching draft');
  assert.ok(browser.storage.has('cthru.design.recovery.v1:fixture'), 'the legacy draft remains recoverable');
  assert.ok([...browser.storage.keys()].some(key => key.startsWith('cthru.design.recovery.v2:repository%3Astrong:')),
    'the continuing draft uses a private slot for the strong repository identity');
  session.dispose();

  const unrelated = platform();
  const other = newDesign({ ...catalog, snapshotRevision: 'revision:other' }, 'Other repository');
  unrelated.storage.set('cthru.design.recovery.v1:fixture', JSON.stringify({ doc: other, filename: '', dirty: true }));
  const rejected = createDesignFiles('repository:strong', {
    platform: unrelated,
    legacyRecoveryKeys: ['fixture'],
    acceptLegacyRecovery: design => design.baseline.snapshotRevision === catalog.snapshotRevision,
  });
  assert.equal(rejected.recover(), false);
  assert.equal(rejected.doc, null);
  assert.ok(unrelated.storage.has('cthru.design.recovery.v1:fixture'));
  rejected.dispose();
});

test('recovery write failures are visible without blocking file saves or replacing the last good draft', async () => {
  const browser = platform();
  const savedFile = browser.file = file('Recovery-warning.cthru.json');
  const session = createDesignFiles('recovery-warning', { platform: browser });
  session.replace(newDesign(catalog, 'Recovery warning'));
  const [key] = browser.storage.keys();
  const lastGoodRecovery = browser.storage.get(key);

  const setItem = browser.localStorage.setItem;
  browser.localStorage.setItem = () => { throw new Error('quota exceeded'); };
  session.edit(doc => { doc.intent.notes = 'This edit is not in browser recovery yet.'; });
  assert.match(session.recoveryWarning, /recovery could not be updated/i);
  assert.equal(browser.storage.get(key), lastGoodRecovery,
    'a failed recovery update must preserve the last successfully stored draft');

  assert.equal(await session.save(), true, 'browser recovery must not block an explicit file save');
  assert.equal(JSON.parse(savedFile.text).intent.notes, 'This edit is not in browser recovery yet.');
  assert.match(session.recoveryWarning, /recovery could not be updated/i);

  browser.localStorage.setItem = setItem;
  session.edit(doc => { doc.intent.notes = 'Browser recovery is available again.'; });
  assert.equal(session.recoveryWarning, null);
  assert.equal(JSON.parse(browser.storage.get(key)).doc.intent.notes, 'Browser recovery is available again.');
  session.dispose();
});

test('an invalid edit never replaces the current draft or its immediate recovery copy', () => {
  const browser = platform();
  const session = createDesignFiles('invalid-edit', { platform: browser });
  session.replace(newDesign(catalog, 'Protected draft'));
  const [key] = browser.storage.keys();
  const recovery = browser.storage.get(key);

  assert.throws(() => session.edit(design => { design.surprise = true; }), /surprise.*not supported/i);
  assert.equal(session.doc.name, 'Protected draft');
  assert.equal(browser.storage.get(key), recovery);
  assert.throws(() => session.edit(design => { design.intent.loop = design.intent; }), /circular|JSON-serializable/i);
  assert.equal(browser.storage.get(key), recovery);
  session.dispose();
});

test('independent tabs retain their own draft even when both edit the same document', () => {
  const browser = platform();
  const original = newDesign(catalog, 'Checkout service');
  const a = createDesignFiles('checkout', { platform: browser });
  const b = createDesignFiles('checkout', { platform: browser });
  a.replace(original); b.replace(original);
  a.edit(d => { d.intent.objective = 'Keep receipts direct'; }, 'objective');
  a.edit(d => { d.intent.objective += '.'; }, 'objective');
  a.undo(); assert.equal(a.doc.intent.objective, '');
  a.redo();
  b.edit(d => { d.intent.notes = 'Try another boundary'; });
  b.close(); a.dispose(); b.dispose();
  const reopened = createDesignFiles('checkout', { platform: browser });
  assert.equal(reopened.recover(), true);
  assert.equal(reopened.doc.intent.objective, 'Keep receipts direct.');
  assert.equal(reopened.doc.intent.notes, '');
  reopened.dispose();
});

test('restarting offers the most recently edited tab before an older draft', () => {
  const browser = platform();
  const a = createDesignFiles('checkout', { platform: browser });
  const b = createDesignFiles('checkout', { platform: browser });
  a.replace(newDesign(catalog, 'First tab'));
  const olderDraft = newDesign(catalog, 'Second tab');
  olderDraft.updatedAt = olderDraft.createdAt = '2025-01-01T00:00:00Z';
  b.replace(olderDraft);
  a.edit(d => { d.intent.notes = 'Latest edit'; });
  a.dispose(); b.dispose();
  const reopened = createDesignFiles('checkout', { platform: browser });
  assert.equal(reopened.recover(), true);
  assert.equal(reopened.doc.intent.notes, 'Latest edit');
  reopened.dispose();
});

test('declining recovery on reload keeps the draft when another design is started', () => {
  const browser = platform(), sessionStorage = new Map();
  browser.sessionStorage = { getItem: k => sessionStorage.get(k), setItem: (k, v) => sessionStorage.set(k, v) };
  browser.performance = { getEntriesByType: () => [{ type: 'reload' }] };
  const first = createDesignFiles('checkout', { platform: browser });
  first.replace(newDesign(catalog, 'Keep my draft'));
  first.dispose();
  browser.confirm = () => false;
  const second = createDesignFiles('checkout', { platform: browser });
  assert.equal(second.recover(), false);
  second.replace(newDesign(catalog, 'Explore another option'), '', false);
  second.dispose();
  browser.confirm = () => true;
  const third = createDesignFiles('checkout', { platform: browser });
  assert.equal(third.recover(), true);
  assert.equal(third.doc.name, 'Keep my draft');
  third.dispose();
});

test('near-limit design downloads round-trip even when pretty printing exceeds the import limit', () => {
  const design = newDesign(catalog);
  design.modules = Array.from({ length: 8000 }, (_, i) => ({
    id: 'proposed:m' + i, name: 'Module ' + i, notes: 'x'.repeat(190),
  }));
  const limit = 2 * 1024 * 1024;
  assert.ok(Buffer.byteLength(JSON.stringify(design, null, 2)) > limit);
  const saved = designFileText(design);
  assert.ok(Buffer.byteLength(saved) <= limit);
  assert.deepEqual(JSON.parse(saved), design);
});

test('presentation changes stay out of semantic undo history and follow the design through undo', () => {
  const browser = platform();
  const session = createDesignFiles('presentation-history', { platform: browser });
  session.replace(newDesign(catalog, 'Presentation history'), '', false);
  session.edit(doc => { doc.intent.objective = 'Introduce an order service.'; });
  for (let index = 0; index < 45; index++)
    session.editPresentation(doc => { doc.layout.pan = { x: index, y: index * 2 }; });

  assert.equal(session.canUndo, true, 'presentation edits do not evict the semantic edit');
  assert.deepEqual(session.doc.layout.pan, { x: 44, y: 88 });
  session.undo();
  assert.equal(session.doc.intent.objective, '');
  assert.deepEqual(session.doc.layout.pan, { x: 44, y: 88 }, 'undo retains the latest presentation');
  session.redo();
  assert.equal(session.doc.intent.objective, 'Introduce an order service.');
  assert.deepEqual(session.doc.layout.pan, { x: 44, y: 88 });
  session.dispose();
});

test('a requested download without a recovery copy keeps the close warning', async () => {
  const browser = platform();
  delete browser.showSaveFilePicker;
  browser.localStorage.setItem = () => { throw Error('no storage'); };
  browser.confirm = () => false;
  const session = createDesignFiles('no-recovery', {platform:browser, download:()=>{}});
  session.replace(newDesign(catalog, 'In progress'));
  for (const saveAs of [false,true]) {
    await session.save(saveAs);
    assert.equal(session.dirty,true);
    assert.match(session.recoveryWarning,/could not be updated/);
    assert.equal(session.close(), false);
  }
  session.dispose();
});

test('download fallback is labelled as requested and retains a dated removable recovery copy', async () => {
  const browser = platform();
  delete browser.showSaveFilePicker;
  const downloads = [];
  const session = createDesignFiles('download-copy', {
    platform: browser,
    download: (text, name) => downloads.push({ text, name }),
  });
  session.replace(newDesign(catalog, 'Downloaded architecture'));
  await session.save();
  assert.equal(downloads.length, 1);
  assert.match(session.saveLabel, /^Download requested · /);
  assert.doesNotMatch(session.saveLabel, /^Saved/);
  assert.equal(session.dirty, false);
  assert.equal(session.recoveryCopies.length, 1);
  assert.equal(session.recoveryCopies[0].name, 'Downloaded architecture');
  assert.equal(session.recoveryCopies[0].fileDisposition, 'download');
  assert.ok(session.recoveryCopies[0].updatedAt);
  const recoveryKey = session.recoveryCopies[0].key;
  assert.equal(session.close(), true);
  assert.equal(session.recoveryCopies.length, 1, 'closing the editor retains the requested-download recovery');
  assert.equal(session.removeRecoveryCopy(recoveryKey), true);
  assert.equal(session.recoveryCopies.length, 0);
  session.dispose();
});
