import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  instructionsForPath,
  instructionsForPaths,
  authorityPassageFingerprint,
  loadPotetoProject,
  parsePotetoProfile,
  PotetoProjectError,
} from '../src/server/poteto-project.js';
import { parseRule } from '../src/server/rules.js';
import { createWorkspace, readSavedCheckout } from '../src/server/workspace.js';

const snapshot = {
  revision: 'snapshot:profile',
  dependencyResolutionComplete: true,
  files: [
    { id: 'file:web', path: 'apps/web/current.ts', supported: true, symbols: [] },
    { id: 'file:test', path: 'apps/web/current.test.ts', supported: true, symbols: [] },
    { id: 'file:guide', path: 'docs/architecture.md', supported: false, symbols: [] },
  ],
  packages: [
    { id: 'package:root', name: 'root', path: '.', fileIds: ['file:guide'] },
    { id: 'package:web', name: 'web', path: 'apps/web', fileIds: ['file:web', 'file:test'] },
  ],
  components: [
    { id: 'component:root', name: 'root', path: '.', fileIds: ['file:guide'] },
    { id: 'component:web', name: 'web', path: 'apps/web', fileIds: ['file:web', 'file:test'] },
  ],
  edges: [],
};

const ruleText = `id: web-storage
title: Use the storage interface
requirement: Web source must access storage through its interface.
categories: [Codebase, Static analysis, Verification, Prose]
scope:
  include: [apps/web/**]
  exclude: ["**/*.test.ts"]
rationale: Keep storage replaceable.
check:
  kind: forbid-import
  targets: [apps/storage/**]
evidence: [docs/architecture.md]
instructions:
  implement: Import the storage interface and preserve its error contract.
  review: Check for direct storage implementation imports.
  test: Exercise the behavior through the storage interface.
`;

test('portable profile loads repository rules and task instructions for prospective paths', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-profile-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto', 'rules'), { recursive: true });
  await mkdir(path.join(root, 'docs'));
  await writeFile(path.join(root, 'docs', 'architecture.md'), 'Current architecture authority.');
  await writeFile(path.join(root, '.poteto', 'project.yaml'), `schemaVersion: 1
projectId: portable-project
authority: [docs/architecture.md]
agents: [codex, claude]
ci: new
`);
  await writeFile(path.join(root, '.poteto', 'rules', 'web-storage.yaml'), ruleText);

  const project = await loadPotetoProject(root, { ...snapshot, root });
  assert.equal(project.present, true);
  assert.equal(project.profile.projectId, 'portable-project');
  assert.equal(project.profile.ci, 'new');
  assert.deepEqual(project.errors, []);
  assert.equal(project.rules[0].source, 'project');
  assert.equal(project.rules[0].readOnly, true);

  const prospective = instructionsForPath(snapshot, project.rules, 'apps/web/new-screen.ts', 'implement');
  assert.equal(prospective.matches.length, 1);
  assert.equal(prospective.matches[0].ruleId, 'web-storage');
  assert.match(prospective.matches[0].reason, /apps\/web\/\*\*/);
  assert.match(prospective.matches[0].instruction, /storage interface/);
  const excluded = instructionsForPath(snapshot, project.rules, 'apps/web/new-screen.test.ts', 'implement');
  assert.equal(excluded.matches.length, 0);
  assert.equal(excluded.excluded[0].instruction, null);
  assert.match(excluded.excluded[0].reason, /Excluded/);
});

test('authority passages keep project rules reviewable when guidance changes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-passage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto', 'rules'), { recursive: true });
  await mkdir(path.join(root, 'docs'));
  const authority = 'Overview\nWeb code uses the storage boundary.\nUnrelated notes.\n';
  await writeFile(path.join(root, 'docs', 'architecture.md'), authority);
  await writeFile(path.join(root, '.poteto', 'project.yaml'), `schemaVersion: 1\nprojectId: passage-project\nauthority: [docs/architecture.md]\nagents: [codex]\nci: advisory\n`);
  const fingerprint = authorityPassageFingerprint(authority, 2, 2);
  const rule = `${ruleText}examples:\n  allowed: [Import the public storage interface.]\n  forbidden: [Import a storage implementation file.]\nauthority:\n  - path: docs/architecture.md\n    startLine: 2\n    endLine: 2\n    fingerprint: ${fingerprint}\n`;
  await writeFile(path.join(root, '.poteto', 'rules', 'web-storage.yaml'), rule);
  let project = await loadPotetoProject(root, { ...snapshot, root });
  assert.equal(project.rules[0].authorityReview[0].status, 'current');
  assert.deepEqual(project.rules[0].rule.examples.allowed, ['Import the public storage interface.']);
  assert.equal(instructionsForPath(snapshot, project.rules, 'apps/web/new.ts', 'implement').matches[0].authorityReview[0].status, 'current');

  await writeFile(path.join(root, 'docs', 'architecture.md'), authority.replace('uses', 'may bypass'));
  project = await loadPotetoProject(root, { ...snapshot, root }, project);
  assert.equal(project.rules[0].stale, false, 'guidance drift is a review warning, not an invalid rule');
  assert.equal(project.rules[0].authorityReview[0].status, 'changed');
  assert.notEqual(project.rules[0].authorityReview[0].currentFingerprint, fingerprint);
});

