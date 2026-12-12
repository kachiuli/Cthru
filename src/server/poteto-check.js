import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { analyzeRuleRelationships, evaluateRule, isCurrentEvaluation } from './rules.js';
import { scanRepository } from '../analysis/scanner.js';
import { loadPotetoProject } from './poteto-project.js';

const exec = promisify(execFile);
const MAX_ITEMS = 200;
const MAX_BASELINE_BYTES = 1024 * 1024;
const MAX_BASE_FILES = 20_000;
const MAX_BASE_BYTES = 256 * 1024 * 1024;
const filterConfigCache = new Map();
const CONFIG_FILE = /(?:^|\/)(?:package\.json|(?:ts|js)config[^/]*\.json|pnpm-workspace\.yaml|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|deno\.jsonc?|\.poteto\/(?:project\.ya?ml|rules\/[^/]+\.ya?ml))$/i;
const BASELINE_FILE = '.poteto/baseline.json';

export class PotetoCheckError extends Error {
  constructor(message, code = 'POTETO_INVALID') {
    super(message);
    this.name = 'PotetoCheckError';
    this.code = code;
  }
}

/** Evaluate project rules without executing subject code. */
export function potetoCheck(context, options = {}) {
  validateContext(context);
  const limit = integer(options.limit, 50, 1, MAX_ITEMS, 'limit');
  const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  return publicCheck(evaluatePoteto(context, options), offset, limit);
}

function evaluatePoteto(context, options) {
  const profile = context.potetoProject?.profile ?? context.project?.profile ?? context.project ?? {};
  const profileId = profile.projectId ?? profile.profileId ?? null;
  const entries = context.rules.map((entry) => {
    const rule = entry.rule ?? entry;
    const current = !entry.stale && isCurrentEvaluation(entry.evaluation, context.snapshot);
    return { rule, evaluation: current ? entry.evaluation : evaluateRule(context.snapshot, rule) };
  });
  const confirmed = [];
  const unresolved = [];
  const incompleteSubjects = [];
  const incompleteRules = [];
  for (const { rule, evaluation } of entries) {
    for (const finding of evaluation.findings ?? []) {
      const item = findingRecord(rule, finding, context.snapshot);
      if (finding.status === 'violation-found') confirmed.push(item);
      else if (finding.status === 'unresolved') unresolved.push(item);
    }
    if (rule.check?.kind === 'forbid-import') {
      if (!(evaluation.evaluations ?? []).length) incompleteRules.push({
        id: `rule-evaluation:${rule.id}`,
        ruleId: rule.id,
        sourcePath: rule.title,
        status: 'not-evaluated',
        reason: 'No governed files matched this deterministic rule, so its requirement was not checked.',
        selectionId: rule.id,
        selectionKind: 'rule',
      });
      for (const subject of evaluation.evaluations ?? []) {
        if (!['not-evaluated', 'unresolved'].includes(subject.status)) continue;
        incompleteSubjects.push(subjectEvaluationRecord(rule, subject, context.snapshot));
      }
    }
  }
  confirmed.sort(compareFinding);
  unresolved.sort(compareFinding);
  incompleteSubjects.sort(compareSubjectEvaluation);
  incompleteRules.sort((left, right) => left.ruleId.localeCompare(right.ruleId));

  const relationships = analyzeRuleRelationships(
    context.snapshot,
    entries.map((entry) => entry.rule)
  );
  const conflicts = relationships.conflicts.map(conflictRecord).sort(compareConflict);
  const potentialConflicts = relationships.potentialConflicts.map(conflictRecord).sort(compareConflict);

  const baseline = normalizeBaseline(context.baseline ?? null, profileId);
  const currentIds = new Set(confirmed.map((item) => item.id));
  const baselineById = new Map(baseline.findings.map((item) => [item.id, item]));
  const acceptedByCurrentRule = (item) => {
    const accepted = baselineById.get(item.id);
    return Boolean(
      accepted?.ruleFingerprint &&
      accepted.ruleFingerprint === item.ruleFingerprint
    );
  };
  const existing = confirmed.filter(acceptedByCurrentRule).map(item => {
    const accepted = baselineById.get(item.id);
    return { ...item, ...(accepted?.waiver ? { waiver: accepted.waiver, waiverStatus: waiverStatus(accepted.waiver) } : {}) };
  });
  const introduced = confirmed.filter((item) => !acceptedByCurrentRule(item));
  const resolved = [];
  const uncertain = [];
  const entriesByRule = new Map(entries.map((entry) => [entry.rule.id, entry]));
  const filesByPath = new Map(context.snapshot.files.map((file) => [cleanPath(file.path), file]));
  const coverageIncomplete = snapshotIncomplete(context.snapshot);
  for (const item of baseline.findings) {
    if (currentIds.has(item.id)) continue;
    const related = unresolved.filter((candidate) => candidate.ruleId === item.ruleId && candidate.sourcePath === item.sourcePath);
    const incompleteSubject = incompleteSubjects.find(
      (candidate) => candidate.ruleId === item.ruleId && candidate.sourcePath === item.sourcePath
    );
    const entry = entriesByRule.get(item.ruleId);
    const file = filesByPath.get(item.sourcePath);
    const scope = entry?.evaluation.scope?.find((subject) => subject.fileId === file?.id);
    const uncertainReason = related.length
      ? 'The governed source has unresolved structural evidence in the current snapshot.'
      : incompleteSubject
        ? `The governed source is ${incompleteSubject.status}: ${incompleteSubject.reason}`
      : !entry
        ? 'The baseline rule is absent from the active profile.'
        : !item.ruleFingerprint
          ? 'The baseline finding predates rule-definition tracking and needs review before it can be resolved.'
          : item.ruleFingerprint !== deterministicRuleFingerprint(entry.rule)
            ? 'The rule scope or deterministic check changed after this finding was accepted.'
        : entry.rule.check?.kind !== 'forbid-import'
          ? 'The baseline rule no longer has the deterministic check that produced this finding.'
          : !file
            ? 'The previously governed source is absent from the current inventory.'
            : !file.supported || coverageIncomplete
              ? 'Current scan coverage cannot establish that this finding was resolved.'
              : scope?.status !== 'applies'
                ? 'The source no longer belongs to the current rule scope.'
                : null;
    const debt = {
      ...item,
      fileId: file?.id ?? null,
      selectionId: file?.id ?? null,
      selectionKind: file ? 'file' : null,
    };
    if (uncertainReason) uncertain.push({ ...debt, reason: uncertainReason, unresolvedFindingIds: related.map((candidate) => candidate.id) });
    else resolved.push(debt);
  }

  const policy = normalizePolicy(options.failOn ?? profile.ci?.policy ?? profile.ci ?? 'advisory');
  const enforced = options.enforce === true || policy !== 'advisory';
  const gateFailed = enforced && (policy === 'all' ? confirmed.length > 0 : policy === 'new' && introduced.length > 0);
  const checkedEntries = entries.filter(({ rule }) => rule.check?.kind === 'forbid-import');
  const policyConflict = conflicts.length > 0;
  const incomplete = coverageIncomplete || unresolved.length > 0 || incompleteSubjects.length > 0 ||
    incompleteRules.length > 0 || uncertain.length > 0;
  const stale = staleRecords(context.agentAnalysis);
  const waiversNeedingReview = existing.filter(item => item.waiver && item.waiverStatus !== 'current');
  const collections = {
    confirmed,
    unresolved,
    existing,
    introduced,
    resolved,
    uncertain,
    incompleteSubjects,
    incompleteRules,
    conflicts,
    potentialConflicts,
    staleEvidence: stale,
    waiversNeedingReview,
  };
  const status = policyConflict
    ? 'policy-conflict'
    : gateFailed
      ? 'failed'
      : incomplete
        ? 'incomplete'
        : !checkedEntries.length
          ? 'not-evaluated'
          : confirmed.length
            ? 'findings'
            : 'clear';
  const rolloutOrder = ['candidate', 'advisory', 'new', 'all'];
  const rolloutStage = profileId ? policy : 'candidate';
  const rolloutIndex = rolloutOrder.indexOf(rolloutStage);
  const next = rolloutOrder[rolloutIndex + 1] ?? null;
  const blockingFindings = next === 'all' ? confirmed.length : next === 'new' ? introduced.length : 0;
  const promotionReasons = [
    ...(policyConflict ? ['Resolve contradictory rules.'] : []),
    ...(incomplete ? ['Complete unresolved or missing structural evaluation.'] : []),
    ...(!checkedEntries.length ? ['Configure a deterministic rule before evaluating readiness.'] : []),
    ...(blockingFindings ? [
      `The proposed gate would fail on ${blockingFindings} ${next === 'new' ? 'new' : 'confirmed'} ${blockingFindings === 1 ? 'finding' : 'findings'}.`
    ] : []),
  ];
  return {
    schemaVersion: 1,
    profileId,
    snapshotRevision: context.snapshot.revision ?? null,
    policy,
    enforced,
    gateFailed,
    status,
    exitCode: enforced && policyConflict ? 2 : gateFailed ? 4 : enforced && incomplete ? 2 : 0,
    policyValid: !policyConflict,
    rollout: {
      stage: rolloutStage,
      promotionReady: Boolean(next) && !promotionReasons.length,
      next,
      reasons: next ? promotionReasons : [],
      steps: rolloutOrder.map((step, index) => ({
        id: step,
        status: index < rolloutIndex ? 'complete' : index === rolloutIndex ? 'current' : 'future',
      })),
    },
    baseline: {
      present: context.baseline !== null && context.baseline !== undefined,
      findings: baseline.findings.length,
      note: policy === 'new' && context.baseline == null
        ? 'No accepted baseline was supplied. Every confirmed finding is treated as newly introduced.'
        : null,
    },
    counts: Object.fromEntries(Object.entries(collections).map(([key, items]) => [key, items.length])),
    collections,
    coverage: coverageSummary(context.snapshot, entries),
  };
}

