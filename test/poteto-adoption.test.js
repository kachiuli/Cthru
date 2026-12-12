import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

import { scanRepository } from '../src/analysis/scanner.js';
import { runPotetoCli } from '../src/poteto-cli.js';
import {
  buildAdoptionPlan,
  checkPotetoSync,
  createFilePatch,
} from '../src/server/poteto-adoption.js';
import { authorityPassageFingerprint, loadPotetoProject } from '../src/server/poteto-project.js';
import { parseRule } from '../src/server/rules.js';

const exec = promisify(execFile);

test('init inventories every category with resumable counts pinned to the checkout', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-inventory-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'tests'));
  const filenames = Array.from({ length: 125 }, (_, n) => 'tests/test-' + String(n).padStart(3, '0') + '.js');
  await Promise.all(filenames.map(file => writeFile(path.join(root, file), 'export {};')));
  const scripts = Object.fromEntries(Array.from({ length: 101 }, (_, n) => ['lint-' + n, 'echo example']));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'sample', scripts }));
  const args = ['init', '--repo', root];
  const first = await runPotetoCli(args);
  const page = first.inventory.pages.tests;
  assert.deepEqual(page, { offset: 0, limit: 100, total: 125, returned: 100, remaining: 25, nextOffset: 100 });
  assert.equal(first.inventory.truncated, true);
  assert.equal(first.inventory.inventoryTruncated, false);
  assert.equal(first.inventory.pages.lintScripts.total, 101);
  const continuation = [...args, '--offset', String(page.nextOffset), '--snapshot', first.snapshotRevision];
  const last = await runPotetoCli(continuation);
  assert.equal(last.inventory.pages.tests.nextOffset, null);
  assert.equal(last.inventory.pages.tests.returned, 25);
  assert.deepEqual([...first.inventory.tests, ...last.inventory.tests], filenames);
  assert.deepEqual(last.inventory.lintScripts.map(script => script.name), ['lint-100']);
  await writeFile(path.join(root, filenames[0]), 'export const changed = true;');
  await assert.rejects(runPotetoCli(continuation), { code: 'SNAPSHOT_STALE' });
});
const ruleRaw = `id: web-storage
title: Web storage stays behind the service
requirement: Web code must access storage through its service interface.
categories: [Codebase, Static analysis, Verification, Prose]
scope:
  include: [src/**]
  exclude: [src/*.test.js]
rationale: Keep persistence behavior behind one interface.
check:
  kind: forbid-import
  targets: [src/storage/**]
instructions:
  implement: Use the storage service interface.
  review: Check for direct storage imports.
`;

async function git(root, args) {
  return exec('git', args, { cwd: root, windowsHide: true });
}

async function applyPatch(root, patch) {
  const filename = path.join(path.dirname(root), `poteto-${Date.now()}-${Math.random()}.patch`);
  await writeFile(filename, patch);
  try {
    await git(root, ['apply', '--whitespace=nowarn', filename]);
  } finally {
    await rm(filename, { force: true });
  }
}

async function context(root, localRules = []) {
  const snapshot = await scanRepository(root);
  const project = await loadPotetoProject(root, snapshot);
  return {
    root,
    snapshot,
    project: project.profile,
    rules: project.rules,
    localRules,
  };
}

