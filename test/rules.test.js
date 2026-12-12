import test from 'node:test';
import assert from 'node:assert/strict';
import { renderProjectMaintenance, renderRuleArchivePreview, renderRulePreview, renderRules, ruleCoverage } from '../src/web/rule-view.js';
import { pageRuleEvaluation } from '../src/server/query.js';
import { renderDeliveryResult } from '../src/web/poteto-delivery.js';
import { instructionsForPath } from '../src/server/poteto-project.js';
import { potetoCheck } from '../src/server/poteto-check.js';

import {
  RuleValidationError,
  analyzeRuleRelationships,
  evaluateRule,
  parseRule,
  summarizeRuleRelationships,
  validateRuleSelectors,
} from '../src/server/rules.js';

const snapshot = {
  revision: 'sha256:example',
  files: [
    { id: 'file:server', path: 'src/server/app.js', componentId: 'component:server', supported: true },
    { id: 'file:test', path: 'src/server/app.test.js', componentId: 'component:server', supported: true },
    { id: 'file:analysis', path: 'src/analysis/scanner.js', componentId: 'component:analysis', supported: true },
    { id: 'file:types', path: 'src/analysis/types.ts', componentId: 'component:analysis', supported: true },
    { id: 'file:asset', path: 'src/server/schema.sql', componentId: 'component:server', supported: false },
  ],
  components: [
    { id: 'component:server', name: 'server', path: 'src/server', fileIds: ['file:server', 'file:test', 'file:asset'] },
    { id: 'component:analysis', name: 'analysis', path: 'src/analysis', fileIds: ['file:analysis', 'file:types'] },
  ],
  packages: [
    { id: 'package:app', name: 'app', path: '.', fileIds: ['file:server', 'file:test', 'file:analysis', 'file:types'] },
  ],
  edges: [
    {
      id: 'edge:value', sourceId: 'file:server', targetId: 'file:analysis', specifier: '../analysis/scanner.js',
      kind: 'import', typeOnly: false, line: 3, resolution: 'internal',
      bindings: [{ name: 'ScannerOptions', typeOnly: true }, { name: 'scanRepository', typeOnly: false }],
    },
    {
      id: 'edge:type', sourceId: 'file:server', targetId: 'file:types', specifier: '../analysis/types.js',
      kind: 'import', typeOnly: true, line: 4, resolution: 'internal',
    },
    {
      id: 'edge:missing', sourceId: 'file:test', targetId: null, specifier: './missing.js',
      kind: 'import', typeOnly: false, line: 2, resolution: 'unresolved',
    },
  ],
};

const ruleText = `
id: server-analysis-boundary
title: Keep the scanner behind a boundary
requirement: Server files may not directly import analysis implementation files.
categories: [Codebase, Static analysis]
scope:
  include: [src/server/**]
  exclude: ["**/*.test.js"]
rationale: Request handling and analysis should remain independently understandable.
check:
  kind: forbid-import
  targets: [src/analysis/**]
evidence:
  - Current structural import graph
`;

test('component cards count confirmed and unresolved findings individually, including on the same file', () => {
  const rule = parseRule(ruleText);
  const violation = snapshot.edges[0];
  const missing = { ...snapshot.edges[2], sourceId: violation.sourceId };
  for (const [edges, status, confirmed, unresolved] of [
    [[missing], 'unresolved', 0, 1],
    [[violation], 'violation-found', 1, 0],
    [[violation, missing, { ...missing, id: 'edge:missing-again', line: 17 }], 'violation-found', 1, 2],
  ]) {
    const subject = { ...snapshot, edges };
    const evaluation = evaluateRule(subject, rule);
    const view = { snapshot: subject, workspace: '/analysis/review', rules: [{ name: 'boundary.yaml', rule, evaluation }] };
    assert.equal(evaluation.status, status);
    assert.equal(evaluation.findings.length, confirmed + unresolved);
    const card = ruleCoverage(view, evaluation)[0];
    assert.equal(card.violations, confirmed);
    assert.equal(card.unresolved, unresolved);
    const html = renderRules(view, rule.id);
    assert.match(html, /Rule directory<\/span><code>\/analysis\/review\/rules<\/code>/);
    assert.match(html, new RegExp(confirmed + ' confirmed violation'));
    assert.match(html, new RegExp(unresolved + ' unresolved finding'));
    assert.match(html, new RegExp(`<span>Confirmed violation findings</span><strong>${confirmed}</strong>`));
    assert.match(html, new RegExp(`<span>Unresolved findings</span><strong>${unresolved}</strong>`));
  }
});

test('rules preserve human examples and bounded authority citations', () => {
  const fingerprint = 'sha256:' + 'a'.repeat(64);
  const rule = parseRule(`${ruleText}\nexamples:\n  allowed: [Use the public scanner facade.]\n  forbidden: [Import scanner internals.]\nauthority:\n  - path: docs/architecture.md\n    startLine: 4\n    endLine: 6\n    fingerprint: ${fingerprint}\n`);
  assert.deepEqual(rule.examples, {
    allowed: ['Use the public scanner facade.'], forbidden: ['Import scanner internals.'],
  });
  assert.deepEqual(rule.authority, [{
    path: 'docs/architecture.md', startLine: 4, endLine: 6, fingerprint,
  }]);
  assert.throws(() => parseRule(`${ruleText}\nauthority:\n  - path: ../outside.md\n    startLine: 0\n    fingerprint: nope\n`), RuleValidationError);
});