function publicCheck(result, offset, limit) {
  const { collections, ...summary } = result;
  return {
    ...summary,
    ...Object.fromEntries(Object.entries(collections).map(([key, items]) => [key, page(items, offset, limit)])),
  };
}

/** Read the optional reviewed baseline without following links outside the subject. */
export async function readPotetoBaseline(root, expectedHash = undefined) {
  const repositoryRoot = await realpath(path.resolve(root));
  const filename = path.join(repositoryRoot, '.poteto', 'baseline.json');
  let info;
  try {
    info = await lstat(filename);
  } catch (error) {
    if (error.code === 'ENOENT') {
      if (expectedHash !== undefined && expectedHash !== null) throw baselineChanged();
      return null;
    }
    throw new PotetoCheckError(`Could not inspect Poteto baseline: ${error.message}`, 'POTETO_BASELINE');
  }
  if (expectedHash === null) throw baselineChanged();
  if (expectedHash !== undefined && (typeof expectedHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(expectedHash)))
    throw new PotetoCheckError('Expected baseline hash is invalid.', 'POTETO_BASELINE');
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BASELINE_BYTES)
    throw new PotetoCheckError('Poteto baseline must be a regular JSON file no larger than 1 MiB.', 'POTETO_BASELINE');
  const resolved = await realpath(filename);
  if (!inside(repositoryRoot, resolved)) throw new PotetoCheckError('Poteto baseline resolves outside the repository.', 'POTETO_BASELINE');
  const bytes = await readFile(resolved);
  const hash = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (expectedHash !== undefined && hash !== expectedHash) throw baselineChanged();
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new PotetoCheckError(`Poteto baseline is invalid JSON: ${error.message}`, 'POTETO_BASELINE');
  }
  return normalizeBaseline(value, null);
}

function baselineChanged() {
  return Object.assign(
    new PotetoCheckError('Poteto baseline changed. Refresh before using this maintenance result.', 'RULES_STALE'),
    { status: 409 }
  );
}