test('profile parsing rejects unsafe adapters, fields, and authority paths', () => {
  assert.throws(
    () => parsePotetoProfile(`schemaVersion: 2
projectId: Demo Project
authority: [../outside.md]
agents: [unknown]
ci: execute
command: npm test
`),
    (error) => error instanceof PotetoProjectError &&
      error.errors.some((message) => /schemaVersion/.test(message)) &&
      error.errors.some((message) => /unsafe/.test(message)) &&
      error.errors.some((message) => /Unsupported agent/.test(message)) &&
      error.errors.some((message) => /Unknown profile field/.test(message))
  );
});

test('project scan settings validate partial overrides and retain the team scope', () => {
  const base = 'schemaVersion: 1\nprojectId: team\n';
  assert.deepEqual(parsePotetoProfile(base + 'scan: { scope: ["src/**"] }').scan, {scope:['src/**']});
  for (const value of ['{budgetMiB: 513}', '{maxFiles: 100001}', '{scope: ["../outside"]}', '[]', '{}', '{unknown: true}', '{scope: null}']) {
    assert.throws(() => parsePotetoProfile(base + 'scan: ' + value), PotetoProjectError);
  }
});

test('instruction batches agree with singles and flag conflicts on new paths only where both rules apply', () => {
  const forbid = parseRule(ruleText.replace('apps/storage/**', 'docs/**'));
  const allow = { ...forbid, id: 'allow-storage', check: {kind:'allow-import',targets:['docs/**']},
    exclude: ['**/*.test.ts', '**/separate.ts'] };
  const paths = ['apps/web/current.ts', 'apps/web/prospective.ts', 'apps/web/new.test.ts', 'apps/web/separate.ts'];
  const entries = [{rule:allow}, {rule:forbid}];
  const batch = instructionsForPaths(snapshot, entries, paths, 'implement');
  assert.deepEqual(batch, paths.map(file => instructionsForPath(snapshot, entries, file, 'implement')));
  assert.deepEqual(batch[0].conflicts[0].sourceFileIds, ['file:web']);
  assert.deepEqual(batch[1].conflicts[0].sourceFileIds, []);
  assert.deepEqual(batch[1].conflicts[0].targetFileIds, ['file:guide']);
  assert.deepEqual(batch[1].matches[1].conflictingRuleIds, ['allow-storage']);
  assert.equal(batch[2].conflicts.length, 0);
  assert.equal(batch[3].conflicts.length, 0);
  assert.throws(() => instructionsForPaths(snapshot, entries, Array(33).fill(paths[0]), 'review'), /32/);
});

test('path instructions validate paths even without rules and keep stale rules advisory', () => {
  for (const unsafe of ['../outside.ts', 'apps/../outside.ts', 'C:/outside.ts', '\\\\server\\share.ts', 'apps/web/\0bad.ts']) {
    assert.throws(() => instructionsForPath(snapshot, [], unsafe, 'implement'), /safe repository-relative/);
  }
  assert.throws(() => instructionsForPath(snapshot, [], 'apps/web/new.ts', 'deploy'), /task must be/);
  const stale = [{ source: 'project', stale: true, rule: parseRule(ruleText) }];
  const result = instructionsForPath(snapshot, stale, 'apps/web/new.ts', 'review');
  assert.equal(result.matches.length, 0);
  assert.equal(result.uncertain[0].instruction, null);
  assert.match(result.uncertain[0].reason, /advisory/);
});

test('prospective scope uses the nearest package and exact component ownership', () => {
  const base = parseRule(ruleText);
  const entry = (id, include, exclude = []) => ({
    source: 'project',
    stale: false,
    rule: { ...base, id, include, exclude },
  });
  const result = instructionsForPath(snapshot, [
    entry('root-package', ['package:root']),
    entry('web-package', ['package:web']),
    entry('root-component', ['component:root']),
    entry('web-component', ['component:web']),
  ], 'apps/web/future.ts', 'implement');
  assert.deepEqual(result.matches.map((item) => item.ruleId), ['web-package', 'web-component']);

  const stableExclusion = entry('specific-exclusion', ['apps/web/**'], ['file:web']);
  assert.equal(
    instructionsForPath(snapshot, [stableExclusion], 'apps/web/current.ts', 'implement').excluded.length,
    1
  );
  const prospective = instructionsForPath(snapshot, [stableExclusion], 'apps/web/future.ts', 'implement');
  assert.equal(prospective.matches.length, 1);
  assert.equal(prospective.uncertain.length, 0);
});