test('rule detail shows authority review, examples, recipients, check and latest evidence together', () => {
  const rule = {
    ...parseRule(ruleText),
    examples: { allowed: ['Use the public analysis facade.'], forbidden: ['Import scanner internals.'] },
    authority: [{ path: 'docs/architecture.md', startLine: 4, endLine: 4, fingerprint: 'sha256:' + 'a'.repeat(64) }],
    instructions: { implement: 'Use the facade.' },
  };
  const view = {
    snapshot, workspace: '/analysis/review',
    verificationRuns: [{ id: 'run:one', command: 'npm test', status: 'passed', snapshotRevision: snapshot.revision,
      scope: { ruleIds: [rule.id] }, stale: false, staleRuleIds: [], untrackedRuleIds: [] }],
    rules: [{ name: 'boundary.yaml', rule, evaluation: evaluateRule(snapshot, rule),
      authorityReview: [{ ...rule.authority[0], currentFingerprint: rule.authority[0].fingerprint, status: 'current' }] }],
  };
  const html = renderRules(view, rule.id);
  assert.match(html, /Passage current/);
  assert.match(html, /Use the public analysis facade/);
  assert.match(html, /Import scanner internals/);
  assert.match(html, /Guidance for implement/);
  assert.match(html, /Rollout: Candidate/);
  assert.match(html, /Recipients: Local workspace/);
  assert.match(html, /npm test/);
});

test('rule detail uses the latest completed execution and selected-rule freshness', () => {
  const rule = parseRule(ruleText);
  const other = { ...rule, id: 'other-rule' };
  const view = {
    snapshot, workspace: '/analysis/review',
    verificationRuns: [
      { id: 'run:older-failure', command: 'node old.mjs', status: 'failed',
        completedAt: '2026-12-10T10:00:00Z', importedAt: '2026-12-12T10:00:00Z',
        snapshotRevision: snapshot.revision, scope: { ruleIds: [rule.id] },
        stale: false, staleRuleIds: [], untrackedRuleIds: [] },
      { id: 'run:latest-pass', command: 'node current.mjs', status: 'passed',
        completedAt: '2026-12-11T10:00:00Z', importedAt: '2026-12-11T11:00:00Z',
        snapshotRevision: snapshot.revision, scope: { kind: 'repository', ruleIds: [rule.id, other.id] },
        stale: true, staleRuleIds: [other.id], untrackedRuleIds: [] },
    ],
    rules: [{ name: 'boundary.yaml', rule, evaluation: evaluateRule(snapshot, rule) }],
  };
  const html = renderRules(view, rule.id);
  assert.match(html, /node current\.mjs/);
  assert.doesNotMatch(html, /node old\.mjs/);
  assert.match(html, />Passed</);
  assert.doesNotMatch(html, /Older evidence/);
});

test('rule detail labels a narrower passing run as scoped evidence', () => {
  const rule = parseRule(ruleText);
  const view = {
    snapshot, workspace: '/analysis/review',
    verificationRuns: [{ id: 'run:scoped', command: 'node server-only.mjs', status: 'passed',
      completedAt: '2026-12-11T10:00:00Z', snapshotRevision: snapshot.revision,
      scope: { kind: 'files', nodeId: 'component:server', memberCount: 630, fileIds: [], ruleIds: [rule.id] },
      stale: false, staleRuleIds: [], untrackedRuleIds: [] }],
    rules: [{ name: 'boundary.yaml', rule, evaluation: evaluateRule(snapshot, rule) }],
  };
  const html = renderRules(view, rule.id);
  assert.match(html, /Scoped Passed/);
  assert.match(html, /630 files/);
  assert.doesNotMatch(html, /badge green[^>]*>Passed/);
});

test('unresolved evaluation is attempted but never shown as conclusively clean', () => {
  const rule = parseRule(ruleText);
  const evaluation = {
    ...evaluateRule(snapshot, rule),
    included: ['file:server'],
    excluded: [],
    scope: [{ fileId: 'file:server', status: 'applies', reason: 'Included.' }],
    evaluations: [{ fileId: 'file:server', status: 'unresolved', reason: 'Alias target is unknown.' }],
    findings: [{ fileId: 'file:server', status: 'unresolved', message: 'Alias target is unknown.' }],
  };
  const view = { snapshot, workspace: '/analysis/review',
    rules: [{ name: 'boundary.yaml', rule, evaluation }] };
  const [coverage] = ruleCoverage(view, evaluation);
  assert.equal(coverage.attempted, 1);
  assert.equal(coverage.conclusive, 0);
  assert.equal(coverage.unknownFiles, 1);
  const html = renderRules(view, rule.id);
  assert.match(html, /1 attempted/);
  assert.match(html, /1 unresolved/);
  assert.doesNotMatch(html, /All governed files (?:checked|conclusively evaluated)/);
});