/** Return reproducible baseline content; the caller decides whether to write it. */
export function capturePotetoBaseline(context) {
  validateContext(context);
  const profile = context.potetoProject?.profile ?? context.project?.profile ?? context.project ?? {};
  const baseline = {
    schemaVersion: 1,
    profileId: profile.projectId ?? profile.profileId ?? null,
    snapshotRevision: context.snapshot.revision ?? null,
    findings: collectConfirmed(context).map(compactBaselineFinding),
  };
  const bytes = Buffer.byteLength(JSON.stringify(baseline, null, 2) + '\n');
  if (bytes > MAX_BASELINE_BYTES) {
    throw new PotetoCheckError(
      `The proposed Poteto baseline is ${bytes} bytes and exceeds the ${MAX_BASELINE_BYTES}-byte limit. Narrow the rule scopes or resolve findings before capturing it.`,
      'POTETO_BASELINE'
    );
  }
  return baseline;
}

/** Review tracked and untracked working-tree changes since a Git commit. */
export async function potetoReview(context, options = {}) {
  validateContext(context);
  if (typeof context.root !== 'string' || !context.root) throw new PotetoCheckError('A repository root is required for review.');
  const requestedSince = revision(options.since);
  const changeSet = await gitChanges(context.root, requestedSince);
  const { changes, baseCommit } = changeSet;
  const changedPaths = new Set(changes.flatMap((item) => [item.path, item.previousPath]).filter(Boolean));
  const baselineFileChanged = changes.some((item) => item.path === BASELINE_FILE || item.previousPath === BASELINE_FILE);
  const configurationChanges = changes.filter((item) => CONFIG_FILE.test(item.path) || (item.previousPath && CONFIG_FILE.test(item.previousPath)));
  const affected = affectedFiles(context.snapshot, changedPaths, configurationChanges, changes);
  const affectedIds = new Set(affected.map((item) => item.fileId));
  const evaluated = evaluatePoteto(context, options);
  const comparison = await compareBaseSnapshot(context, baseCommit, changes, configurationChanges, options);
  const { baselineChanges: comparedBaselineChanges, ...baseComparison } = comparison;
  const { changedFindingIds = [], ...baselineChanges } = comparedBaselineChanges;
  const filtered = filterCheck(
    evaluated,
    affectedIds,
    changedPaths,
    options,
    new Set(baselineFileChanged ? changedFindingIds : []),
  );
  const stale = staleRecords(context.agentAnalysis).filter((record) =>
    configurationChanges.length || record.fileIds.some((fileId) => affectedIds.has(fileId))
  );
  const limit = integer(options.limit, 50, 1, MAX_ITEMS, 'limit');
  const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const affectedRules = context.rules.flatMap((entry) => {
    const rule = entry.rule ?? entry;
    const evaluation = !entry.stale && isCurrentEvaluation(entry.evaluation, context.snapshot)
      ? entry.evaluation
      : evaluateRule(context.snapshot, rule);
    return evaluation.scope?.some((subject) => affectedIds.has(subject.fileId))
      ? [{ ruleId: rule.id, title: rule.title, selectionId: rule.id, selectionKind: 'rule' }]
      : [];
  });
  const comparisonIncomplete = baseComparison.status !== 'compared' ||
    (baselineFileChanged && baselineChanges.status === 'unavailable');
  const acceptedDebtChanged = baselineFileChanged && baselineChanges.status === 'changed';
  const reviewStatus = ['failed', 'policy-conflict'].includes(filtered.status)
    ? filtered.status
    : comparisonIncomplete
      ? 'incomplete'
      : acceptedDebtChanged && ['clear', 'findings', 'not-evaluated'].includes(filtered.status)
        ? 'baseline-changed'
        : filtered.status;
  const reviewExitCode = filtered.exitCode || (filtered.enforced && comparisonIncomplete ? 2 : 0);
  return {
    ...filtered,
    status: reviewStatus,
    exitCode: reviewExitCode,
    since: requestedSince,
    baseCommit,
    changed: page(changes, offset, limit),
    affected: page(affected, offset, limit),
    affectedRules: page(affectedRules, offset, limit),
    configurationChanges: page(configurationChanges.map((item) => ({ ...item, impact: 'Resolution context may affect importers in this area.' })), offset, limit),
    baselineChanges,
    sourceFindingChanges: baseComparison,
    staleEvidence: page(stale, offset, limit),
    counts: { ...filtered.counts, changed: changes.length, affected: affected.length, affectedRules: affectedRules.length,
      configurationChanges: configurationChanges.length, baselineAdded: baselineChanges.counts?.added ?? 0,
      baselineRemoved: baselineChanges.counts?.removed ?? 0, baselineModified: baselineChanges.counts?.modified ?? 0,
      staleEvidence: stale.length },
  };
}