test('adoption produces an idempotent patch that survives fresh clones and reports projection drift', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-adopt-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'origin');
  await mkdir(repository);
  await git(repository, ['init', '--initial-branch=main']);
  await git(repository, ['config', 'core.autocrlf', 'false']);
  await mkdir(path.join(repository, 'docs'));
  await mkdir(path.join(repository, 'src'));
  await writeFile(path.join(repository, 'package.json'), JSON.stringify({
    name: '@example/portable-poteto',
    scripts: { lint: 'eslint .', test: 'node --test' },
  }, null, 2) + '\n');
  await writeFile(path.join(repository, 'docs', 'architecture.md'), '# Architecture\n');
  await writeFile(path.join(repository, 'src', 'read.js'), 'export const read = () => 1;\n');
  await writeFile(path.join(repository, 'src', 'read.test.js'), 'import { read } from "./read.js";\n');
  await writeFile(path.join(repository, 'eslint.config.js'), 'export default [];\n');
  const manual = '# Team instructions\r\n\r\nLine one stays byte-for-byte.\r\nLine two stays.\r\nLine three stays.\r\nLine four stays.\r\nLine five stays.\r\nKeep this paragraph.\r\n';
  await writeFile(path.join(repository, 'AGENTS.md'), manual);

  const localRule = { name: 'web-storage.yaml', raw: ruleRaw, rule: parseRule(ruleRaw) };
  const initial = await context(repository, [localRule]);
  const plan = await buildAdoptionPlan(initial, {
    agents: ['codex', 'claude'],
    authority: ['docs/architecture.md'],
    promote: ['web-storage'],
  });

  assert.equal(plan.noChanges, false);
  assert.equal(plan.profile.projectId, 'example-portable-poteto');
  assert.deepEqual(plan.inventory.lintScripts.map(item => item.name), ['lint']);
  assert.match(plan.suggestedLintScript, /poteto:check/);
  assert.match(plan.investigationPrompt, /at most three source-backed Poteto rules/);
  assert.match(plan.patch, /new file mode 100644/);
  assert.doesNotMatch(plan.patch, /Line one stays byte-for-byte/);
  await assert.rejects(stat(path.join(repository, '.poteto')), { code: 'ENOENT' });

  await applyPatch(repository, plan.patch);
  const agentsText = await readFile(path.join(repository, 'AGENTS.md'), 'utf8');
  assert.match(agentsText, /# Team instructions/);
  assert.match(agentsText, /Keep this paragraph/);
  assert.equal((await readFile(path.join(repository, 'AGENTS.md'))).subarray(0, Buffer.byteLength(manual)).toString(), manual);
  assert.match(agentsText, /node \.\/node_modules\/cthru\/src\/cli\.js/);
  assert.match(await readFile(path.join(repository, 'CLAUDE.md'), 'utf8'), /Poteto project rules for Claude Code/);

  const reopened = await context(repository, [localRule]);
  const repeated = await buildAdoptionPlan(reopened, { promote: ['web-storage'] });
  assert.equal(repeated.noChanges, true);
  assert.equal((await checkPotetoSync(reopened)).ok, true);

  await git(repository, ['add', '.']);
  await git(repository, ['-c', 'user.name=Cthru Test', '-c', 'user.email=cthru@example.test', 'commit', '-m', 'adopt Poteto']);
  const firstClone = path.join(temporary, 'clone-one');
  const secondClone = path.join(temporary, 'clone-two');
  await git(temporary, ['clone', repository, firstClone]);
  await git(temporary, ['-c', 'core.autocrlf=true', 'clone', repository, secondClone]);
  const first = await context(firstClone);
  const second = await context(secondClone);
  const firstStatus = await checkPotetoSync(first);
  const secondStatus = await checkPotetoSync(second);
  assert.equal(firstStatus.ok, true);
  assert.equal(secondStatus.ok, true);
  assert.equal(firstStatus.profileHash, secondStatus.profileHash);

  const changed = ruleRaw.replace('Use the storage service interface.', 'Use only the documented storage service interface.');
  await writeFile(path.join(firstClone, '.poteto', 'rules', 'web-storage.yaml'), changed);
  const changedContext = await context(firstClone);
  const drift = await checkPotetoSync(changedContext);
  assert.equal(drift.ok, false);
  assert.deepEqual(drift.files.map(file => file.path).sort(), ['AGENTS.md', 'CLAUDE.md']);
  await applyPatch(firstClone, drift.patch);
  assert.equal((await checkPotetoSync(changedContext)).ok, true);

  const profilePath = path.join(firstClone, '.poteto', 'project.yaml');
  const codexOnly = (await readFile(profilePath, 'utf8')).replace(/  - claude\r?\n/, '');
  await writeFile(profilePath, codexOnly);
  const codexContext = await context(firstClone);
  const removal = await checkPotetoSync(codexContext);
  assert.equal(removal.ok, false);
  assert.deepEqual(removal.files.map(file => file.path).sort(), ['AGENTS.md', 'CLAUDE.md']);
  await applyPatch(firstClone, removal.patch);
  assert.equal(await readFile(path.join(firstClone, 'CLAUDE.md'), 'utf8'), '');
  assert.equal((await checkPotetoSync(codexContext)).ok, true);
});

