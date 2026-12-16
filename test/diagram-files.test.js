import assert from 'node:assert/strict';
import test from 'node:test';

import {newDiagramDesign} from '../src/design/diagram-document.js';
import {createDiagramFiles} from '../src/web/design-files.js';

function platform() {
  const storage = new Map();
  return {
    storage,
    confirm:() => true,
    addEventListener() {},
    removeEventListener() {},
    localStorage:{
      get length() { return storage.size; },
      key:index => [...storage.keys()][index],
      getItem:key => storage.get(key),
      setItem:(key,value) => storage.set(key,value),
      removeItem:key => storage.delete(key),
    },
  };
}

function source(repositoryId = 'repository:checkout') {
  return newDiagramDesign({
    id:'component:checkout',kind:'component',title:'Checkout components',basis:'extracted',stale:false,notes:[],
    nodes:[
      {id:'checkout',kind:'component',label:'Checkout',members:[]},
      {id:'storage',kind:'component',label:'Storage',members:[]},
    ],
    edges:[{id:'submit',kind:'call',label:'submit',source:'checkout',target:'storage'}],
  },{
    repositoryId,stateRevision:'state:4',
    snapshot:{name:'checkout',revision:'source:one',files:[]},
  });
}

function upload(name, document) {
  const text = JSON.stringify(document);
  return {name,size:Buffer.byteLength(text),text:async () => text};
}

test('intended diagrams have private recovery, semantic undo and an immutable observed side', () => {
  const browser = platform();
  const files = createDiagramFiles('repository:checkout',{platform:browser});
  files.replace(source());
  files.edit(document => {
    document.objective = 'Send submissions through an order service.';
    document.intended.nodes.push({
      id:'order-service',kind:'component',label:'Order service',detail:'Accept orders',members:[],
    });
  });
  assert.equal(files.doc.revision,2);
  assert.equal(files.canUndo,true);
  assert.ok([...browser.storage.keys()].every(key => key.startsWith('cthru.diagram.recovery.v1:')));
  files.undo();
  assert.equal(files.doc.intended.nodes.length,2);
  files.redo();
  assert.equal(files.doc.intended.nodes.length,3);
  assert.throws(() => files.edit(document => {
    document.existing.nodes[0].label = 'Rewritten source fact';
  }),/observed diagram.*cannot be edited/i);
  assert.throws(() => files.edit(document => {
    document.id = 'diagram-design:replaced';
  }),/document identity.*cannot be edited/i);
  assert.equal(files.doc.existing.nodes[0].label,'Checkout');
  files.dispose();
});

test('diagram download, restart and import preserve intended work without using architecture slots', async () => {
  const browser = platform(), downloads = [];
  let files = createDiagramFiles('repository:checkout',{
    platform:browser,download:(text,name) => downloads.push({text,name}),
  });
  files.replace(source());
  files.edit(document => { document.preserve = 'Keep receipt retrieval direct.'; });
  await files.save();
  assert.equal(downloads.length,1);
  assert.match(downloads[0].name,/\.diagram\.cthru\.json$/);
  assert.equal(JSON.parse(downloads[0].text).preserve,'Keep receipt retrieval direct.');
  files.dispose();

  files = createDiagramFiles('repository:checkout',{platform:browser});
  assert.equal(files.recover(),true);
  assert.equal(files.doc.preserve,'Keep receipt retrieval direct.');
  files.close();
  assert.equal(await files.importFile(upload(downloads[0].name,JSON.parse(downloads[0].text))),true);
  assert.equal(files.dirty,false);
  files.dispose();
});

test('wrong-repository and malformed imports leave the open intended diagram intact', async () => {
  const browser = platform();
  const files = createDiagramFiles('repository:checkout',{platform:browser});
  files.replace(source());
  await assert.rejects(
    files.importFile(upload('other.diagram.cthru.json',source('repository:other'))),
    /belongs to another repository/i,
  );
  assert.equal(files.doc.repository.id,'repository:checkout');
  await assert.rejects(
    files.importFile({name:'bad.diagram.cthru.json',size:1,text:async () => '{'}),
    /valid JSON/i,
  );
  assert.equal(files.doc.repository.id,'repository:checkout');
  files.dispose();
});