async function compareBaseSnapshot(context, since, changes, configurationChanges, options) {
  let extracted;
  try {
    extracted = await extractGitTree(context.root, since);
  } catch (error) {
    return { ...unavailableComparison(error.message), baselineChanges: unavailableBaselineComparison(error.message) };
  }
  try {
    let baselineChanges;
    try {
      const baseBaseline = await readPotetoBaseline(extracted.root);
      const profile = context.potetoProject?.profile ?? context.project?.profile ?? context.project ?? {};
      baselineChanges = compareReviewedBaselines(
        baseBaseline,
        context.baseline ?? null,
        profile.projectId ?? profile.profileId ?? null,
        options,
      );
    } catch (error) {
      baselineChanges = unavailableBaselineComparison(error.message);
    }
    const settings = context.snapshot.scanSettings ?? {};
    const scanOptions = {
      ...(Number.isSafeInteger(settings.budgetMiB) && { maxTotalAnalyzedBytes: settings.budgetMiB * 1048576 }),
      ...(Array.isArray(settings.scope) && { scope: settings.scope }),
    };
    const baseSnapshot = await scanRepository(extracted.root, scanOptions);
    baseSnapshot.scanSettings = settings;
    let baseRules;
    let historicalRulesLoaded = false;
    if (typeof options.loadBaseRules === 'function') {
      baseRules = await options.loadBaseRules(extracted.root, baseSnapshot);
      historicalRulesLoaded = true;
    } else if (context.potetoProject?.present || context.project?.present) {
      const baseProject = await loadPotetoProject(extracted.root, baseSnapshot);
      if (baseProject.errors?.length) throw new PotetoCheckError(`Base Poteto profile is invalid: ${baseProject.errors.join('; ')}`, 'POTETO_BASE_RULES');
      baseRules = baseProject.rules;
      historicalRulesLoaded = true;
    } else baseRules = context.rules;
    const base = evaluatePoteto({ ...context, snapshot: baseSnapshot, rules: baseRules, baseline: null, agentAnalysis: null }, { ...options, failOn: 'advisory', enforce: false });
    const current = evaluatePoteto(context, { ...options, failOn: 'advisory', enforce: false });
    const baseById = new Map(base.collections.confirmed.map((item) => [item.id, item]));
    const currentById = new Map(current.collections.confirmed.map((item) => [item.id, item]));
    const changedRuleIds = differingRules(baseRules, context.rules);
    const renamed = new Map(changes.filter((item) => item.status === 'renamed').map((item) => [item.previousPath, item.path]));
    const direct = new Set(changes.flatMap((item) => [item.path, item.previousPath]).filter(Boolean));
    const relevant = (item) => direct.has(item.sourcePath) || direct.has(item.targetPath) || configurationChanges.length > 0 || changedRuleIds.has(item.ruleId);
    const relevantIncomplete = (result) =>
      result.collections.unresolved.some(relevant) ||
      result.collections.incompleteSubjects.some(relevant);
    const baseIncomplete = snapshotIncomplete(baseSnapshot) || relevantIncomplete(base);
    const currentIncomplete = snapshotIncomplete(context.snapshot) || relevantIncomplete(current);
    const annotate = (item, kind) => ({
      ...item,
      changeKind: changedRuleIds.has(item.ruleId)
        ? 'rule-definition'
        : renamed.has(item.sourcePath) || [...renamed.values()].includes(item.sourcePath)
          ? 'move'
          : configurationChanges.length
            ? 'resolution-context'
            : 'source',
      confidence: kind === 'added' && baseIncomplete || kind === 'removed' && currentIncomplete ? 'uncertain-coverage' : 'established',
    });
    const added = current.collections.confirmed.filter((item) => !baseById.has(item.id) && relevant(item)).map((item) => annotate(item, 'added'));
    const retained = current.collections.confirmed.filter((item) => baseById.has(item.id) && relevant(item)).map((item) => annotate(item, 'retained'));
    const removedCandidates = base.collections.confirmed.filter((item) => !currentById.has(item.id) && relevant(item)).map((item) => annotate(item, 'removed'));
    const uncertain = removedCandidates.filter((item) => item.confidence !== 'established' || item.changeKind === 'rule-definition');
    const removed = removedCandidates.filter((item) => !uncertain.includes(item));
    const limit = integer(options.limit, 50, 1, MAX_ITEMS, 'limit');
    const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
    return {
      status: baseIncomplete || currentIncomplete ? 'incomplete' : 'compared',
      baseRevision: baseSnapshot.revision,
      rulePolicy: historicalRulesLoaded ? 'base commit and working-tree definitions' : 'current workspace definitions applied to both snapshots',
      reasons: [
        ...(baseIncomplete ? ['The base snapshot cannot completely evaluate the affected governed subjects.'] : []),
        ...(currentIncomplete ? ['The current snapshot cannot completely evaluate the affected governed subjects.'] : []),
        ...(!historicalRulesLoaded && changedRuleIds.size ? ['Historical rule definitions were unavailable; rule-definition changes are conservative.'] : []),
      ],
      counts: { added: added.length, retained: retained.length, removed: removed.length, uncertain: uncertain.length },
      added: page(added, offset, limit),
      retained: page(retained, offset, limit),
      removed: page(removed, offset, limit),
      uncertain: page(uncertain, offset, limit),
      baselineChanges,
    };
  } catch (error) {
    return { ...unavailableComparison(error.message), baselineChanges: unavailableBaselineComparison(error.message) };
  } finally {
    await rm(extracted.root, { recursive: true, force: true });
  }
}

function unavailableComparison(reason) {
  return { status: 'unavailable', reasons: [reason], counts: null, added: null, retained: null, removed: null, uncertain: null };
}

function compareReviewedBaselines(baseValue, currentValue, profileId, options) {
  const basePresent = baseValue !== null && baseValue !== undefined;
  const currentPresent = currentValue !== null && currentValue !== undefined;
  const base = normalizeBaseline(baseValue, profileId);
  const current = normalizeBaseline(currentValue, profileId);
  const baseById = new Map(base.findings.map((item) => [item.id, item]));
  const currentById = new Map(current.findings.map((item) => [item.id, item]));
  const sameRecord = (left, right) =>
    left.ruleId === right.ruleId && left.sourcePath === right.sourcePath &&
    (left.ruleFingerprint ?? null) === (right.ruleFingerprint ?? null) &&
    JSON.stringify(left.waiver ?? null) === JSON.stringify(right.waiver ?? null);
  const record = (item, changeKind) => ({
    ...item,
    changeKind,
    message: changeKind === 'accepted-debt-added'
      ? 'This finding was added to the reviewed-debt baseline.'
      : changeKind === 'accepted-debt-removed'
        ? 'This finding was removed from the reviewed-debt baseline.'
        : 'The reviewed-debt record changed without changing its stable finding ID.',
  });
  const added = current.findings
    .filter((item) => !baseById.has(item.id))
    .map((item) => record(item, 'accepted-debt-added'));
  const removed = base.findings
    .filter((item) => !currentById.has(item.id))
    .map((item) => record(item, 'accepted-debt-removed'));
  const modified = current.findings
    .filter((item) => baseById.has(item.id) && !sameRecord(baseById.get(item.id), item))
    .map((item) => ({
      ...record(item, 'accepted-debt-modified'),
      previous: baseById.get(item.id),
    }));
  const retained = current.findings.filter((item) => {
    const previous = baseById.get(item.id);
    return previous && sameRecord(previous, item);
  });
  const limit = integer(options.limit, 50, 1, MAX_ITEMS, 'limit');
  const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  return {
    status: added.length || removed.length || modified.length ? 'changed' : 'unchanged',
    basePresent,
    currentPresent,
    impact: 'The working-tree baseline controls which confirmed findings count as accepted debt.',
    counts: { added: added.length, removed: removed.length, modified: modified.length, retained: retained.length },
    added: page(added, offset, limit),
    removed: page(removed, offset, limit),
    modified: page(modified, offset, limit),
    retained: page(retained, offset, limit),
    changedFindingIds: [...new Set([...added, ...removed, ...modified].map((item) => item.id))],
  };
}