test('rule coverage separates governed scope, checked files, findings, and readable dependency routes', () => {
  const rule = parseRule(ruleText);
  const evaluation = {
    ...evaluateRule(snapshot, rule),
    included: ['file:server', 'file:test'],
    excluded: [],
    scope: [
      { fileId: 'file:server', status: 'applies', reason: 'Included.' },
      { fileId: 'file:test', status: 'applies', reason: 'Included.' },
    ],
    evaluations: [{ fileId: 'file:server', path: 'src/server/app.js', status: 'no-violation-found',
      statusLabel: 'No violation found within the evaluated scope', reason: 'Checked.' }],
    findings: [],
  };
  const view = { snapshot, workspace: '/analysis/review', rules: [{ name: 'boundary.yaml', rule, evaluation }] };
  const server = ruleCoverage(view, evaluation).find(item => item.id === 'component:server');
  assert.equal(server.included, 2);
  assert.equal(server.checked, 1);
  assert.equal(server.unevaluated, 1);
  assert.equal(server.clearFiles, 1);
  const html = renderRules(view, rule.id);
  assert.match(html, /Scope · 2 of 3 files governed/);
  assert.match(html, /Evaluation · 1 attempted · 1 conclusive · 1 not evaluated/);
  assert.match(html, /Conclusive files<\/span><strong>1/);
  assert.match(html, /Not evaluated<\/span><strong>1/);
  assert.match(html, /1 clear file · 0 violating files · 0 unresolved files/);
  assert.match(html, /src\/server\/app\.js → src\/analysis\/scanner\.js/);
  assert.match(html, /Line 3/);
  assert.match(html, /ScannerOptions \(type only\), scanRepository/);
});

test('saved and draft rule dependency tables page to later source-backed references', () => {
  const rule = parseRule(ruleText);
  const dependencies = Array.from({ length: 45 }, (_, index) => ({
    edgeId: `edge:page-${index + 1}`,
    sourceFileId: 'file:server',
    sourcePath: 'src/server/app.js',
    targetFileId: 'file:analysis',
    targetPath: 'src/analysis/scanner.js',
    specifier: '../analysis/scanner.js',
    kind: 'import',
    line: index + 1,
    resolution: 'internal',
    moduleLoad: 'runtime',
    bindings: [{ name: `operation${index + 1}`, typeOnly: false }],
  }));
  const evaluation = { ...evaluateRule(snapshot, rule), dependencyContext: dependencies };
  const view = { snapshot, workspace: '/analysis/review', rules: [{ name: 'boundary.yaml', rule, evaluation }] };

  const first = renderRules(view, rule.id);
  assert.match(first, /Showing 1–40 of 45 dependency references/);
  assert.match(first, /operation40/);
  assert.doesNotMatch(first, /operation41/);
  assert.match(first, /data-action="rule-dependency-page" data-id="1"/);

  const savedLater = renderRules(view, rule.id, undefined, { dependencyPages: { [rule.id]: 1 } });
  assert.match(savedLater, /Showing 41–45 of 45 dependency references/);
  assert.match(savedLater, /operation45/);
  assert.doesNotMatch(savedLater, /operation40/);
  assert.match(savedLater, /Keep the scanner behind a boundary/);

  const draftLater = renderRulePreview({
    ...evaluation, comparedWithSaved: false, components: [], added: [], removed: [],
  }, view, { dependencyPage: 1 });
  assert.match(draftLater, /Showing 41–45 of 45 dependency references/);
  assert.match(draftLater, /operation45/);
  assert.match(draftLater, /data-rule-preview-dependency-page="0"/);
  assert.match(draftLater, /Graph preview/);
});

test('large draft scope, evaluations, and findings remain reachable on later pages', () => {
  const rule = parseRule(ruleText);
  const files = Array.from({ length: 85 }, (_, index) => ({
    id: `file:large-${index}`, path: `src/large/file-${String(index).padStart(2, '0')}.js`,
    componentId: 'component:large', supported: true,
  }));
  const largeSnapshot = {
    ...snapshot,
    files,
    components: [{ id: 'component:large', name: 'large', path: 'src/large',
      fileIds: files.map(file => file.id) }],
    edges: [],
  };
  const scope = files.map(file => ({ fileId: file.id, path: file.path, status: 'applies', reason: 'Included.' }));
  const evaluations = files.map(file => ({ fileId: file.id, path: file.path,
    status: 'unresolved', reason: 'Needs evidence.' }));
  const findings = files.map((file, index) => ({ fileId: file.id, sourcePath: file.path,
    status: 'unresolved', message: `Finding ${index}` }));
  const evaluation = {
    included: files.map(file => file.id), excluded: [], scope, evaluations, findings,
    components: ['component:large'], comparedWithSaved: false, added: [], removed: [],
    findingChanges: { comparedWithSaved: false }, dependencyContext: [],
  };
  const view = { snapshot: largeSnapshot };
  const first = renderRulePreview(evaluation, view);
  assert.match(first, /Showing 1–40 of 85 resolved subjects/);
  assert.doesNotMatch(first, /file-84\.js/);
  const later = renderRulePreview(evaluation, view, {
    pages: { scope: 2, evaluations: 2, findings: 2 },
  });
  assert.match(later, /Showing 81–85 of 85 resolved subjects/);
  assert.match(later, /Showing 81–85 of 85 evaluations/);
  assert.match(later, /Showing 81–85 of 85 findings/);
  assert.match(later, /file-84\.js/);
  assert.match(later, /data-rule-preview-page="scope:1"/);
});

