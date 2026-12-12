import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  PotetoCheckError,
  capturePotetoBaseline,
  potetoCheck,
  potetoReview,
  readPotetoBaseline,
} from '../src/server/poteto-check.js';
import { parseRule } from '../src/server/rules.js';
import { scanRepository } from '../src/analysis/scanner.js';

const run = promisify(execFile);

function subject(edges, coverage = {}) {
  return {
    revision: 'snapshot:current',
    files: [
      { id: 'file:app', path: 'src/app.js', supported: true },
      { id: 'file:other', path: 'src/other.js', supported: true },
      { id: 'file:target', path: 'src/internal/target.js', supported: true },
    ],
    components: [],
    packages: [],
    edges,
    coverage: { inventoriedFiles: 3, parsedFiles: 3, skippedByLimit: 0, skippedByError: 0, ...coverage },
  };
}

const boundary = parseRule(`
id: internal-boundary
title: Keep internal code private
requirement: Application files cannot import internal implementation files.
categories: [Codebase, Static analysis]
scope: { include: [src/*.js], exclude: [] }
rationale: Callers use the public interface.
check: { kind: forbid-import, targets: [src/internal/**] }
`);

const violation = {
  id: 'edge:app-target', sourceId: 'file:app', targetId: 'file:target',
  specifier: './internal/target.js', kind: 'import', typeOnly: false,
  moduleLoad: 'runtime', line: 1, resolution: 'internal',
};

test('check separates accepted debt, newly introduced findings, unresolved evidence, and advisory status', () => {
  const base = { snapshot: subject([violation]), rules: [boundary], project: { projectId: 'demo', ci: 'advisory' } };
  const advisory = potetoCheck(base);
  assert.equal(advisory.status, 'findings');
  assert.equal(advisory.exitCode, 0);
  assert.equal(advisory.introduced.total, 1);
  assert.equal(advisory.confirmed.items[0].selectionKind, 'edge');
  assert.equal(advisory.rollout.stage, 'advisory');
  assert.equal(advisory.rollout.next, 'new');
  assert.equal(advisory.rollout.promotionReady, false);

  const baseline = capturePotetoBaseline(base);
  const accepted = potetoCheck({ ...base, baseline, project: { projectId: 'demo', ci: 'new' } });
  assert.equal(accepted.existing.total, 1);
  assert.equal(accepted.introduced.total, 0);
  assert.equal(accepted.gateFailed, false);
  assert.equal(accepted.rollout.stage, 'new');
  assert.equal(accepted.rollout.promotionReady, false);
  assert.match(accepted.rollout.reasons.join(' '), /1 confirmed finding/);
  assert.equal(potetoCheck({ ...base, baseline }, { failOn: 'all' }).gateFailed, true);
  assert.equal(potetoCheck({ ...base, baseline }).rollout.promotionReady, true);
  const noChecks = potetoCheck({ ...base, rules: [] });
  assert.equal(noChecks.rollout.promotionReady, false);
  assert.match(noChecks.rollout.reasons.join(' '), /deterministic rule/);

  const another = { ...violation, id: 'edge:other-target', sourceId: 'file:other', line: 2 };
  const changed = potetoCheck({ ...base, snapshot: subject([violation, another]), baseline, project: { projectId: 'demo', ci: 'new' } });
  assert.equal(changed.introduced.total, 1);
  assert.equal(changed.exitCode, 4);

  const missing = { ...violation, targetId: null, resolution: 'unresolved' };
  const incomplete = potetoCheck({ ...base, snapshot: subject([missing]), baseline, project: { projectId: 'demo', ci: 'new' } });
  assert.equal(incomplete.resolved.total, 0);
  assert.equal(incomplete.uncertain.total, 1);
  assert.equal(incomplete.unresolved.total, 1);
  assert.equal(incomplete.exitCode, 2);
});