function unavailableBaselineComparison(reason) {
  return {
    status: 'unavailable',
    reasons: [reason],
    counts: null,
    added: null,
    removed: null,
    modified: null,
    retained: null,
    changedFindingIds: [],
  };
}

export async function gitChanges(root, base) {
  const since = revision(base);
  let repositoryRoot;
  try {
    const { stdout } = await safeGit(root, ['rev-parse', '--show-toplevel'], { maxBuffer: 1024 * 1024 });
    repositoryRoot = await realpath(stdout.trim());
    if (!samePath(repositoryRoot, await realpath(path.resolve(root))))
      throw new PotetoCheckError('Poteto review requires the Git repository root.', 'POTETO_GIT_ROOT');
  } catch (error) {
    if (error instanceof PotetoCheckError) throw error;
    throw new PotetoCheckError('Poteto review requires a Git repository root.', 'POTETO_GIT_ROOT');
  }
  let baseCommit;
  try {
    const { stdout } = await safeGit(repositoryRoot, ['rev-parse', '--verify', `${since}^{commit}`], { maxBuffer: 1024 * 1024 });
    baseCommit = stdout.trim();
  } catch {
    throw new PotetoCheckError(`Could not resolve review base ${since}.`, 'POTETO_GIT_BASE');
  }
  try {
    const [tracked, untracked] = await Promise.all([
      safeGit(repositoryRoot, ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--name-status', '-z', '--find-renames=50%', baseCommit, '--'], { maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' }),
      safeGit(repositoryRoot, ['ls-files', '--others', '--exclude-standard', '-z'], { maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' }),
    ]);
    const changes = parseNameStatus(tracked.stdout);
    for (const name of nulStrings(untracked.stdout)) changes.push({ status: 'untracked', path: cleanPath(name) });
    return { baseCommit, changes: changes.sort((left, right) => left.path.localeCompare(right.path) || left.status.localeCompare(right.status)) };
  } catch (error) {
    throw new PotetoCheckError(`Could not read Git changes: ${error.message}`, 'POTETO_GIT');
  }
}

export async function safeGit(root, command, options = {}) {
  const filterConfig = await filterOverrides(root);
  return exec('git', ['-c', 'core.fsmonitor=false', ...filterConfig, '-C', root, ...command], {
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    ...options,
  });
}

async function filterOverrides(root) {
  const key = path.resolve(root);
  if (filterConfigCache.has(key)) return filterConfigCache.get(key);
  let output = '';
  try {
    const result = await exec('git', ['-c', 'core.fsmonitor=false', '-C', root, 'config', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process|smudge|required)$'], {
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      maxBuffer: 1024 * 1024,
    });
    output = result.stdout;
  } catch (error) {
    if (error.code !== 1) throw error;
  }
  const drivers = new Set(output.split(/\r?\n/).map((line) => /^filter\.(.+)\.(?:clean|process|smudge|required)$/.exec(line)?.[1]).filter(Boolean));
  const args = [...drivers].sort().flatMap((driver) => [
    '-c', `filter.${driver}.clean=`, '-c', `filter.${driver}.process=`,
    '-c', `filter.${driver}.smudge=`, '-c', `filter.${driver}.required=false`,
  ]);
  filterConfigCache.set(key, args);
  return args;
}

async function extractGitTree(repository, revision) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-poteto-base-'));
  try {
    const { stdout } = await safeGit(repository, ['ls-tree', '-rlz', '--full-tree', revision], {
      maxBuffer: 64 * 1024 * 1024,
      encoding: 'buffer',
    });
    const entries = [];
    let totalBytes = 0;
    const pathKeys = new Set();
    for (const record of nulStrings(stdout)) {
      const separator = record.indexOf('\t');
      const header = separator < 0 ? '' : record.slice(0, separator);
      const name = separator < 0 ? '' : record.slice(separator + 1);
      const match = /^(\d+)\s+(\w+)\s+([0-9a-f]{40,64})\s+(-|\d+)$/.exec(header);
      if (!match || match[2] !== 'blob' || match[1] === '120000') continue;
      const relative = safeTreePath(name);
      const pathKey = process.platform === 'win32' ? relative.toLowerCase() : relative;
      if (pathKeys.has(pathKey)) throw new PotetoCheckError(`The Git base has colliding path ${relative}.`, 'POTETO_BASE_SCAN');
      pathKeys.add(pathKey);
      const size = Number(match[4]);
      if (!Number.isSafeInteger(size) || size < 0) throw new PotetoCheckError(`Git tree has no usable size for ${relative}.`, 'POTETO_BASE_SCAN');
      totalBytes += size;
      if (entries.length >= MAX_BASE_FILES || totalBytes > MAX_BASE_BYTES)
        throw new PotetoCheckError('The base tree exceeds the bounded comparison limit.', 'POTETO_BASE_SCAN');
      entries.push({ sha: match[3], relative, size });
    }
    await materializeBlobs(repository, root, entries);
    return { root, files: entries.length, bytes: totalBytes };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

async function materializeBlobs(repository, root, entries) {
  const child = spawn('git', ['-c', 'core.fsmonitor=false', '-C', repository, 'cat-file', '--batch'], {
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const reader = new BatchReader(child.stdout);
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const completion = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr.trim() || `git cat-file exited with ${code}`)));
  });
  try {
    for (const entry of entries) {
      if (!child.stdin.write(`${entry.sha}\n`)) await new Promise((resolve) => child.stdin.once('drain', resolve));
      const header = (await reader.line()).toString('utf8');
      const match = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(header);
      if (!match || match[1] !== entry.sha || Number(match[2]) !== entry.size)
        throw new PotetoCheckError(`Git returned inconsistent content for ${entry.relative}.`, 'POTETO_BASE_SCAN');
      const content = await reader.bytes(entry.size);
      const terminator = await reader.bytes(1);
      if (terminator[0] !== 10) throw new PotetoCheckError(`Git returned malformed content for ${entry.relative}.`, 'POTETO_BASE_SCAN');
      const filename = path.join(root, ...entry.relative.split('/'));
      await mkdir(path.dirname(filename), { recursive: true });
      await writeFile(filename, content);
    }
    child.stdin.end();
    await completion;
  } catch (error) {
    child.stdin.destroy();
    child.kill();
    await completion.catch(() => {});
    throw error;
  }
}