test('server-paged draft previews retain full totals, graph scope, and independent controls', () => {
  const files = Array.from({ length: 85 }, (_, index) => ({
    id: `file:paged-${index}`, path: `src/paged/file-${index}.js`,
    componentId: 'component:paged', supported: true,
  }));
  const evaluation = {
    included: files.map(file => file.id), excluded: [], added: files.map(file => file.id), removed: [],
    components: ['component:paged'],
    scope: files.map(file => ({ fileId: file.id, path: file.path, status: 'applies', reason: 'Included.' })),
    evaluations: files.map(file => ({ fileId: file.id, path: file.path, status: 'unresolved', reason: 'Needs review.' })),
    findings: files.map((file, index) => ({ fileId: file.id, sourcePath: file.path,
      status: 'unresolved', message: `Finding ${index}` })),
    findingChanges: { comparedWithSaved: true, note: 'Same snapshot.',
      added: files.map((file, index) => ({ fileId: file.id, kind: 'added',
        reason: `Added finding ${index}.`, after: { fileId: file.id, sourcePath: file.path, status: 'unresolved' } })),
      removed: [], changed: [] },
    dependencyContext: [], comparedWithSaved: true,
  };
  const page = pageRuleEvaluation(evaluation, {
    limit: 40,
    offsets: { scope: 80, evaluations: 80, findings: 80, 'findingChanges.added': 80 },
  });
  const html = renderRulePreview(page, {
    snapshot: { files, components: [{ id: 'component:paged', path: 'src/paged', fileIds: files.map(file => file.id) }] },
  });

  assert.match(html, /Governed<\/dt><dd>85 files/);
  assert.match(html, /Showing 81–85 of 85 resolved subjects/);
  assert.match(html, /Showing 81–85 of 85 evaluations/);
  assert.match(html, /Showing 81–85 of 85 findings/);
  assert.match(html, /Showing 81–85 of 85 added finding changes/);
  assert.match(html, /data-rule-preview-page="scope:1"/);
  assert.match(html, /85 of 85 files governed/);
});

test('project maintenance separates reviewed debt, new findings, uncertainty, and profile delivery', () => {
  const rule = parseRule(ruleText);
  const evaluation = evaluateRule(snapshot, rule);
  const view = {
    snapshot,
    workspace: '/analysis/review',
    potetoProject: { profile: {
      projectId: 'example-app',
      agents: ['codex', 'claude'],
      ci: 'new',
      authority: ['README.md'],
    } },
    rules: [{ name: 'boundary.yaml', source: 'project', projectPath: '.poteto/rules/boundary.yaml', rule, evaluation }],
  };
  const finding = {
    id: 'finding:new', ruleId: rule.id, fileId: 'file:server', sourcePath: 'src/server/app.js',
    selectionId: 'edge:value', selectionKind: 'edge', message: 'New direct import.',
  };
  const response = {
    status: 'failed',
    exitCode: 4,
    stateRevision: 'state:one',
    snapshotRevision: snapshot.revision,
    scanSettings: { budgetMiB: 96, scope: ['src/**'] },
    scanSettingsSource: { budgetMiB: 'project', scope: 'project' },
    counts: { existing: 1, introduced: 2, resolved: 1, uncertain: 1, unresolved: 1 },
    confirmed: { items: [finding], total: 1 },
    existing: { items: [{ ...finding, id: 'finding:existing', message: 'Accepted finding.',
      waiver: { reason: 'Migration in progress.', owner: 'storage-team', reviewAfter: '2020-01-01' },
      waiverStatus: 'review-overdue' }], total: 1 },
    introduced: { items: [finding], total: 2, offset: 0, limit: 1, nextOffset: 1 },
    resolved: { items: [{ ...finding, id: 'finding:resolved', message: 'Resolved finding.' }], total: 1 },
    uncertain: { items: [{ id: 'finding:uncertain', ruleId: rule.id, sourcePath: 'src/removed.js', reason: 'Rule definition changed.' }], total: 1 },
    unresolved: { items: [{ ...finding, id: 'finding:unresolved', message: 'Target unavailable.' }], total: 1 },
    incompleteSubjects: { items: [], total: 0 },
    waiversNeedingReview: { items: [{ ...finding, id: 'finding:existing', message: 'Accepted finding.',
      waiver: { reason: 'Migration in progress.', owner: 'storage-team', reviewAfter: '2020-01-01' },
      waiverStatus: 'review-overdue' }], total: 1 },
    conflicts: { items: [{ ruleIds: [rule.id, 'allow-server'], message: 'Requirements contradict.' }], total: 1 },
    rollout: { stage: 'new', promotionReady: false, next: 'all', reasons: ['Resolve contradictory rules.'],
      steps: [
        { id: 'candidate', status: 'complete' }, { id: 'advisory', status: 'complete' },
        { id: 'new', status: 'current' }, { id: 'all', status: 'future' },
      ] },
    sync: { ok: false, files: [{ path: 'AGENTS.md' }] },
  };
  const html = renderProjectMaintenance(view, { status: 'ready', response });
  assert.match(html, /example-app/);
  assert.match(html, /Codex/);
  assert.match(html, /Gate failed/);
  assert.match(html, /Accepted findings<\/span><strong>1/);
  assert.match(html, /New findings<\/span><strong>2/);
  assert.match(html, /Exceptions to review<\/span><strong>1/);
  assert.match(html, /Owner storage-team/);
  assert.match(html, /New findings gate/);
  assert.match(html, /Before promotion to/);
  assert.match(html, /Requirements contradict/);
  assert.match(html, /Agent projections need synchronization/);
  assert.match(html, /96 MiB/);
  assert.match(html, /src\/\*\*/);
  assert.match(html, /data-action="locate" data-id="edge:value" data-kind="edge"/);
  assert.match(html, /data-action="rule" data-id="server-analysis-boundary" data-kind="rule"/);
  assert.match(html, /data-action="maintenance-page" data-id="1"/);

  const later = structuredClone(response);
  later.status = 'policy-conflict';
  later.introduced = { items: [], total: 2, offset: 1, limit: 1, nextOffset: null };
  const laterHtml = renderProjectMaintenance(view, { status: 'ready', response: later, offset: 1 });
  assert.match(laterHtml, /Conflicting requirements/);
  assert.match(laterHtml, /No results from this category on the current page/);
  assert.match(laterHtml, /Previous results/);

  const retired = structuredClone(later);
  retired.uncertain = { items: [{ id: 'finding:retired', ruleId: 'retired-rule', sourcePath: 'src/gone.js', reason: 'No current subject.' }], total: 1 };
  const retiredHtml = renderProjectMaintenance(view, { status: 'ready', response: retired, offset: 1 });
  assert.match(retiredHtml, /The subject and rule are absent from the current map/);
  assert.doesNotMatch(retiredHtml, /data-id="retired-rule"/);
});