test('an enforced deterministic rule with no governed files is incomplete', () => {
  const emptyScope = parseRule(`
id: future-boundary
title: Future boundary
requirement: Future files cannot import internal implementation files.
categories: [Codebase, Static analysis]
scope: { include: [future/**/*.js], exclude: [] }
rationale: Do not silently disable this policy when its folder moves.
check: { kind: forbid-import, targets: [src/internal/**] }
`);
  const result = potetoCheck({
    snapshot: subject([]),
    rules: [emptyScope],
    project: { projectId: 'demo', ci: 'all' },
  });
  assert.equal(result.status, 'incomplete');
  assert.equal(result.exitCode, 2);
  assert.equal(result.gateFailed, false);
  assert.equal(result.coverage.evaluatedSubjects, 0);
  assert.equal(result.incompleteRules.total, 1);
  assert.equal(result.incompleteRules.items[0].ruleId, 'future-boundary');
  assert.match(result.incompleteRules.items[0].reason, /no governed files/i);
});

test('changed deterministic rules cannot inherit accepted debt by finding ID alone', () => {
  const base = { snapshot: subject([violation]), rules: [boundary], project: { projectId: 'demo' } };
  const baseline = capturePotetoBaseline(base);
  const changedRule = {
    ...boundary,
    exclude: ['unrelated/**'],
  };
  const result = potetoCheck({
    ...base,
    rules: [changedRule],
    baseline,
    project: { projectId: 'demo', ci: 'new' },
  });
  assert.notEqual(result.confirmed.items[0].ruleFingerprint, baseline.findings[0].ruleFingerprint);
  assert.equal(result.existing.total, 0);
  assert.equal(result.introduced.total, 1);
  assert.equal(result.gateFailed, true);
  assert.equal(result.exitCode, 4);
});

test('scanner skips outside every governed scope do not block an otherwise complete gate', () => {
  const snapshot = subject([]);
  snapshot.files.push({
    id: 'file:vendor-big', path: 'vendor/big.js', supported: false, analysisStatus: 'skipped-limit',
  });
  snapshot.coverage = {
    ...snapshot.coverage,
    inventoriedFiles: snapshot.files.length,
    skippedByLimit: 1,
  };
  const result = potetoCheck({
    snapshot,
    rules: [boundary],
    project: { projectId: 'demo', ci: 'all' },
  });
  assert.equal(result.coverage.skippedFiles, 1);
  assert.equal(result.coverage.inventoryTruncated, false);
  assert.equal(result.status, 'clear');
  assert.equal(result.exitCode, 0);

  const governedSkipped = structuredClone(snapshot);
  governedSkipped.files = governedSkipped.files.map((file) =>
    file.id === 'file:app' ? { ...file, supported: false, analysisStatus: 'skipped-limit' } : file
  );
  governedSkipped.coverage.skippedByLimit = 2;
  const incomplete = potetoCheck({
    snapshot: governedSkipped,
    rules: [boundary],
    project: { projectId: 'demo', ci: 'all' },
  });
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.exitCode, 2);
});

test('natural-language and allow-import rules do not turn unevaluated evidence into a failed gate', () => {
  const prose = parseRule(`
id: explain-result
title: Explain the result
requirement: Results have a user-facing explanation.
categories: [Prose]
scope: { include: [src/*.js] }
rationale: Readers need context.
`);
  const permission = parseRule(`
id: allow-target
title: Permit the target
requirement: Application files may import the selected target.
categories: [Static analysis]
scope: { include: [src/*.js] }
rationale: This is an explicit exception.
check: { kind: allow-import, targets: [src/internal/**] }
`);
  const result = potetoCheck({ snapshot: subject([]), rules: [prose, permission], project: { projectId: 'demo', ci: 'all' } });
  assert.equal(result.status, 'not-evaluated');
  assert.equal(result.exitCode, 0);
  assert.equal(result.coverage.deterministicRules, 0);
  assert.equal(result.coverage.guidanceOnlyRules, 2);
});

test('headless checks expose contradictory rules and enforced profiles reject the policy', () => {
  const permission = parseRule(`
id: allow-internal
title: Permit internal imports
requirement: Application files may import internal implementation files.
categories: [Static analysis]
scope: { include: [src/*.js] }
rationale: This is an explicit exception.
check: { kind: allow-import, targets: [src/internal/**] }
`);
  const result = potetoCheck({
    snapshot: subject([]),
    rules: [boundary, permission],
    project: { projectId: 'demo', ci: 'all' },
  });
  assert.equal(result.status, 'policy-conflict');
  assert.equal(result.policyValid, false);
  assert.equal(result.exitCode, 2);
  assert.equal(result.conflicts.total, 1);
  assert.deepEqual(result.conflicts.items[0].ruleIds, ['internal-boundary', 'allow-internal']);
  assert.deepEqual(result.conflicts.items[0].sourceFileIds.sort(), ['file:app', 'file:other']);
  assert.deepEqual(result.conflicts.items[0].targetFileIds, ['file:target']);
});