test('missing rule directory is a valid empty portable profile', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-empty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto'), { recursive: true });
  await writeFile(path.join(root, '.poteto', 'project.yaml'), `schemaVersion: 1
projectId: empty-project
authority: []
agents: [codex]
ci: advisory
`);
  const project = await loadPotetoProject(root, { ...snapshot, root, files: [] });
  assert.deepEqual(project.rules, []);
  assert.deepEqual(project.errors, []);
});

test('missing declared authority leaves project instructions advisory', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-authority-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto', 'rules'), { recursive: true });
  await writeFile(path.join(root, '.poteto', 'project.yaml'), `schemaVersion: 1
projectId: missing-authority
authority: [docs/missing.md]
agents: [codex]
ci: advisory
`);
  await writeFile(path.join(root, '.poteto', 'rules', 'web-storage.yaml'), ruleText);
  const project = await loadPotetoProject(root, { ...snapshot, root });
  assert.ok(project.errors.some((message) => /docs[/\\]missing\.md/.test(message)));
  assert.equal(project.rules[0].stale, true);
  const delivered = instructionsForPath(snapshot, project.rules, 'apps/web/new.ts', 'implement');
  assert.equal(delivered.matches.length, 0);
  assert.equal(delivered.uncertain[0].instruction, null);
});

test('workspace uses project rules authoritatively and retains last valid rules after an invalid edit', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-workspace-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const subject = path.join(root, 'subject');
  const store = path.join(root, 'analysis');
  await mkdir(path.join(subject, '.poteto', 'rules'), { recursive: true });
  await mkdir(path.join(subject, 'apps', 'web'), { recursive: true });
  await mkdir(path.join(subject, 'docs'));
  await writeFile(path.join(subject, 'apps', 'web', 'current.ts'), 'export const current = true;\n');
  await writeFile(path.join(subject, 'docs', 'architecture.md'), 'Current authority.\n');
  const profilePath = path.join(subject, '.poteto', 'project.yaml');
  await writeFile(profilePath, `schemaVersion: 1
projectId: workspace-project
authority: [docs/architecture.md]
agents: [codex]
ci: advisory
`);
  await writeFile(path.join(subject, '.poteto', 'rules', 'web-storage.yaml'), ruleText);

  const workspace = createWorkspace(store);
  let state = await workspace.scan(subject);
  assert.equal(state.potetoProject.profile.projectId, 'workspace-project');
  assert.equal(state.rules.length, 1);
  assert.equal(state.rules[0].source, 'project');
  await assert.rejects(
    workspace.saveRule(ruleText.replace('Use the storage interface', 'Edit the storage interface'), 'web-storage.yaml', ruleText),
    (error) => error.code === 'PROJECT_RULE_READ_ONLY'
  );

  const profileRevision = state.snapshot.revision;
  await writeFile(profilePath, `schemaVersion: 1
projectId: workspace-project
authority: [docs/architecture.md]
agents: [claude]
ci: advisory
`);
  state = await workspace.reloadRules();
  assert.notEqual(state.snapshot.revision, profileRevision);
  assert.deepEqual(state.potetoProject.profile.agents, ['claude']);

  const saved = await readSavedCheckout(subject, store);
  assert.equal(saved.state.potetoProject.profile.projectId, 'workspace-project');
  assert.match(saved.rulesDirectory, /rules$/);
  await writeFile(path.join(saved.rulesDirectory, 'local-copy.yaml'), ruleText.replaceAll('\n', '\r\n'));
  state = await workspace.reloadRules();
  assert.equal(state.rules.length, 1);
  assert.ok(!state.ruleErrors.some((message) => /remains authoritative/.test(message)));
  await writeFile(
    path.join(saved.rulesDirectory, 'local-copy.yaml'),
    ruleText.replace('Keep storage replaceable.', 'A conflicting local rationale.')
  );
  state = await workspace.reloadRules();
  assert.equal(state.rules.length, 1);
  assert.equal(state.rules[0].source, 'project');
  assert.ok(state.ruleErrors.some((message) => /remains authoritative/.test(message)));

  await writeFile(profilePath, 'schemaVersion: nope\n');
  state = await workspace.refresh();
  assert.equal(state.potetoProject.profile.projectId, 'workspace-project');
  assert.equal(state.rules[0].source, 'project');
  assert.equal(state.rules[0].stale, true);
  assert.ok(state.potetoProject.errors.some((message) => /schemaVersion/.test(message)));

  const reopened = createWorkspace(store);
  await reopened.initialize(subject);
  assert.equal(reopened.state().rules[0].stale, true);
});