test('delivery preview keeps governed scope and configured agents visible without task prose', () => {
  const html = renderDeliveryResult({
    scopeLabel: 'Governed path',
    governed: true,
    reason: 'Included by src/**.',
    configuredAgents: ['codex'],
    taskGuidance: null,
    task: 'review',
    checkDescription: 'Cthru checks direct imports.',
    ciDescription: 'Gate new findings',
    authority: ['docs/architecture.md'],
    conflicts: [{ message: 'Allow and forbid rules overlap.' }],
  }, 'review');
  assert.match(html, /This path is governed/);
  assert.match(html, /Code review guidance/);
  assert.match(html, /No extra guidance is configured/);
  assert.match(html, /Configured coding-agent adapters<\/dt><dd>codex/);
  assert.match(html, /Conflicting requirements/);
  assert.match(html, /Allow and forbid rules overlap/);
});

test('empty repository-owned profile points to the project rule directory', () => {
  const html = renderRules({
    snapshot,
    workspace: '/analysis/review',
    potetoProject: { profile: { projectId: 'empty', agents: ['codex'], ci: 'advisory', authority: [] } },
    rules: [],
  }, '', { status: 'idle' });
  assert.match(html, /Add a reviewed YAML rule under \.poteto\/rules\//);
  assert.doesNotMatch(html, /add a YAML file to the workspace rules directory/);
});

test('rule retirement preview explains impact without implying evidence deletion', () => {
  const html = renderRuleArchivePreview({
    ruleId: 'keep-receipts', title: 'Keep receipts direct', source: 'workspace',
    impact: { governedFiles: 12, findings: 2, assessments: 1, verificationRuns: 3, overlaps: 1, conflicts: 0 },
  });
  assert.match(html, /12/);
  assert.match(html, /Existing source, recorded evidence, and coding-agent history remain unchanged/);
  assert.match(html, /archived-rules/);
});

test('parses the compact rule schema and normalizes its fields', () => {
  const rule = parseRule(ruleText);
  assert.equal(rule.id, 'server-analysis-boundary');
  assert.deepEqual(rule.categories, ['Codebase', 'Static analysis']);
  assert.deepEqual(rule.include, ['src/server/**']);
  assert.deepEqual(rule.exclude, ['**/*.test.js']);
  assert.deepEqual(rule.check, { kind: 'forbid-import', targets: ['src/analysis/**'] });
});

test('rejects unknown categories and unsupported checks', () => {
  assert.throws(
    () => parseRule(ruleText.replace('Static analysis', 'Zoom level').replace('forbid-import', 'guess')),
    (error) => error instanceof RuleValidationError
      && error.errors.some((message) => message.includes('Unknown Poteto category'))
      && error.errors.some((message) => message.includes('check.kind')),
  );
});

test('rejects unknown rule, scope, and check fields instead of silently changing governance', () => {
  assert.throws(
    () => parseRule(ruleText
      .replace('exclude:', 'exlude:')
      .replace('evidence:', 'instrutions:\n  implement: Do not edit generated files.\nevidence:')),
    (error) => error instanceof RuleValidationError
      && error.errors.some((message) => message.includes('Unknown scope field "exlude"'))
      && error.errors.some((message) => message.includes('Unknown rule field "instrutions"')),
  );
  assert.throws(
    () => parseRule(ruleText.replace('targets:', 'target:')),
    (error) => error instanceof RuleValidationError
      && error.errors.some((message) => message.includes('Unknown check field "target"')),
  );
  assert.throws(
    () => parseRule(ruleText.replace('scope:\n  include:', 'include: [src/**]\nscope:\n  include:')),
    /scope\.include or the legacy include field, not both/,
  );
});

test('resolves scope without pulling dependency targets into scope', () => {
  const result = evaluateRule(snapshot, parseRule(ruleText));
  assert.deepEqual(result.included.sort(), ['file:asset', 'file:server']);
  assert.deepEqual(result.excluded, ['file:test']);
  assert.deepEqual(result.components, ['component:server']);
  assert.equal(result.status, 'violation-found');
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].edgeId, 'edge:value');
  assert.match(result.findings[0].message, /mixed type\/value import/i);
  assert.ok(!result.included.includes('file:analysis'));
  assert.equal(result.evaluations.find((item) => item.fileId === 'file:asset').status, 'not-evaluated');
});

test('does not treat a type-only import as an executable violation', () => {
  const typeOnlySnapshot = {
    ...snapshot,
    files: snapshot.files.filter((file) => file.id !== 'file:asset'),
    edges: snapshot.edges.filter((edge) => edge.id === 'edge:type'),
  };
  const result = evaluateRule(typeOnlySnapshot, parseRule(ruleText));
  assert.equal(result.status, 'no-violation-found');
  assert.deepEqual(result.findings, []);
});