class BatchReader {
  constructor(stream) {
    this.iterator = stream[Symbol.asyncIterator]();
    this.buffer = Buffer.alloc(0);
  }

  async fill(size, newline = false) {
    const chunks = [this.buffer];
    let length = this.buffer.length;
    let newlineFound = this.buffer.indexOf(10) >= 0;
    while (newline ? !newlineFound : length < size) {
      const next = await this.iterator.next();
      if (next.done) throw new PotetoCheckError('Git ended the base-tree stream early.', 'POTETO_BASE_SCAN');
      chunks.push(next.value);
      length += next.value.length;
      newlineFound ||= next.value.indexOf(10) >= 0;
    }
    if (chunks.length > 1) this.buffer = Buffer.concat(chunks, length);
  }

  async line() {
    await this.fill(0, true);
    const end = this.buffer.indexOf(10);
    const result = this.buffer.subarray(0, end);
    this.buffer = this.buffer.subarray(end + 1);
    return result;
  }

  async bytes(size) {
    await this.fill(size);
    const result = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return result;
  }
}

function safeTreePath(value) {
  if (value.includes('\\')) throw new PotetoCheckError('The Git base contains a checkout-incompatible path.', 'POTETO_BASE_SCAN');
  const normalized = cleanPath(value);
  const invalidPart = normalized.split('/').some((part) =>
    !part || part === '..' || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)
  );
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || invalidPart)
    throw new PotetoCheckError('The Git base contains an unsafe path.', 'POTETO_BASE_SCAN');
  return normalized;
}

function differingRules(baseEntries, currentEntries) {
  const normalized = (entry) => {
    const rule = entry.rule ?? entry;
    return [rule.id, JSON.stringify({ include: rule.include, exclude: rule.exclude, check: rule.check ?? null })];
  };
  const base = new Map(baseEntries.map(normalized));
  const current = new Map(currentEntries.map(normalized));
  return new Set([...new Set([...base.keys(), ...current.keys()])].filter((id) => base.get(id) !== current.get(id)));
}

function parseNameStatus(value) {
  const tokens = nulStrings(value);
  const result = [];
  for (let cursor = 0; cursor < tokens.length;) {
    const code = tokens[cursor++];
    if (/^[RC]/.test(code)) {
      const previousPath = cleanPath(tokens[cursor++]);
      result.push({ status: code[0] === 'R' ? 'renamed' : 'copied', path: cleanPath(tokens[cursor++]), previousPath, similarity: Number(code.slice(1)) || null });
    } else {
      const names = { A: 'added', M: 'modified', D: 'deleted', T: 'type-changed', U: 'unmerged' };
      result.push({ status: names[code[0]] ?? code, path: cleanPath(tokens[cursor++]) });
    }
  }
  return result;
}

function nulStrings(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value ?? '');
  return buffer.toString('utf8').split('\0').filter(Boolean);
}

function affectedFiles(snapshot, changedPaths, configChanges, changes) {
  const filesByPath = new Map(snapshot.files.map((file) => [cleanPath(file.path), file]));
  const filesById = new Map(snapshot.files.map((file) => [file.id, file]));
  const affected = new Map();
  for (const changedPath of changedPaths) {
    const file = filesByPath.get(cleanPath(changedPath));
    if (file) addAffected(affected, file, 'changed-source');
  }
  if (configChanges.length) {
    for (const file of snapshot.files) addAffected(affected, file, 'configuration-context');
  }
  const changedFileIds = new Set(
    [...changedPaths].map((changedPath) => filesByPath.get(cleanPath(changedPath))?.id).filter(Boolean)
  );
  for (const edge of snapshot.edges ?? []) {
    if (!changedFileIds.has(edge.targetId)) continue;
    const source = filesById.get(edge.sourceId);
    if (source) addAffected(affected, source, 'dependency-target-change');
  }
  if (changes.some((change) => ['deleted', 'renamed'].includes(change.status))) {
    const sourceIds = new Set((snapshot.edges ?? []).map((edge) => edge.sourceId));
    for (const file of snapshot.files) if (sourceIds.has(file.id)) addAffected(affected, file, 'dependency-target-change');
  }
  return [...affected.values()].map((item) => ({ ...item, reasons: [...item.reasons].sort() })).sort((a, b) => a.path.localeCompare(b.path));
}

function addAffected(map, file, reason) {
  if (!map.has(file.id)) map.set(file.id, { fileId: file.id, path: file.path, selectionId: file.id, selectionKind: 'file', reasons: new Set() });
  map.get(file.id).reasons.add(reason);
}

function filterCheck(check, affectedIds, affectedPaths, options, acceptanceChangedIds = new Set()) {
  const limit = integer(options.limit, 50, 1, MAX_ITEMS, 'limit');
  const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const collections = {};
  for (const key of ['confirmed', 'unresolved', 'existing', 'introduced', 'resolved', 'uncertain', 'incompleteSubjects']) {
    collections[key] = check.collections[key].filter((item) =>
      acceptanceChangedIds.has(item.id) || (item.fileId ? affectedIds.has(item.fileId) : affectedPaths.has(item.sourcePath))
    );
  }
  // A deterministic rule that matched no governed files is a project-level
  // uncertainty. Keep it visible even when a changed-file review has no
  // individual file to associate with it.
  collections.incompleteRules = check.collections.incompleteRules;
  // A contradictory rule set is invalid project input even when this batch did not edit its subjects.
  collections.conflicts = check.collections.conflicts;
  collections.potentialConflicts = check.collections.potentialConflicts;
  const gateFailed = check.enforced && (check.policy === 'all'
    ? collections.confirmed.length > 0
    : check.policy === 'new' && collections.introduced.length > 0);
  const policyConflict = collections.conflicts.length > 0;
  const incomplete = collections.unresolved.length > 0 || collections.incompleteSubjects.length > 0 ||
    collections.incompleteRules.length > 0 ||
    collections.uncertain.length > 0 || (check.coverage.inventoryTruncated && affectedIds.size > 0);
  const { collections: ignored, ...summary } = check;
  return {
    ...summary,
    gateFailed,
    status: policyConflict ? 'policy-conflict' : gateFailed ? 'failed' : incomplete ? 'incomplete' : check.coverage.deterministicRules === 0 ? 'not-evaluated' : collections.confirmed.length ? 'findings' : 'clear',
    exitCode: check.enforced && policyConflict ? 2 : gateFailed ? 4 : check.enforced && incomplete ? 2 : 0,
    policyValid: !policyConflict,
    counts: Object.fromEntries(Object.entries(collections).map(([key, items]) => [key, items.length])),
    ...Object.fromEntries(Object.entries(collections).map(([key, items]) => [key, page(items, offset, limit)])),
  };
}