test('review rejects an enforced contradictory profile even without source changes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-conflict-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src', 'internal'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.js'), 'export const app = 1;\n');
  await writeFile(path.join(root, 'src', 'internal', 'target.js'), 'export const target = 1;\n');
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'baseline'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const permission = parseRule(`
id: allow-internal
title: Permit internal imports
requirement: Application files may import internal implementation files.
categories: [Static analysis]
scope: { include: [src/*.js] }
rationale: This is an explicit exception.
check: { kind: allow-import, targets: [src/internal/**] }
`);
  const snapshot = await scanRepository(root);
  const review = await potetoReview(
    { root, snapshot, rules: [boundary, permission], project: { projectId: 'demo', ci: 'all' } },
    { since: head.trim() }
  );
  assert.equal(review.status, 'policy-conflict');
  assert.equal(review.exitCode, 2);
  assert.equal(review.conflicts.total, 1);
});

test('lost baseline coverage stays uncertain when inventory is truncated', () => {
  const base = { snapshot: subject([violation]), rules: [boundary], project: { projectId: 'demo' } };
  const baseline = capturePotetoBaseline(base);
  const result = potetoCheck({ ...base, snapshot: subject([], { inventoryTruncated: true }), baseline, project: { projectId: 'demo', ci: 'new' } });
  assert.equal(result.resolved.total, 0);
  assert.equal(result.uncertain.total, 1);
  assert.equal(result.status, 'incomplete');

  const excluded = subject([]);
  excluded.files = excluded.files.map((file) =>
    file.id === 'file:app' ? { ...file, supported: false, analysisStatus: 'excluded' } : file
  );
  excluded.coverage = { ...excluded.coverage, parsedFiles: 2, excludedFiles: 1 };
  const scoped = potetoCheck({ ...base, snapshot: excluded, baseline, project: { projectId: 'demo', ci: 'new' } });
  assert.equal(scoped.resolved.total, 0);
  assert.equal(scoped.uncertain.total, 1);
  assert.match(scoped.uncertain.items[0].reason, /not-evaluated/i);
});

test('baseline reader is bounded and validates schema', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-baseline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await readPotetoBaseline(root), null);
  await mkdir(path.join(root, '.poteto'));
  await writeFile(path.join(root, '.poteto', 'baseline.json'), JSON.stringify({ schemaVersion: 1, profileId: 'demo', findings: [] }));
  assert.equal((await readPotetoBaseline(root)).profileId, 'demo');
  const raw = await readFile(path.join(root, '.poteto', 'baseline.json'));
  const hash = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
  assert.equal((await readPotetoBaseline(root, hash)).profileId, 'demo');
  await writeFile(path.join(root, '.poteto', 'baseline.json'), JSON.stringify({ schemaVersion: 1, profileId: 'other', findings: [] }));
  await assert.rejects(() => readPotetoBaseline(root, hash), (error) => error.code === 'RULES_STALE' && error.status === 409);
  await assert.rejects(
    () => readPotetoBaseline(root, null),
    (error) => error.code === 'RULES_STALE' && error.status === 409
  );
  await writeFile(path.join(root, '.poteto', 'baseline.json'), '{"schemaVersion":2}');
  await assert.rejects(() => readPotetoBaseline(root), (error) => error instanceof PotetoCheckError && error.code === 'POTETO_BASELINE');
});