test('reports unresolved imports rather than treating missing evidence as a pass', () => {
  const rule = parseRule(ruleText.replace('exclude: ["**/*.test.js"]', 'exclude: []'));
  const result = evaluateRule(snapshot, rule);
  const unresolved = result.findings.find((finding) => finding.edgeId === 'edge:missing');
  assert.equal(unresolved.status, 'unresolved');
  assert.match(unresolved.message, /not counted as a pass/);
});

test('does not pass a file with incomplete parsing', () => {
  const incomplete = {
    ...snapshot,
    files: snapshot.files
      .filter((file) => file.id !== 'file:asset')
      .map((file) => file.id === 'file:server'
        ? { ...file, analysisComplete: false, parseDiagnostics: [{ line: 7, message: "'}' expected." }] }
        : { ...file, analysisComplete: true, parseDiagnostics: [] }),
    edges: snapshot.edges.filter((edge) => edge.id === 'edge:type'),
  };
  const result = evaluateRule(incomplete, parseRule(ruleText));
  assert.equal(result.status, 'unresolved');
  assert.equal(result.evaluations.find((item) => item.fileId === 'file:server').status, 'unresolved');
  assert.equal(result.findings[0].line, 7);
  assert.match(result.findings[0].message, /Structural parsing is incomplete/);
});

test('does not pass when project configuration left dependency resolution incomplete', () => {
  const incomplete = {
    ...snapshot,
    dependencyResolutionComplete: false,
    files: snapshot.files.filter((file) => file.id !== 'file:asset'),
    edges: snapshot.edges.filter((edge) => edge.id === 'edge:type'),
  };
  const result = evaluateRule(incomplete, parseRule(ruleText));
  assert.equal(result.status, 'unresolved');
  assert.match(result.findings[0].message, /Hidden alias targets were not counted as a pass/);
});

test('previews added and removed files against a saved rule scope', () => {
  const rule = parseRule(ruleText);
  const saved = { ...rule, include: ['src/analysis/**'], exclude: [] };
  const result = evaluateRule(snapshot, rule, saved);
  assert.deepEqual(result.added.sort(), ['file:asset', 'file:server']);
  assert.deepEqual(result.removed.sort(), ['file:analysis', 'file:types']);
});

test('preview explains finding changes against the saved definition on the same snapshot', () => {
  const saved = parseRule(ruleText);
  const excluded = { ...saved, exclude: ['src/server/app.js'] };
  const exclusion = evaluateRule(snapshot, excluded, saved);
  assert.equal(exclusion.findingChanges.removed.length, 1);
  assert.equal(exclusion.findingChanges.removed[0].reasonCode, 'excluded');
  assert.match(exclusion.findingChanges.note, /same source snapshot/i);

  const narrowed = { ...saved, include: ['src/assets/**'], exclude: [] };
  const scopeChange = evaluateRule(snapshot, narrowed, saved);
  assert.equal(scopeChange.findingChanges.removed[0].reasonCode, 'out-of-scope');

  const disabled = { ...saved };
  delete disabled.check;
  const checkRemoval = evaluateRule(snapshot, disabled, saved);
  assert.equal(checkRemoval.findingChanges.removed[0].reasonCode, 'check-removed');
  assert.equal(checkRemoval.findingChanges.removed[0].before.edgeId, 'edge:value');
  const preview = renderRulePreview(checkRemoval, { snapshot });
  assert.match(preview, /Finding changes from saved rule/);
  assert.match(preview, /removes the supported structural check/i);
  assert.match(preview, /data-rule-preview-source="file:server"/);
  assert.match(preview, /edge:value/);
  const deltaLinks = preview.match(/<div class="finding-delta-links">([\s\S]*?)<\/div>/)?.[1];
  assert.doesNotMatch(deltaLinks, /data-action="locate"/);

  const unrelatedTarget = { ...saved, check: { kind: 'forbid-import', targets: ['src/web/**'] } };
  const targetChange = evaluateRule(snapshot, unrelatedTarget, saved);
  assert.equal(targetChange.findingChanges.removed[0].reasonCode, 'check-changed');

  const noCheck = { ...saved };
  delete noCheck.check;
  const checkAddition = evaluateRule(snapshot, saved, noCheck);
  assert.equal(checkAddition.findingChanges.added[0].reasonCode, 'check-enabled');

  const savedOutsideScope = { ...saved, include: ['src/analysis/**'], exclude: [] };
  const newlyGoverned = evaluateRule(snapshot, saved, savedOutsideScope);
  assert.equal(newlyGoverned.findingChanges.added[0].reasonCode, 'newly-in-scope');
});

test('first rule preview reports that no saved finding baseline exists', () => {
  const evaluation = evaluateRule(snapshot, parseRule(ruleText));
  assert.equal(evaluation.findingChanges.comparedWithSaved, false);
  assert.match(evaluation.findingChanges.note, /first version/i);
});

test('reports overlapping rule scopes independently from conflicts', () => {
  const first = parseRule(ruleText);
  const second = { ...first, id: 'another-server-boundary', title: 'A related requirement' };
  const relationships = analyzeRuleRelationships(snapshot, [first, second]);
  assert.equal(relationships.overlaps.length, 1);
  assert.deepEqual(relationships.overlaps[0].fileIds.sort(), ['file:asset', 'file:server']);
  assert.equal(relationships.conflicts.length, 0);
});