function collectConfirmed(context) {
  return context.rules.flatMap((entry) => {
    const rule = entry.rule ?? entry;
    return evaluateRule(context.snapshot, rule).findings
      .filter((finding) => finding.status === 'violation-found')
      .map((finding) => findingRecord(rule, finding, context.snapshot));
  }).sort(compareFinding);
}

function findingRecord(rule, finding, snapshot) {
  const file = snapshot.files.find((candidate) => candidate.id === finding.fileId);
  const sourcePath = cleanPath(finding.sourcePath ?? file?.path ?? finding.fileId);
  const identity = [rule.id, sourcePath, finding.edgeId ?? '', finding.targetPath ?? '', finding.status, stableMessage(finding.message)];
  return {
    id: `finding:${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)}`,
    ruleId: rule.id,
    fileId: finding.fileId,
    sourcePath,
    edgeId: finding.edgeId ?? null,
    line: finding.line ?? null,
    status: finding.status,
    message: finding.message,
    targetPath: finding.targetPath ?? null,
    ruleFingerprint: deterministicRuleFingerprint(rule),
    selectionId: finding.edgeId ?? finding.fileId,
    selectionKind: finding.edgeId ? 'edge' : 'file',
  };
}

function compactBaselineFinding(finding) {
  return {
    id: finding.id,
    ruleId: finding.ruleId,
    sourcePath: finding.sourcePath,
    ruleFingerprint: finding.ruleFingerprint,
  };
}

function subjectEvaluationRecord(rule, evaluation, snapshot) {
  const file = snapshot.files.find((candidate) => candidate.id === evaluation.fileId);
  const sourcePath = cleanPath(evaluation.path ?? file?.path ?? evaluation.fileId);
  return {
    id: `evaluation:${createHash('sha256').update(JSON.stringify([rule.id, sourcePath, evaluation.status])).digest('hex').slice(0, 24)}`,
    ruleId: rule.id,
    fileId: evaluation.fileId,
    sourcePath,
    status: evaluation.status,
    reason: evaluation.reason,
    selectionId: evaluation.fileId,
    selectionKind: 'file',
  };
}

function conflictRecord(conflict) {
  const identity = [conflict.ruleIds, conflict.sourceFileIds, conflict.targetFileIds, conflict.externalTargets];
  if (conflict.status === 'potential') identity.push(conflict.targetSelectors);
  return {
    id: `conflict:${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)}`,
    ...conflict,
    selectionId: conflict.ruleIds[0],
    selectionKind: 'rule',
  };
}

function stableMessage(message) {
  return String(message ?? '').replace(/"[^"]+"/g, '"<reference>"');
}

function deterministicRuleFingerprint(rule) {
  return `sha256:${createHash('sha256').update(JSON.stringify({
    include: rule.include ?? [], exclude: rule.exclude ?? [], check: rule.check ?? null,
  })).digest('hex')}`;
}

function staleRecords(analysis) {
  if (!analysis) return [];
  return ['groups', 'roles', 'relationships', 'assessments', 'evidenceLinks'].flatMap((collection) =>
    (analysis[collection] ?? []).filter((record) => record.stale).map((record) => ({
      id: record.id ?? record.nodeId ?? record.ruleId,
      kind: collection,
      staleReasons: record.staleReasons ?? [],
      fileIds: Object.keys(record.sourceHashes ?? {}),
    }))
  );
}

function normalizeBaseline(value, profileId) {
  if (value === null || value === undefined) return { schemaVersion: 1, profileId, findings: [] };
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1 || !Array.isArray(value.findings))
    throw new PotetoCheckError('Poteto baseline must use schemaVersion 1 and contain a findings array.', 'POTETO_BASELINE');
  if (profileId && value.profileId !== profileId) {
    const reason = value.profileId ? 'belongs to a different profile' : 'has no project identity';
    throw new PotetoCheckError(
      `Poteto baseline ${reason}. Regenerate it for profile ${profileId} before using reviewed debt.`,
      'POTETO_BASELINE'
    );
  }
  const ids = new Set();
  const findings = value.findings.map((finding, index) => {
    if (!finding || typeof finding !== 'object' || Array.isArray(finding) ||
        typeof finding.id !== 'string' || !finding.id || finding.id.length > 200 ||
        typeof finding.ruleId !== 'string' || !finding.ruleId || finding.ruleId.length > 200 ||
        typeof finding.sourcePath !== 'string')
      throw new PotetoCheckError(`Poteto baseline finding ${index} is invalid.`, 'POTETO_BASELINE');
    if (ids.has(finding.id)) throw new PotetoCheckError(`Poteto baseline repeats finding ID ${finding.id}.`, 'POTETO_BASELINE');
    ids.add(finding.id);
    const sourcePath = baselinePath(finding.sourcePath, `finding ${index} sourcePath`);
    if (finding.ruleFingerprint !== undefined &&
        (typeof finding.ruleFingerprint !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(finding.ruleFingerprint))) {
      throw new PotetoCheckError(`Poteto baseline finding ${index} has an invalid rule fingerprint.`, 'POTETO_BASELINE');
    }
    const waiver = normalizeWaiver(finding.waiver, index);
    return {
      id: finding.id,
      ruleId: finding.ruleId,
      sourcePath,
      ...(finding.ruleFingerprint ? { ruleFingerprint: finding.ruleFingerprint } : {}),
      ...(waiver ? { waiver } : {}),
    };
  });
  if (value.profileId !== null && value.profileId !== undefined &&
      (typeof value.profileId !== 'string' || !value.profileId || value.profileId.length > 200)) {
    throw new PotetoCheckError('Poteto baseline profileId is invalid.', 'POTETO_BASELINE');
  }
  if (value.snapshotRevision !== null && value.snapshotRevision !== undefined &&
      (typeof value.snapshotRevision !== 'string' || value.snapshotRevision.length > 500)) {
    throw new PotetoCheckError('Poteto baseline snapshotRevision is invalid.', 'POTETO_BASELINE');
  }
  return { schemaVersion: 1, profileId: value.profileId ?? null, snapshotRevision: value.snapshotRevision ?? null, findings };
}

