import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scanRepository } from '../src/analysis/scanner.js';
import { dependencySentence, dependencyTypeLabel } from '../src/dependency-description.js';
import { buildIndex } from '../src/web/items.js';
import { structuralDiagram } from '../src/web/diagram-model.js';
import { evaluateRule, parseRule } from '../src/server/rules.js';
import { emptyAgentAnalysis } from '../src/server/agent-analysis.js';
import { compactBrowserState } from '../src/server/browser-state.js';
import { workspaceMetadata } from '../src/server/query.js';
import { buildChangeReview } from '../src/server/change-review.js';
import { captureReview, compareReviews } from '../src/server/review-memory.js';

async function entryFixture(t, source) {
  const root = await mkdtemp(path.join(tmpdir(), 'cthru-entries-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  await writeFile(path.join(root, 'task.mjs'), 'export const ready = true;');
  await writeFile(path.join(root, 'start.mjs'), source.join('\n'));
  return scanRepository(root);
}

test('a child process and a worker can target the same file without importing it', async t => {
  const snapshot = await entryFixture(t, [
    'import { fork } from "node:child_process";',
    'import { Worker } from "node:worker_threads";',
    'fork(new URL("./task.mjs", import.meta.url));',
    'new Worker(new URL("./task.mjs", import.meta.url));',
  ]);
  const target = snapshot.files.find(file => file.path === 'task.mjs');
  const incoming = snapshot.edges.filter(edge => edge.targetId === target.id).sort((a,b) => a.line - b.line);
  assert.deepEqual(incoming.map(edge => [edge.kind, edge.from, edge.specifier, edge.line]), [
    ['process','start.mjs','./task.mjs',3],
    ['worker','start.mjs','./task.mjs',4],
  ]);
  assert.equal(snapshot.coverage.resolvedInternal, 2);
  assert.equal(snapshot.edges.filter(edge => edge.resolution === 'external').length, 2);
  assert.ok(incoming.every(edge => edge.resolution === 'internal' && edge.moduleLoad === 'runtime'));
  const refreshed = await scanRepository(snapshot.root, {previousSnapshot:snapshot});
  assert.deepEqual(refreshed.edges, snapshot.edges);
});

test('only imported launchers identify entries, and unresolved paths stay visible for review', async t => {
  const snapshot = await entryFixture(t, [
    'import { fork as launch } from "child_process";',
    'import { Worker as Thread } from "worker_threads";',
    'launch(new URL("./task.mjs", import.meta.url));',
    'new Thread(new URL("./missing.mjs", import.meta.url));',
    'new Thread(new URL(filename, import.meta.url));',
    'launch("./task.mjs");', // Node resolves this from a working directory, not import.meta.url.
    'function local(Thread) { new Thread(new URL("./task.mjs", import.meta.url)); }',
    '{ const launch = log; launch(new URL("./task.mjs", import.meta.url)); }',
    'new URL("./asset.svg", import.meta.url);',
    'new Worker(new URL("./task.mjs", import.meta.url));', // no imported binding
  ]);
  const entries = snapshot.edges.filter(edge => edge.resolution !== 'external').sort((a,b) => a.line - b.line);
  assert.deepEqual(entries.map(edge => [edge.line,edge.kind,edge.to,edge.reason]), [
    [3,'process','task.mjs',null],
    [4,'worker',null,'relative-target-missing'],
    [5,'worker',null,'computed-specifier'],
    [6,'process',null,'node-entry-path'],
  ]);
  assert.equal(snapshot.coverage.reviewReferences,3);
  assert.equal(snapshot.coverage.computedReferences,1);
  assert.equal(snapshot.coverage.unresolvedLiterals,2);
  assert.equal(snapshot.dependencyResolutionComplete,false);
});

test('a worker shadow in a class static block stays inside that block', async t => {
  const snapshot = await entryFixture(t, [
    'import { Worker } from "node:worker_threads";',
    'class Box { static {',
    '  var Worker = class {};',
    '  new Worker(new URL("./local.mjs", import.meta.url));',
    '} }',
    'new Worker(new URL("./task.mjs", import.meta.url));',
  ]);
  const workers = snapshot.edges.filter(edge => edge.kind === 'worker');
  assert.deepEqual(workers.map(edge => [edge.line,edge.to]), [[6,'task.mjs']]);
});

test('a Node URL constructor can be imported or aliased but cannot be shadowed', async t => {
  const snapshot = await entryFixture(t, [
    'import { URL, URL as Location } from "node:url";',
    'import { fork } from "node:child_process";',
    'fork(new URL("./task.mjs", import.meta.url));',
    'fork(new Location("./task.mjs", import.meta.url));',
    'function local(URL) { fork(new URL("./task.mjs", import.meta.url)); }',
  ]);
  const entries = snapshot.edges.filter(edge => edge.kind === 'process').sort((a,b) => a.line - b.line);
  assert.deepEqual(entries.map(edge => edge.to), ['task.mjs','task.mjs',null]);
  assert.equal(entries.at(-1).reason,'computed-specifier');
});

test('fileURLToPath preserves exact process entries and only immutable exact aliases', async t => {
  const snapshot = await entryFixture(t, [
    'import { fork } from "node:child_process";',
    'import { fileURLToPath as fromURL } from "node:url";',
    'fork(fromURL(new URL("./task.mjs", import.meta.url)));',
    'const exact = fromURL(new URL("./task.mjs", import.meta.url));',
    'fork(exact);',
    'let mutable = fromURL(new URL("./task.mjs", import.meta.url));',
    'fork(mutable);',
    'function local(fromURL) { fork(fromURL(new URL("./task.mjs", import.meta.url))); }',
    'fork(convert(new URL("./task.mjs", import.meta.url)));',
    'fork(fromURL(new URL(name, import.meta.url)));',
    'fork(later); const later = fromURL(new URL("./task.mjs", import.meta.url));',
    'function shadow({exact}) { fork(exact); }',
    '{ const {exact} = someObject; fork(exact); }',
  ]);
  const entries = snapshot.edges.filter(edge => edge.kind === 'process').sort((a,b) => a.line - b.line);
  assert.deepEqual(entries.map(edge => [edge.line,edge.to,edge.specifier,edge.reason,edge.moduleLoadReason]), [
    [3,'task.mjs','./task.mjs',null,'node-entry-url'],
    [5,'task.mjs','./task.mjs',null,'node-entry-url'],
    [7,null,'mutable','computed-specifier','node-entry-path'],
    [8,null,'<computed entry>','computed-specifier','node-entry-path'],
    [9,null,'<computed entry>','computed-specifier','node-entry-path'],
    [10,null,'<computed entry>','computed-specifier','node-entry-url'],
    [11,null,'later','computed-specifier','node-entry-path'],
    [12,null,'exact','computed-specifier','node-entry-path'],
    [13,null,'exact','computed-specifier','node-entry-path'],
  ]);
  const refreshed = await scanRepository(snapshot.root,{previousSnapshot:snapshot});
  assert.deepEqual(refreshed.edges.filter(edge => edge.kind === 'process').sort((a,b) => a.line - b.line), entries);
});

test('a process entry and a worker entry stay distinct from imports on the same route', async t => {
  const snapshot = await entryFixture(t, [
    'import { fork } from "node:child_process";',
    'import { Worker } from "node:worker_threads";',
    'import "./task.mjs";',
    'fork(new URL("./task.mjs", import.meta.url));',
    'new Worker(new URL("./task.mjs", import.meta.url));',
  ]);
  const diagram = structuralDiagram('component', {snapshot}, buildIndex(snapshot));
  assert.deepEqual(diagram.edges.map(edge => edge.label).sort(), ['1 child process entry','1 import','1 worker entry']);
  const entries = snapshot.edges.filter(e => e.to && e.kind !== 'import');
  assert.deepEqual(entries.map(dependencyTypeLabel).sort(), ['Child process entry','Worker entry']);
  for (const edge of entries) {
    assert.match(dependencySentence(edge), /child process|worker/);
    assert.doesNotMatch(dependencySentence(edge), /imports/);
  }
  const rule = parseRule(`id: no-task-import
title: Do not import the task
requirement: Keep the task outside the calling module.
categories: [Codebase]
scope:
  include: [start.mjs]
rationale: Run the task in isolation.
check:
  kind: forbid-import
  targets: [task.mjs]`);
  const result = evaluateRule(snapshot,rule);
  assert.deepEqual(result.findings.map(f => f.edgeId), [snapshot.edges.find(e => e.to && e.kind === 'import').id]);
});

test('change review finds both launch sites without calling a scanner upgrade a code change', async t => {
  const snapshot = await entryFixture(t, [
    'import { fork } from "node:child_process";',
    'import { Worker } from "node:worker_threads";',
    'fork(new URL("./task.mjs", import.meta.url));',
    'new Worker(new URL("./task.mjs", import.meta.url));',
  ]);
  const state = {snapshot, rules:[], agentAnalysis:emptyAgentAnalysis()};
  const report = await buildChangeReview(state,{selectionId:'file:task.mjs'});
  const consumers = report.sections.dependencies.items;
  assert.deepEqual(consumers.map(row => row.evidence[0].startLine).sort(),[3,4]);
  assert.ok(consumers.every(row => /Child process entry|Worker entry/.test(row.title)));
  const metadata = workspaceMetadata(state);
  assert.deepEqual([metadata.importReferences, metadata.dependencyReferences],[2,4]);
  const browser = compactBrowserState(state);
  assert.equal(browser.snapshot.importReferenceCount,2);
  assert.equal(browser.snapshot.dependencyReferenceCount,4);
  const current = captureReview(state);
  const previous = {...current,scannerVersion:'workspace-scan-v27',
    edges:current.edges.filter(edge => edge.resolution === 'external')};
  assert.deepEqual(compareReviews(previous,current).map(change => change.status), ['unknown','unknown']);
});