test('accepted debt carries reviewable exception ownership without silently expiring', () => {
  const context = { snapshot: subject([violation]), rules: [boundary], project: { projectId: 'demo', ci: 'new' } };
  const captured = capturePotetoBaseline(context);
  captured.findings[0].waiver = {
    reason: 'Migration is tracked separately.', owner: 'storage-team', approvedBy: 'architecture-review',
    issue: 'ARCH-42', reviewAfter: '2020-01-01',
  };
  const result = potetoCheck({ ...context, baseline: captured });
  assert.equal(result.gateFailed, false, 'expiry prompts review but does not silently change the approved gate');
  assert.equal(result.existing.items[0].waiver.owner, 'storage-team');
  assert.equal(result.existing.items[0].waiverStatus, 'review-overdue');
  assert.equal(result.waiversNeedingReview.total, 1);
  assert.throws(() => potetoCheck({ ...context, baseline: {
    ...captured, findings: [{ ...captured.findings[0], waiver: { owner: 'nobody' } }],
  } }), /waiver needs a reason/i);
});

test('captured baselines remain bounded and cannot waive another project findings', async (t) => {
  const edges = Array.from({ length: 2_200 }, (_, index) => ({
    ...violation,
    id: `edge:app-target:${index}`,
    line: index + 1,
  }));
  const context = { snapshot: subject(edges), rules: [boundary], project: { projectId: 'demo', ci: 'new' } };
  const baseline = capturePotetoBaseline(context);
  const raw = JSON.stringify(baseline, null, 2) + '\n';
  assert.ok(Buffer.byteLength(raw) < 1024 * 1024);
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-large-baseline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto'));
  await writeFile(path.join(root, '.poteto', 'baseline.json'), raw);
  const reopened = await readPotetoBaseline(root);
  assert.equal(reopened.findings.length, 2_200);
  const accepted = potetoCheck({ ...context, baseline: reopened });
  assert.equal(accepted.existing.total, 2_200);
  assert.throws(
    () => potetoCheck({ ...context, project: { projectId: 'different', ci: 'new' }, baseline }),
    /different profile/i
  );
  assert.throws(
    () => potetoCheck({ ...context, baseline: { ...baseline, profileId: null } }),
    /no project identity/i
  );
});

test('review includes renames, untracked files, configuration impact, rules, and selections', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal.js';\n");
  await writeFile(path.join(root, 'src', 'internal.js'), 'export const value = 1;\n');
  await writeFile(path.join(root, 'tsconfig.json'), '{}\n');
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'baseline'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  await rename(path.join(root, 'src', 'internal.js'), path.join(root, 'src', 'moved.js'));
  await writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"baseUrl":"."}}\n');
  await run('git', ['add', '-A'], { cwd: root });
  await writeFile(path.join(root, 'src', 'new.js'), 'export const next = 2;\n');

  const snapshot = {
    revision: 'snapshot:review',
    files: [
      { id: 'file:app', path: 'src/app.js', supported: true },
      { id: 'file:moved', path: 'src/moved.js', supported: true },
      { id: 'file:new', path: 'src/new.js', supported: true },
    ],
    components: [], packages: [],
    edges: [{ ...violation, targetId: 'file:moved', specifier: './moved.js' }],
    coverage: { inventoriedFiles: 3, parsedFiles: 3, skippedByLimit: 0, skippedByError: 0 },
  };
  const reviewRule = { ...boundary, include: ['src/*.js'], check: { kind: 'forbid-import', targets: ['src/moved.js'] } };
  const review = await potetoReview({ root, snapshot, rules: [reviewRule], project: { projectId: 'demo' } }, { since: head.trim(), limit: 20 });
  assert.ok(review.changed.items.some((item) => item.status === 'renamed' && item.previousPath === 'src/internal.js'));
  assert.ok(review.changed.items.some((item) => item.status === 'untracked' && item.path === 'src/new.js'));
  assert.equal(review.configurationChanges.total, 1);
  assert.equal(review.affected.total, 3);
  assert.equal(review.affectedRules.total, 1);
  assert.equal(review.confirmed.items[0].selectionId, 'edge:app-target');
  assert.equal(review.staleEvidence.total, 0);
  assert.equal((await readFile(path.join(root, 'src', 'new.js'), 'utf8')), 'export const next = 2;\n');
});