test('changing a cited authority passage makes agent projections visibly stale', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-authority-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto', 'rules'), { recursive: true });
  await mkdir(path.join(root, 'docs'));
  const text = '# Architecture\nUse the storage service.\n';
  await writeFile(path.join(root, 'package.json'), '{"name":"authority-sync"}\n');
  await writeFile(path.join(root, 'docs', 'architecture.md'), text);
  await writeFile(path.join(root, '.poteto', 'project.yaml'), 'schemaVersion: 1\nprojectId: authority-sync\nauthority: [docs/architecture.md]\nagents: [codex]\nci: advisory\n');
  await writeFile(path.join(root, '.poteto', 'rules', 'web-storage.yaml'), `${ruleRaw}authority:\n  - path: docs/architecture.md\n    startLine: 2\n    endLine: 2\n    fingerprint: ${authorityPassageFingerprint(text, 2)}\n`);
  const initial = await context(root);
  const plan = await buildAdoptionPlan(initial);
  await applyPatch(root, plan.patch);
  assert.equal((await checkPotetoSync(await context(root))).ok, true);
  await writeFile(path.join(root, 'docs', 'architecture.md'), text.replace('Use', 'Prefer'));
  const changed = await context(root);
  assert.equal(changed.rules[0].authorityReview[0].status, 'changed');
  const sync = await checkPotetoSync(changed);
  assert.equal(sync.ok, false);
  assert.deepEqual(sync.files.map(file => file.path), ['AGENTS.md']);
});

test('adoption refuses to rewrite binary agent files and the patch renderer preserves missing newlines', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-protect-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, 'subject');
  await mkdir(repository);
  await writeFile(path.join(repository, 'package.json'), '{"name":"protected"}\n');
  await writeFile(path.join(repository, 'AGENTS.md'), Buffer.from([0, 1, 2, 3]));
  const base = await context(repository);
  const plan = await buildAdoptionPlan(base, { agents: ['codex'] });
  assert.match(plan.warnings.join(' '), /not a supported text file/);
  assert.equal(plan.files.some(file => file.path === 'AGENTS.md'), false);
  assert.match(plan.patch, /\.poteto\/project\.yaml/);

  const source = path.join(temporary, 'patch-source');
  await mkdir(source);
  await git(source, ['init']);
  await git(source, ['config', 'core.autocrlf', 'false']);
  await writeFile(path.join(source, 'note.txt'), 'manual text');
  const patch = createFilePatch('note.txt', 'manual text', 'manual text\nmanaged line\n');
  await applyPatch(source, patch);
  assert.equal(await readFile(path.join(source, 'note.txt'), 'utf8'), 'manual text\nmanaged line\n');
});

test('adoption refuses reversed or duplicated managed markers', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-markers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'package.json'), '{"name":"bad-markers"}\n');
  await writeFile(path.join(root, 'AGENTS.md'), [
    '# Instructions',
    '<!-- poteto:end -->',
    'Manual guidance.',
    '<!-- poteto:begin -->',
    '',
  ].join('\n'));
  const reversed = await buildAdoptionPlan(await context(root), { agents: ['codex'] });
  assert.match(reversed.warnings.join(' '), /one begin marker before one end marker/i);
  assert.match(reversed.warnings.join(' '), /AGENTS\.md:.*begin marker at line 4.*end marker at line 2/i);
  assert.equal(reversed.files.some(file => file.path === 'AGENTS.md'), false);

  await writeFile(path.join(root, 'AGENTS.md'), [
    '<!-- poteto:begin -->', '<!-- poteto:begin -->', 'Managed', '<!-- poteto:end -->', '',
  ].join('\n'));
  const duplicated = await buildAdoptionPlan(await context(root), { agents: ['codex'] });
  assert.match(duplicated.warnings.join(' '), /malformed or duplicated/i);
  assert.match(duplicated.warnings.join(' '), /AGENTS\.md:.*begin markers at lines 1, 2.*end marker at line 4/i);
  assert.equal(duplicated.files.some(file => file.path === 'AGENTS.md'), false);
});

