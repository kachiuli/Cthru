import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {diagramCompatibility} from '../src/design/diagram-identity.js';
import {diagramRepository} from '../src/server/design-context.js';

const saved = {id:'old-path',name:'checkout',snapshotRevision:'scan:one',
  remote:'github.com/acme/checkout',anchor:'layout:one',localId:'local:one'};

test('portable diagrams accept strong repository identities', () => {
  assert.equal(diagramCompatibility(saved,{...saved,id:'new-path',localId:'other'}).compatible,true);
  assert.equal(diagramCompatibility({...saved,remote:undefined,localId:undefined},
    {id:'new',snapshotRevision:'scan:one'}).compatible,true);
  assert.equal(diagramCompatibility({...saved,remote:undefined},
    {id:'new',localId:'local:one',snapshotRevision:'other'}).compatible,true);
  assert.equal(diagramCompatibility({id:'legacy',name:'checkout'},
    {id:'legacy',name:'checkout'}).compatible,true);
  assert.equal(diagramCompatibility({...saved,remote:undefined},
    {...saved,remote:undefined,localId:'replaced',snapshotRevision:'changed',anchor:'changed'}).compatible,false);
});

test('layout matches require explicit confirmation and names alone are rejected', () => {
  const portable = {...saved,remote:undefined,localId:undefined,snapshotRevision:'old'};
  const current = {id:'new',name:'checkout',snapshotRevision:'new',anchor:'layout:one'};
  assert.deepEqual(diagramCompatibility(portable,current),{
    compatible:false,confirmable:true,
    detail:'The package layout matches, but layout alone cannot prove repository identity.',
  });
  assert.equal(diagramCompatibility(portable,current,true).compatible,true);
  assert.equal(diagramCompatibility({...portable,anchor:undefined},{...current,anchor:undefined}).compatible,false);
});

test('conflicting origins override matching snapshots and layouts', () => {
  const result = diagramCompatibility(saved,{...saved,id:'new',remote:'github.com/other/checkout'});
  assert.equal(result.compatible,false);
  assert.match(result.detail,/origin differs/i);
});

test('diagram repository identity contains portable hashes and no machine path', async () => {
  const current = await diagramRepository({repositoryId:'repository:current',stateRevision:'state:one',snapshot:{
    root:process.cwd(),name:'cthru',revision:'scan:one',packages:[
      {path:'.',name:'cthru',manifestPath:'package.json'},
    ],
  }});
  assert.equal(current.id,'repository:current');
  assert.equal(current.anchorKind,'package-layout');
  assert.match(current.anchor,/^sha256:/);
  assert.match(current.localId,/^sha256:/);
  if (current.remote) assert.match(current.remote,/^sha256:/);
  assert.doesNotMatch(JSON.stringify(current),/[A-Za-z]:[\\/]|github\.com\//i);
});

test('separate checkouts with the same normalized origin remain portable after source changes', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'cthru-diagram-clones-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const repositories = await Promise.all(['one','two'].map(async name => {
    const directory = path.join(root,name);
    await mkdir(path.join(directory,'.git'),{recursive:true});
    await writeFile(path.join(directory,'.git','config'),
      '[remote "origin"]\n  url = git@GitHub.com:acme/checkout.git\n');
    return diagramRepository({repositoryId:'repository:' + name,stateRevision:'state:' + name,snapshot:{
      root:directory,name:'checkout',revision:'scan:' + name,
      packages:[{path:'.',name:'checkout',manifestPath:'package.json'}],
    }});
  }));
  assert.equal(repositories[0].remote,repositories[1].remote);
  assert.notEqual(repositories[0].localId,repositories[1].localId);
  assert.notEqual(repositories[0].snapshotRevision,repositories[1].snapshotRevision);
  assert.equal(diagramCompatibility(repositories[0],repositories[1]).compatible,true);
  assert.doesNotMatch(JSON.stringify(repositories),/github\.com|acme|[A-Za-z]:[\\/]/i);
});