function normalizeWaiver(value, index) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PotetoCheckError(`Poteto baseline finding ${index} waiver is invalid.`, 'POTETO_BASELINE');
  const allowed = new Set(['reason', 'owner', 'approvedBy', 'issue', 'reviewAfter']);
  const unknown = Object.keys(value).find(key => !allowed.has(key));
  if (unknown) throw new PotetoCheckError(`Poteto baseline finding ${index} waiver has unknown field ${unknown}.`, 'POTETO_BASELINE');
  const result = {};
  for (const field of ['reason', 'owner', 'approvedBy', 'issue']) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== 'string' || !value[field].trim() || value[field].length > 2_000)
      throw new PotetoCheckError(`Poteto baseline finding ${index} waiver ${field} is invalid.`, 'POTETO_BASELINE');
    result[field] = value[field].trim();
  }
  if (value.reviewAfter !== undefined) {
    const parsed = typeof value.reviewAfter === 'string' ? new Date(value.reviewAfter + 'T00:00:00Z') : null;
    if (!parsed || !/^\d{4}-\d{2}-\d{2}$/.test(value.reviewAfter) || Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== value.reviewAfter)
      throw new PotetoCheckError(`Poteto baseline finding ${index} waiver reviewAfter must be YYYY-MM-DD.`, 'POTETO_BASELINE');
    result.reviewAfter = value.reviewAfter;
  }
  if (!result.reason) throw new PotetoCheckError(`Poteto baseline finding ${index} waiver needs a reason.`, 'POTETO_BASELINE');
  return result;
}

function waiverStatus(waiver, now = new Date()) {
  if (!waiver?.reviewAfter) return 'review-date-not-set';
  const due = Date.parse(waiver.reviewAfter + 'T23:59:59Z');
  if (due < now.getTime()) return 'review-overdue';
  return due - now.getTime() <= 30 * 24 * 60 * 60 * 1000 ? 'review-soon' : 'current';
}

function baselinePath(value, label) {
  const normalized = cleanPath(value);
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) ||
      normalized.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new PotetoCheckError(`Poteto baseline ${label} must be a safe repository-relative path.`, 'POTETO_BASELINE');
  }
  return normalized;
}

function coverageSummary(snapshot, entries) {
  const evaluations = entries.flatMap((entry) => entry.evaluation.evaluations ?? []);
  return {
    inventoriedFiles: snapshot.coverage?.inventoriedFiles ?? snapshot.files.length,
    inventoryTruncated: Boolean(snapshot.inventoryTruncated || snapshot.coverage?.inventoryTruncated),
    parsedFiles: snapshot.coverage?.parsedFiles ?? snapshot.files.filter((file) => file.supported).length,
    skippedFiles: (snapshot.coverage?.skippedByLimit ?? 0) + (snapshot.coverage?.skippedByError ?? 0),
    evaluatedSubjects: evaluations.length,
    notEvaluated: evaluations.filter((item) => item.status === 'not-evaluated').length,
    unresolved: evaluations.filter((item) => item.status === 'unresolved').length,
    deterministicRules: entries.filter((entry) => entry.rule.check?.kind === 'forbid-import').length,
    guidanceOnlyRules: entries.filter((entry) => entry.rule.check?.kind !== 'forbid-import').length,
  };
}

function snapshotIncomplete(snapshot) {
  return Boolean(
    snapshot.inventoryTruncated ||
    snapshot.coverage?.inventoryTruncated
  );
}

function page(items, offset, limit) {
  const selected = items.slice(offset, offset + limit);
  const nextOffset = offset + selected.length < items.length ? offset + selected.length : null;
  return { items: selected, total: items.length, offset, limit, returned: selected.length, truncated: nextOffset !== null, nextOffset };
}

function compareFinding(left, right) {
  return left.ruleId.localeCompare(right.ruleId) || left.sourcePath.localeCompare(right.sourcePath) || left.id.localeCompare(right.id);
}

function compareSubjectEvaluation(left, right) {
  return left.ruleId.localeCompare(right.ruleId) || left.sourcePath.localeCompare(right.sourcePath) || left.status.localeCompare(right.status);
}

function compareConflict(left, right) {
  return left.ruleIds.join('\0').localeCompare(right.ruleIds.join('\0')) || left.id.localeCompare(right.id);
}

function normalizePolicy(value) {
  if (!['advisory', 'new', 'all'].includes(value)) throw new PotetoCheckError('CI policy must be advisory, new, or all.');
  return value;
}

function integer(value, fallback, minimum, maximum, name) {
  const parsed = value ?? fallback;
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum)
    throw new PotetoCheckError(`${name} must be an integer from ${minimum} to ${maximum}.`);
  return parsed;
}

function revision(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || value.trim().startsWith('-') || value.includes('\0'))
    throw new PotetoCheckError('Review requires a valid Git base reference.');
  return value.trim();
}

function cleanPath(value) {
  return String(value ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function samePath(left, right) {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}

function validateContext(context) {
  if (!context || typeof context !== 'object' || !context.snapshot || !Array.isArray(context.snapshot.files) || !Array.isArray(context.rules))
    throw new PotetoCheckError('Poteto check requires a structural snapshot and normalized rules.');
}