test('summarizes browser rule relationships without exposing evidence ID arrays', () => {
  const forbidden = parseRule(ruleText);
  const allowed = parseRule(ruleText
    .replace('id: server-analysis-boundary', 'id: scanner-import-exception')
    .replace('title: Keep the scanner behind a boundary', 'title: Permit the scanner adapter')
    .replace('requirement: Server files may not directly import analysis implementation files.', 'requirement: The server adapter may directly import scanner implementation files.')
    .replace('include: [src/server/**]', 'include: [src/server/app.js]')
    .replace('kind: forbid-import', 'kind: allow-import')
    .replace('targets: [src/analysis/**]', 'targets: [src/analysis/scanner.js]'));
  const entries = [forbidden, allowed].map(rule => ({
    rule,
    evaluation: evaluateRule(snapshot, rule),
  }));

  const relationships = summarizeRuleRelationships(snapshot, entries);
  assert.deepEqual(relationships.overlaps, [{
    ruleIds: [forbidden.id, allowed.id],
    fileCount: 1,
  }]);
  assert.equal(relationships.conflicts.length, 1);
  assert.equal(relationships.conflicts[0].sourceFileCount, 1);
  assert.equal(relationships.conflicts[0].targetFileCount, 1);
  assert.equal('sourceFileIds' in relationships.conflicts[0], false);
  assert.equal('targetFileIds' in relationships.conflicts[0], false);
});

test('a changed inventory invalidates rule membership even with identical source content', () => {
  const previous = { ...snapshot, inventoryRevision: 'before' };
  const current = { ...snapshot, inventoryRevision: 'after',
    files: snapshot.files.filter(file => file.id !== 'file:asset') };
  const first = parseRule(ruleText);
  const entries = [first, { ...first, id: 'second' }].map(rule =>
    ({ rule, evaluation: evaluateRule(previous, rule) }));
  assert.equal(summarizeRuleRelationships(previous, entries).overlaps[0].fileCount, 2);
  assert.equal(summarizeRuleRelationships(current, entries).overlaps[0].fileCount, 1);
});

test('relationship analysis skips singleton indexes and irrelevant target resolution', () => {
  const rule = parseRule(ruleText);
  const inaccessibleSnapshot = new Proxy({}, {
    get() { throw new Error('singleton relationship analysis inspected the snapshot'); },
  });
  assert.deepEqual(analyzeRuleRelationships(inaccessibleSnapshot, [rule]), {
    overlaps: [], conflicts: [], potentialConflicts: [],
  });

  const forbidden = [rule, { ...rule, id: 'second-forbid' }].map(item => ({
    ...item,
    check: Object.defineProperty({ kind: 'forbid-import' }, 'targets', {
      get() { throw new Error('non-opposing rules resolved import targets'); },
    }),
  }));
  const entries = forbidden.map(item => ({
    rule: item,
    evaluation: { evaluatedRevision: snapshot.revision, included: ['file:server'] },
  }));
  assert.deepEqual(summarizeRuleRelationships(snapshot, entries).overlaps, [{
    ruleIds: [rule.id, 'second-forbid'], fileCount: 1,
  }]);
});

test('reports an explicit allow/forbid conflict only for the same source and target', () => {
  const forbidden = parseRule(ruleText);
  const allowed = parseRule(ruleText
    .replace('id: server-analysis-boundary', 'id: scanner-import-exception')
    .replace('title: Keep the scanner behind a boundary', 'title: Permit the scanner adapter')
    .replace('requirement: Server files may not directly import analysis implementation files.', 'requirement: The server adapter may directly import scanner implementation files.')
    .replace('include: [src/server/**]', 'include: [src/server/app.js]')
    .replace('kind: forbid-import', 'kind: allow-import')
    .replace('targets: [src/analysis/**]', 'targets: [src/analysis/scanner.js]'));

  const relationships = analyzeRuleRelationships(snapshot, [forbidden, allowed]);
  assert.equal(relationships.conflicts.length, 1);
  assert.deepEqual(relationships.conflicts[0].sourceFileIds, ['file:server']);
  assert.deepEqual(relationships.conflicts[0].targetFileIds, ['file:analysis']);
  assert.match(relationships.conflicts[0].message, /both forbid and allow/);
  assert.equal(evaluateRule(snapshot, allowed).status, 'not-evaluated');
});


test('flags contradictory external dependency targets in the same source scope', () => {
  const deny = parseRule(ruleText);
  deny.check.targets = ['external:@cloud/*'];
  const allow = {...deny,id:'allow-store',check:{kind:'allow-import',targets:['external:@cloud/store']}};
  const {conflicts} = analyzeRuleRelationships(snapshot,[deny,allow]);
  assert.deepEqual(conflicts[0].externalTargets,['@cloud/store']);
  assert.deepEqual(conflicts[0].targetFileIds,[]);
  assert.equal(analyzeRuleRelationships(snapshot,[deny,{...allow,include:['src/web/**']}]).conflicts.length,0);
});

test('does not report allow/forbid conflicts when only source or target scopes overlap', () => {
  const forbidden = parseRule(ruleText);
  const differentTarget = parseRule(ruleText
    .replace('id: server-analysis-boundary', 'id: type-import-exception')
    .replace('kind: forbid-import', 'kind: allow-import')
    .replace('targets: [src/analysis/**]', 'targets: [src/web/**]'));
  const differentSource = parseRule(ruleText
    .replace('id: server-analysis-boundary', 'id: analysis-exception')
    .replace('include: [src/server/**]', 'include: [src/analysis/**]')
    .replace('kind: forbid-import', 'kind: allow-import'));

  const relationships = analyzeRuleRelationships(snapshot, [forbidden, differentTarget, differentSource]);
  assert.equal(relationships.conflicts.length, 0);
  assert.equal(relationships.potentialConflicts.length, 0);
});