test('a moved checkout imports a strongly matching file as a copy', async () => {
  const browser = platform();
  const origin = 'sha256:' + 'a'.repeat(64);
  const current = {id:'repository:new',name:'checkout',snapshotRevision:'source:two',
    stateRevision:'state:new',remote:origin,localId:'sha256:' + 'b'.repeat(64)};
  const portable = source('repository:old');
  Object.assign(portable.repository,{remote:origin,localId:'sha256:' + 'c'.repeat(64)});
  browser.file = {
    name:'moved.diagram.cthru.json',
    async getFile() { return upload(this.name,portable); },
  };
  browser.showOpenFilePicker = async () => [browser.file];
  const files = createDiagramFiles(current.id,{platform:browser,currentRepository:() => current});
  assert.equal(await files.open(),true);
  assert.match(files.saveLabel,/Opened copy/);
  assert.equal(files.doc.repository.id,'repository:old');
  assert.equal(files.repoConfirmed,false);
  files.dispose();
});

test('a package-layout match asks once and a conflicting origin preserves the draft', async () => {
  let confirmations = 0;
  const browser = platform();
  browser.confirm = () => { confirmations++; return true; };
  const layout = 'sha256:' + 'd'.repeat(64);
  const current = {id:'repository:new',name:'checkout',snapshotRevision:'source:two',
    stateRevision:'state:new',anchor:layout};
  const portable = source('repository:old');
  Object.assign(portable.repository,{snapshotRevision:'source:one',anchor:layout,anchorKind:'package-layout'});
  const files = createDiagramFiles(current.id,{platform:browser,currentRepository:current});
  assert.equal(await files.importFile(upload('portable.diagram.cthru.json',portable)),true);
  assert.equal(confirmations,1);
  assert.equal(files.repoConfirmed,true);
  files.edit(document => { document.objective = 'Keep working'; });
  assert.equal(confirmations,1,'approved compatibility is not prompted again during edits');
  assert.equal(files.duplicate(),true);
  assert.notEqual(files.doc.id,portable.id);
  assert.equal(files.repoConfirmed,true,'an alternative keeps its confirmed checkout');

  const conflicting = source('repository:other');
  Object.assign(conflicting.repository,{remote:'sha256:' + 'e'.repeat(64)});
  Object.assign(current,{remote:'sha256:' + 'f'.repeat(64)});
  await assert.rejects(files.importFile(upload('other.diagram.cthru.json',conflicting)),/origin differs/i);
  assert.equal(files.doc.objective,'Keep working');
  assert.equal(files.repoConfirmed,true,'a rejected file cannot replace this document decision');
  files.dispose();
});

test('starting another intended diagram before recovery preserves the earlier reload draft', () => {
  const browser = platform(), sessions = new Map();
  browser.sessionStorage = {
    getItem:key => sessions.get(key),
    setItem:(key,value) => sessions.set(key,value),
  };
  browser.performance = {getEntriesByType:() => [{type:'reload'}]};
  let files = createDiagramFiles('repository:checkout',{platform:browser});
  files.replace(source());
  files.edit(document => { document.objective = 'Keep this unfinished plan.'; });
  files.dispose();

  files = createDiagramFiles('repository:checkout',{platform:browser});
  const alternative = source();
  alternative.name = 'Another intended diagram';
  files.replace(alternative);
  const copies = [...browser.storage.values()].map(raw => JSON.parse(raw).doc);
  assert.equal(copies.length,2);
  assert.ok(copies.some(document => document.objective === 'Keep this unfinished plan.'));
  assert.ok(copies.some(document => document.name === 'Another intended diagram'));
  files.dispose();
});