test('review stays incomplete when an affected governed file is outside the parsing scope', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-scoped-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src', 'internal'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.js'), 'export const app = 1;\n');
  await writeFile(path.join(root, 'src', 'internal', 'target.js'), 'export const target = 1;\n');
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'baseline'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal/target.js';\n");
  const snapshot = await scanRepository(root, { scope: ['src/internal/**'] });
  snapshot.scanSettings = { budgetMiB: 30, scope: ['src/internal/**'] };
  const context = { root, snapshot, rules: [boundary], project: { projectId: 'demo', ci: 'all' } };
  const check = potetoCheck(context);
  assert.equal(check.status, 'incomplete');
  assert.equal(check.exitCode, 2);
  assert.equal(check.incompleteSubjects.total, 1);
  assert.equal(check.incompleteSubjects.items[0].sourcePath, 'src/app.js');
  const review = await potetoReview(context, { since: head.trim() });
  assert.equal(review.status, 'incomplete');
  assert.equal(review.exitCode, 2);
  assert.equal(review.incompleteSubjects.total, 1);
  assert.equal(review.sourceFindingChanges.status, 'incomplete');
  assert.match(review.sourceFindingChanges.reasons.join(' '), /affected governed subjects/i);
});

test('review filters accepted debt by affected path and keeps departed governed debt uncertain', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-departed-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src', 'internal'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal/target.js';\n");
  await writeFile(path.join(root, 'src', 'other.js'), 'export const other = 1;\n');
  await writeFile(path.join(root, 'src', 'internal', 'target.js'), 'export const target = 1;\n');
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'baseline'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const initial = await scanRepository(root);
  const baseline = capturePotetoBaseline({ snapshot: initial, rules: [boundary], project: { projectId: 'demo' } });
  await writeFile(path.join(root, 'src', 'other.js'), 'export const other = 2;\n');
  let snapshot = await scanRepository(root);
  let review = await potetoReview(
    { root, snapshot, rules: [boundary], project: { projectId: 'demo', ci: 'new' }, baseline },
    { since: head.trim() }
  );
  assert.equal(review.existing.total, 0);
  assert.equal(review.uncertain.total, 0);

  await rm(path.join(root, 'src', 'app.js'));
  snapshot = await scanRepository(root);
  review = await potetoReview(
    { root, snapshot, rules: [boundary], project: { projectId: 'demo', ci: 'new' }, baseline },
    { since: head.trim() }
  );
  assert.equal(review.uncertain.total, 1);
  assert.equal(review.uncertain.items[0].sourcePath, 'src/app.js');
  assert.equal(review.status, 'incomplete');
  assert.equal(review.exitCode, 2);
});

test('review compares base and current source findings without invoking configured filters', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-delta-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src', 'internal'), { recursive: true });
  await writeFile(path.join(root, '.gitattributes'), '*.js filter=untrusted\n');
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal/a.js';\n");
  await writeFile(path.join(root, 'src', 'internal', 'a.js'), 'export const a = 1;\n');
  await writeFile(path.join(root, 'src', 'internal', 'b.js'), 'export const b = 2;\n');
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'baseline'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const sentinel = path.join(root, 'filter-ran');
  const command = `node -e "require('fs').writeFileSync(${JSON.stringify(sentinel)},'bad')"`;
  await run('git', ['config', 'filter.untrusted.clean', command], { cwd: root });
  await run('git', ['config', 'filter.untrusted.required', 'true'], { cwd: root });
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal/a.js';\nimport './internal/b.js';\n");
  const snapshot = await scanRepository(root);
  const review = await potetoReview({ root, snapshot, rules: [boundary], project: { projectId: 'demo' } }, { since: head.trim() });
  assert.equal(review.sourceFindingChanges.status, 'compared');
  assert.equal(review.sourceFindingChanges.counts.retained, 1);
  assert.equal(review.sourceFindingChanges.counts.added, 1);
  assert.equal(review.sourceFindingChanges.counts.removed, 0);
  await assert.rejects(() => readFile(sentinel), (error) => error.code === 'ENOENT');
});