test('prospective target conflicts warn agents and reviewers before they affect the gate', () => {
  const subject = { ...snapshot, files: [snapshot.files[0]], edges: [] };
  const deny = parseRule(ruleText.replace('src/analysis/**', 'src/**'));
  const allow = { ...deny, id: 'allow-internal', check: { kind: 'allow-import', targets: ['src/internal/**'] } };
  const rules = [allow, deny];
  const context = { snapshot: subject, rules, project: { projectId: 'demo', ci: 'all' } };
  const check = potetoCheck(context);
  assert.equal(check.exitCode, 0);
  assert.equal(check.conflicts.total, 0);
  assert.equal(check.potentialConflicts.total, 1);
  const warning = check.potentialConflicts.items[0];
  assert.deepEqual(warning.targetSelectors, ['src/internal/**', 'src/**']);
  assert.deepEqual(warning.targetFileIds, []);
  assert.match(warning.exampleTargetPath, /^src\/internal\//);
  const instructions = instructionsForPath(subject, rules, 'src/server/future.js', 'implement');
  assert.equal(instructions.conflicts[0].status, 'potential');
  assert.deepEqual(instructions.skippedTask[0].potentiallyConflictingRuleIds, [deny.id]);
  assert.deepEqual(instructions.skippedTask[0].conflictingRuleIds, []);
  assert.deepEqual(instructions.conflicts[0].sourceFileIds, []);
  const view = { snapshot: subject, rules: [{ rule: deny, evaluation: evaluateRule(subject, deny) }],
    relationships: analyzeRuleRelationships(subject, rules) };
  assert.match(renderRules(view, deny.id), /Potential conflict/);
  subject.files.push({ id: 'internal', path: 'src/internal/adapter.ts', supported: true });
  const updated = potetoCheck(context);
  assert.equal(updated.conflicts.total, 1);
  assert.equal(updated.potentialConflicts.total, 0);
  assert.equal(updated.exitCode, 2);
});

test('resolves stable package, component, and file IDs without changing path selectors', () => {
  const stableSnapshot = {
    revision: 'sha256:stable-selectors',
    files: [
      {
        id: 'file:apps%2Fapi%2Fsrc%2Findex.ts',
        path: 'apps/api/src/index.ts',
        componentId: 'component:apps%2Fapi',
        supported: true,
        analysisComplete: true,
        dependenciesConfigComplete: true,
      },
    ],
    components: [
      {
        id: 'component:apps%2Fapi',
        name: 'Api',
        path: 'apps/api',
        fileIds: ['file:apps%2Fapi%2Fsrc%2Findex.ts'],
      },
    ],
    packages: [
      {
        id: 'package:apps%2Fapi',
        name: '@fixture/api',
        path: 'apps/api',
        fileIds: ['file:apps%2Fapi%2Fsrc%2Findex.ts'],
      },
    ],
    edges: [],
  };
  const base = parseRule(ruleText.replace('scope:\n  include: [src/server/**]', 'scope:\n  include: [package:apps%2Fapi]'));

  for (const selector of [
    'package:apps%2Fapi',
    'package:@fixture/api',
    'package:apps/api',
    'package:apps/*',
    'component:apps%2Fapi',
    'component:apps/api',
    'component:apps/*',
    'file:apps%2Fapi%2Fsrc%2Findex.ts',
    'file:apps/api/src/index.ts',
    'file:apps/**',
  ]) {
    const rule = { ...base, include: [selector], exclude: [], check: undefined };
    assert.doesNotThrow(() => validateRuleSelectors(stableSnapshot, rule), selector);
    assert.deepEqual(evaluateRule(stableSnapshot, rule).included, [stableSnapshot.files[0].id], selector);
  }
});

test('diagnoses unknown explicit IDs and never reports a structural pass for them', () => {
  const subject = {
    revision: 'sha256:unknown-selector',
    files: [
      {
        id: 'file:src%2Fapp.ts',
        path: 'src/app.ts',
        componentId: 'component:src',
        supported: true,
        analysisComplete: true,
        dependenciesConfigComplete: true,
      },
    ],
    components: [{ id: 'component:src', name: 'Source', path: 'src', fileIds: ['file:src%2Fapp.ts'] }],
    packages: [{ id: 'package:.', name: 'fixture', path: '.', fileIds: ['file:src%2Fapp.ts'] }],
    edges: [],
  };
  const base = parseRule(ruleText);
  let unknown;
  for (const selector of [
    'file:src%2Fmissing.ts',
    'package:missing%2Fpackage',
    'component:missing%2Fcomponent',
  ]) {
    unknown = {
      ...base,
      include: ['file:src%2Fapp.ts'],
      exclude: [],
      check: { kind: 'forbid-import', targets: [selector] },
    };
    assert.throws(
      () => validateRuleSelectors(subject, unknown),
      (error) =>
        error instanceof RuleValidationError &&
        error.errors.some((message) => message.includes(selector))
    );
  }
  const result = evaluateRule(subject, unknown);
  assert.equal(result.status, 'unresolved');
  assert.equal(result.evaluations[0].status, 'unresolved');
  assert.match(result.selectorDiagnostics[0], /unknown explicit component selector/i);

  const editableGlob = { ...unknown, check: undefined, include: ['file:future/**/*.ts'] };
  assert.doesNotThrow(() => validateRuleSelectors(subject, editableGlob));
  assert.deepEqual(evaluateRule(subject, editableGlob).selectorDiagnostics, []);
});