test('adoption warns before emitting a profile that names missing authority', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-missing-authority-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'package.json'), '{"name":"missing-authority"}\n');
  const plan = await buildAdoptionPlan(await context(root), {
    authority: ['docs/missing.md'],
  });
  assert.deepEqual(plan.profile.authority, ['docs/missing.md']);
  assert.match(plan.warnings.join(' '), /Authority document docs\/missing\.md does not exist/);
  assert.match(plan.patch, /docs\/missing\.md/);
});

test('adoption refuses to promote a rule whose cited authority is outside the profile', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-undeclared-authority-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'docs'));
  await writeFile(path.join(root, 'package.json'), '{"name":"undeclared-authority"}\n');
  const authorityText = '# Architecture\nUse a service.\n';
  await writeFile(path.join(root, 'docs', 'architecture.md'), authorityText);
  const raw = `${ruleRaw}authority:\n  - path: docs/architecture.md\n    startLine: 2\n    endLine: 2\n    fingerprint: ${authorityPassageFingerprint(authorityText, 2)}\n`;
  const localRule = {name:'web-storage.yaml',raw,rule:parseRule(raw)};
  await assert.rejects(
    buildAdoptionPlan(await context(root,[localRule]),{promote:['web-storage']}),
    /authority.*docs\/architecture\.md.*not declared|docs\/architecture\.md.*authority/i
  );
  const accepted = await buildAdoptionPlan(await context(root,[localRule]),{
    promote:['web-storage'],authority:['docs/architecture.md'],
  });
  assert.match(accepted.patch,/web-storage\.yaml/);
});

test('portable IDs remain stable, inferred numeric names become valid, and stale drafts cannot be promoted', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-ids-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repository = path.join(temporary, '123-subject');
  await mkdir(repository);
  await mkdir(path.join(repository, 'src'));
  await writeFile(path.join(repository, 'package.json'), '{"name":"123-tools"}\n');
  await writeFile(path.join(repository, 'src', 'index.js'), 'export const value = 1;\n');
  const rules = ['web.read', 'web-read', 'web_read'].map(id => {
    const raw = ruleRaw.replace('web-storage', id);
    return { name: `${id}.yaml`, raw, rule: parseRule(raw) };
  });
  const initial = await context(repository, rules);
  const plan = await buildAdoptionPlan(initial, {
    promote: rules.map(item => item.rule.id),
  });
  assert.equal(plan.profile.projectId, 'project-123-tools');
  assert.deepEqual(
    plan.files.filter(file => file.kind === 'promoted-rule').map(file => file.path).sort(),
    [
      '.poteto/rules/web-read.yaml',
      '.poteto/rules/web.read.yaml',
      '.poteto/rules/web_read.yaml',
    ]
  );
  const injected = {
    ...rules[0],
    raw: rules[0].raw.replace('categories:', 'categories: ['),
  };
  const unsafe = { ...initial, localRules: [injected] };
  await assert.rejects(
    buildAdoptionPlan(unsafe, { promote: ['web.read'] }),
    /stale or has an unvalidated draft|does not match/
  );

  await applyPatch(repository, plan.patch);
  const profilePath = path.join(repository, '.poteto', 'project.yaml');
  const editedProfile = (await readFile(profilePath, 'utf8'))
    .replace('projectId: project-123-tools', 'projectId: team.core_v1');
  await writeFile(profilePath, editedProfile);
  const adopted = await context(repository);
  const preserved = await buildAdoptionPlan(adopted);
  assert.equal(preserved.profile.projectId, 'team.core_v1');
  assert.equal(preserved.files.some(file => file.kind === 'profile'), false);
});

test('promoting a local ID cannot replace the rule already stored under that filename', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-owner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto', 'rules'), { recursive: true });
  await writeFile(path.join(root, '.poteto', 'project.yaml'), 'schemaVersion: 1\nprojectId: owner\n');
  const target = path.join(root, '.poteto', 'rules', 'web-storage.yaml');
  const original = ruleRaw.replace('id: web-storage', 'id: original-boundary');
  await writeFile(target, original);
  const current = await context(root, [{ raw: ruleRaw, rule: parseRule(ruleRaw) }]);
  await assert.rejects(buildAdoptionPlan(current, { promote: ['web-storage'] }), error =>
    error.message.includes('original-boundary') && error.message.includes('web-storage.yaml'));
  assert.equal(await readFile(target, 'utf8'), original);
});