test('review attributes target-list changes to the rule and does not call removed debt fixed', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-rule-delta-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto', 'rules'), { recursive: true });
  await mkdir(path.join(root, 'src', 'internal'), { recursive: true });
  await writeFile(path.join(root, '.poteto', 'project.yaml'), 'schemaVersion: 1\nprojectId: demo\nauthority: []\nagents: [codex]\nci: advisory\n');
  const rule = (target) => `id: internal-boundary\ntitle: Keep internal code private\nrequirement: Use the selected interface.\ncategories: [Static analysis]\nscope: { include: [src/*.js] }\nrationale: Keep callers stable.\ncheck: { kind: forbid-import, targets: [${target}] }\n`;
  await writeFile(path.join(root, '.poteto', 'rules', 'boundary.yaml'), rule('src/internal/a.js'));
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal/a.js';\nimport './internal/b.js';\n");
  await writeFile(path.join(root, 'src', 'internal', 'a.js'), 'export const a = 1;\n');
  await writeFile(path.join(root, 'src', 'internal', 'b.js'), 'export const b = 2;\n');
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'baseline'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const baseSnapshot = await scanRepository(root);
  const acceptedBaseline = capturePotetoBaseline({ snapshot: baseSnapshot, rules: [parseRule(rule('src/internal/a.js'))], project: { projectId: 'demo' } });
  await writeFile(path.join(root, '.poteto', 'rules', 'boundary.yaml'), rule('src/internal/b.js'));
  const snapshot = await scanRepository(root);
  const currentRule = parseRule(rule('src/internal/b.js'));
  const accepted = potetoCheck({ snapshot, rules: [currentRule], project: { projectId: 'demo' }, baseline: acceptedBaseline });
  assert.equal(accepted.resolved.total, 0);
  assert.equal(accepted.uncertain.total, 1);
  assert.match(accepted.uncertain.items[0].reason, /rule scope or deterministic check changed/i);
  const review = await potetoReview(
    { root, snapshot, rules: [{ name: 'boundary.yaml', rule: currentRule }], potetoProject: { present: true, profile: { projectId: 'demo', ci: 'advisory' } } },
    { since: head.trim() }
  );
  assert.equal(review.sourceFindingChanges.counts.added, 1);
  assert.equal(review.sourceFindingChanges.added.items[0].changeKind, 'rule-definition');
  assert.equal(review.sourceFindingChanges.counts.removed, 0);
  assert.equal(review.sourceFindingChanges.counts.uncertain, 1);
  assert.equal(review.sourceFindingChanges.uncertain.items[0].changeKind, 'rule-definition');
});

test('review surfaces a new resolved target even when its importer is unchanged', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-target-delta-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src', 'internal'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal/new.js';\n");
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'missing target'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  await writeFile(path.join(root, 'src', 'internal', 'new.js'), 'export const value = 1;\n');
  const snapshot = await scanRepository(root);
  const review = await potetoReview({ root, snapshot, rules: [boundary], project: { projectId: 'demo', ci: 'all' } }, { since: head.trim() });
  assert.equal(review.sourceFindingChanges.counts.added, 1);
  assert.equal(review.sourceFindingChanges.added.items[0].sourcePath, 'src/app.js');
  assert.equal(review.sourceFindingChanges.added.items[0].targetPath, 'src/internal/new.js');
  assert.equal(review.confirmed.total, 1);
  assert.equal(review.affected.items.some((item) => item.path === 'src/app.js'), true);
  assert.equal(review.status, 'failed');
  assert.equal(review.exitCode, 4);
});

test('review exposes accepted-debt baseline changes without failing an intentional approval', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-baseline-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.poteto'), { recursive: true });
  await mkdir(path.join(root, 'src', 'internal'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.js'), "import './internal/target.js';\n");
  await writeFile(path.join(root, 'src', 'other.js'), "import './internal/target.js';\n");
  await writeFile(path.join(root, 'src', 'unrelated.js'), "import './internal/target.js';\n");
  await writeFile(path.join(root, 'src', 'internal', 'target.js'), 'export const target = 1;\n');
  await writeFile(path.join(root, '.poteto', 'baseline.json'), JSON.stringify({
    schemaVersion: 1,
    profileId: 'demo',
    findings: [],
  }));
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'cthru@example.invalid'], { cwd: root });
  await run('git', ['config', 'user.name', 'Cthru Test'], { cwd: root });
  await run('git', ['add', '.'], { cwd: root });
  await run('git', ['commit', '-m', 'unaccepted findings'], { cwd: root });
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });

  let snapshot = await scanRepository(root);
  const capturedBaseline = capturePotetoBaseline({ snapshot, rules: [boundary], project: { projectId: 'demo' } });
  const baseline = {
    ...capturedBaseline,
    findings: capturedBaseline.findings.filter((item) => item.sourcePath !== 'src/unrelated.js'),
  };
  await writeFile(path.join(root, '.poteto', 'baseline.json'), JSON.stringify(baseline, null, 2) + '\n');
  snapshot = await scanRepository(root);

  const context = { root, snapshot, rules: [boundary], project: { projectId: 'demo', ci: 'new' }, baseline };
  const first = await potetoReview(context, { since: head.trim(), limit: 1 });
  assert.equal(first.status, 'baseline-changed');
  assert.equal(first.exitCode, 0);
  assert.equal(first.gateFailed, false);
  assert.equal(first.configurationChanges.total, 0);
  assert.equal(first.baselineChanges.status, 'changed');
  assert.deepEqual(first.baselineChanges.counts, { added: 2, removed: 0, modified: 0, retained: 0 });
  assert.equal(first.baselineChanges.added.total, 2);
  assert.equal(first.baselineChanges.added.returned, 1);
  assert.equal(first.baselineChanges.added.nextOffset, 1);
  assert.equal(first.baselineChanges.added.items[0].changeKind, 'accepted-debt-added');
  assert.equal(first.counts.baselineAdded, 2);
  assert.equal(first.existing.total, 2);
  assert.equal(first.confirmed.total, 2);
  assert.equal(first.confirmed.items.some((item) => item.sourcePath === 'src/unrelated.js'), false);

  const second = await potetoReview(context, { since: head.trim(), limit: 1, offset: 1 });
  assert.equal(second.baselineChanges.added.returned, 1);
  assert.equal(second.baselineChanges.added.nextOffset, null);
  assert.notEqual(second.baselineChanges.added.items[0].id, first.baselineChanges.added.items[0].id);

  await run('git', ['add', '.poteto/baseline.json'], { cwd: root });
  await run('git', ['commit', '-m', 'accept reviewed debt'], { cwd: root });
  const { stdout: acceptedHead } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const emptyBaseline = { schemaVersion: 1, profileId: 'demo', findings: [] };
  await writeFile(path.join(root, '.poteto', 'baseline.json'), JSON.stringify(emptyBaseline, null, 2) + '\n');
  snapshot = await scanRepository(root);
  const activeRemoval = await potetoReview(
    { root, snapshot, rules: [boundary], project: { projectId: 'demo', ci: 'new' }, baseline: emptyBaseline },
    { since: acceptedHead.trim(), limit: 1 },
  );
  assert.equal(activeRemoval.status, 'failed');
  assert.equal(activeRemoval.exitCode, 4);
  assert.equal(activeRemoval.gateFailed, true);
  assert.deepEqual(activeRemoval.baselineChanges.counts, { added: 0, removed: 2, modified: 0, retained: 0 });
  assert.equal(activeRemoval.baselineChanges.removed.total, 2);
  assert.equal(activeRemoval.baselineChanges.removed.returned, 1);
  assert.equal(activeRemoval.baselineChanges.removed.nextOffset, 1);
  assert.equal(activeRemoval.baselineChanges.removed.items[0].changeKind, 'accepted-debt-removed');
  assert.equal(activeRemoval.introduced.total, 2);
  assert.equal(activeRemoval.introduced.items.some((item) => item.sourcePath === 'src/unrelated.js'), false);

  await writeFile(path.join(root, 'src', 'app.js'), 'export const app = 1;\n');
  await writeFile(path.join(root, 'src', 'other.js'), 'export const other = 1;\n');
  snapshot = await scanRepository(root);
  const resolvedRemoval = await potetoReview(
    { root, snapshot, rules: [boundary], project: { projectId: 'demo', ci: 'new' }, baseline: emptyBaseline },
    { since: acceptedHead.trim(), limit: 1 },
  );
  assert.equal(resolvedRemoval.status, 'baseline-changed');
  assert.equal(resolvedRemoval.exitCode, 0);
  assert.equal(resolvedRemoval.gateFailed, false);
  assert.equal(resolvedRemoval.baselineChanges.removed.total, 2);
  assert.equal(resolvedRemoval.introduced.total, 0);
  assert.equal(resolvedRemoval.confirmed.total, 0);
});
