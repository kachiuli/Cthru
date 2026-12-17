import YAML from 'yaml';
import picomatch from 'picomatch';

export const POTETO_CATEGORIES = Object.freeze([
  'Codebase',
  'Static analysis',
  'Verification',
  'Prose',
]);

const RULE_ID = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/;
const MAX_RULE_BYTES = 256 * 1024;
const IMPORT_KINDS = new Set(['import', 're-export', 'dynamic-import', 'require']);
export const POTETO_TASKS = Object.freeze(['implement', 'review', 'test']);
const COMPONENT_ROOTS = new Set(['src', 'app', 'lib', 'server', 'client', 'test', 'tests']);
const RULE_FIELDS = new Set([
  'id', 'title', 'requirement', 'categories', 'category', 'scope', 'include', 'exclude',
  'rationale', 'check', 'evidence', 'instructions', 'examples', 'authority',
]);
const UNSAFE_FIELDS = new Set(['__proto__', 'prototype', 'constructor']);

/** Parse and normalize one editable Cthru YAML rule. */
export function parseRule(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new RuleValidationError(['Rule file is empty.']);
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_RULE_BYTES) {
    throw new RuleValidationError(['Rule file is larger than 256 KiB.']);
  }

  let value;
  try {
    value = YAML.parse(text, { maxAliasCount: 0, prettyErrors: true });
  } catch (error) {
    throw new RuleValidationError([`Invalid YAML: ${error.message}`]);
  }

  if (!isRecord(value)) {
    throw new RuleValidationError(['A rule must be a YAML object.']);
  }

  const errors = [];
  rejectUnknownFields(value, RULE_FIELDS, 'rule', errors);
  let scope = null;
  if (value.scope !== undefined) {
    if (!isRecord(value.scope)) {
      errors.push('scope must be an object.');
    } else {
      scope = value.scope;
      rejectUnknownFields(scope, new Set(['include', 'exclude']), 'scope', errors);
    }
  }
  if (scope?.include !== undefined && value.include !== undefined)
    errors.push('Use scope.include or the legacy include field, not both.');
  if (scope?.exclude !== undefined && value.exclude !== undefined)
    errors.push('Use scope.exclude or the legacy exclude field, not both.');
  if (value.categories !== undefined && value.category !== undefined)
    errors.push('Use categories or the legacy category field, not both.');
  const include = scope?.include ?? value.include;
  const exclude = scope?.exclude ?? value.exclude ?? [];

  requireString(value.id, 'id', errors);
  if (typeof value.id === 'string' && !RULE_ID.test(value.id)) {
    errors.push('id must start with a lowercase letter and contain only lowercase letters, numbers, dot, dash, or underscore.');
  }
  requireString(value.title, 'title', errors);
  requireString(value.requirement, 'requirement', errors);
  requireString(value.rationale, 'rationale', errors);

  const categories = normalizeStringList(value.categories ?? value.category, 'categories', errors);
  if (categories.length === 0) {
    errors.push('categories must contain at least one Poteto category.');
  }
  for (const category of categories) {
    if (!POTETO_CATEGORIES.includes(category)) {
      errors.push(`Unknown Poteto category "${category}".`);
    }
  }

  const inclusions = normalizeStringList(include, 'scope.include', errors);
  if (inclusions.length === 0) {
    errors.push('scope.include must contain at least one file glob, package selector, or component selector.');
  }
  const exclusions = normalizeStringList(exclude, 'scope.exclude', errors, { optional: true });
  validateSelectors(inclusions, 'scope.include', errors);
  validateSelectors(exclusions, 'scope.exclude', errors);

  let check;
  if (value.check !== undefined && value.check !== null) {
    if (!isRecord(value.check)) {
      errors.push('check must be an object.');
    } else {
      rejectUnknownFields(value.check, new Set(['kind', 'targets']), 'check', errors);
      if (!['forbid-import', 'allow-import'].includes(value.check.kind)) {
        errors.push('check.kind must be "forbid-import" or "allow-import".');
      }
      const targets = normalizeStringList(value.check.targets, 'check.targets', errors);
      if (targets.length === 0) {
        errors.push('check.targets must contain at least one target file glob, package selector, component selector, or external selector.');
      }
      validateSelectors(targets, 'check.targets', errors, { external: true });
      check = { kind: value.check.kind, targets };
    }
  }

  const evidence = normalizeStringList(value.evidence, 'evidence', errors, { optional: true });
  let examples;
  if (value.examples !== undefined) {
    if (!isRecord(value.examples)) errors.push('examples must be an object.');
    else {
      rejectUnknownFields(value.examples, new Set(['allowed', 'forbidden']), 'examples', errors);
      const allowed = normalizeStringList(value.examples.allowed, 'examples.allowed', errors, { optional: true });
      const forbidden = normalizeStringList(value.examples.forbidden, 'examples.forbidden', errors, { optional: true });
      if (!allowed.length && !forbidden.length) errors.push('examples must contain an allowed or forbidden example.');
      examples = { allowed: [...new Set(allowed)], forbidden: [...new Set(forbidden)] };
    }
  }
  const authority = normalizeAuthority(value.authority, errors);
  let instructions;
  if (value.instructions !== undefined) {
    if (!isRecord(value.instructions)) {
      errors.push('instructions must be an object.');
    } else {
      instructions = {};
      for (const task of POTETO_TASKS) {
        if (value.instructions[task] === undefined) continue;
        if (typeof value.instructions[task] !== 'string' || !value.instructions[task].trim()) {
          errors.push(`instructions.${task} must be a non-empty string.`);
        } else if (value.instructions[task].length > 8_000) {
          errors.push(`instructions.${task} must be at most 8,000 characters.`);
        } else {
          instructions[task] = value.instructions[task].trim();
        }
      }
      const unknown = Object.keys(value.instructions).filter((task) => !POTETO_TASKS.includes(task));
      for (const task of unknown) errors.push(`Unknown instruction task "${task}".`);
    }
  }

  if (errors.length > 0) {
    throw new RuleValidationError(errors);
  }

  return {
    id: value.id.trim(),
    title: value.title.trim(),
    requirement: value.requirement.trim(),
    categories: [...new Set(categories)],
    include: [...new Set(inclusions)],
    exclude: [...new Set(exclusions)],
    rationale: value.rationale.trim(),
    ...(check ? { check } : {}),
    ...(evidence.length > 0 ? { evidence: [...new Set(evidence)] } : {}),
    ...(examples ? { examples } : {}),
    ...(authority.length ? { authority } : {}),
    ...(instructions && Object.keys(instructions).length ? { instructions } : {}),
  };
}

function normalizeAuthority(value, errors) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push('authority must be an array.');
    return [];
  }
  const seen = new Set();
  return value.flatMap((item, index) => {
    const field = `authority[${index}]`;
    if (!isRecord(item)) {
      errors.push(`${field} must be an object.`);
      return [];
    }
    rejectUnknownFields(item, new Set(['path', 'startLine', 'endLine', 'fingerprint']), field, errors);
    let filePath = '';
    try { filePath = validRelativePath(item.path); }
    catch (error) { errors.push(`${field}.path ${error.message}`); }
    const startLine = Number(item.startLine);
    const endLine = Number(item.endLine ?? startLine);
    if (!Number.isSafeInteger(startLine) || startLine < 1) errors.push(`${field}.startLine must be a positive integer.`);
    if (!Number.isSafeInteger(endLine) || endLine < startLine || endLine - startLine > 199)
      errors.push(`${field}.endLine must be at or after startLine and cover at most 200 lines.`);
    if (typeof item.fingerprint !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(item.fingerprint))
      errors.push(`${field}.fingerprint must be a sha256 fingerprint.`);
    const key = `${filePath}:${startLine}:${endLine}`;
    if (seen.has(key)) errors.push(`${field} repeats an authority passage.`);
    seen.add(key);
    return filePath && Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine)
      ? [{ path: filePath, startLine, endLine, fingerprint: item.fingerprint }]
      : [];
  });
}

/** Resolve a saved rule for an existing or prospective repository-relative path. */
export function ruleScopeForPath(snapshot, rule, requestedPath) {
  if (!snapshot || !rule) throw new TypeError('A structural snapshot and rule are required.');
  return ruleScopeWithIndex(snapshot, createSnapshotIndex(snapshot), rule, requestedPath);
}

/** Build one path resolver for applying multiple rules without rebuilding the structural index. */
export function createRulePathResolver(snapshot) {
  if (!snapshot) throw new TypeError('A structural snapshot is required.');
  const index = createSnapshotIndex(snapshot);
  return (rule, requestedPath) => ruleScopeWithIndex(snapshot, index, rule, requestedPath);
}

export function normalizeRulePath(value) {
  return validRelativePath(value);
}

function ruleScopeWithIndex(snapshot, index, rule, requestedPath) {
  const filePath = validRelativePath(requestedPath);
  const existing = snapshot.files.find((file) => normalizePath(file.path) === filePath);
  const file = existing ?? { id: null, path: filePath };
  const includes = rule.include.filter((selector) => selectorMatchesProspective(selector, file, index));
  if (!includes.length) {
    const uncertain = rule.include.some((selector) => prospectiveSelectorUncertain(selector, file, index));
    return {
      path: filePath,
      status: uncertain ? 'uncertain' : 'not-applicable',
      reason: uncertain
        ? 'The path does not exist yet and an ID-based selector cannot establish its membership.'
        : 'No scope inclusion matches this path.',
      matchedBy: [],
      excludedBy: [],
      existingFileId: existing?.id ?? null,
    };
  }
  const exclusions = rule.exclude.filter((selector) => selectorMatchesProspective(selector, file, index));
  const uncertainExclusion = !existing && rule.exclude.some(
    (selector) => prospectiveSelectorUncertain(selector, file, index)
  );
  if (!exclusions.length && uncertainExclusion) {
    return {
      path: filePath,
      status: 'uncertain',
      reason: 'The prospective path matches the rule, but an ID-based exclusion cannot be resolved before the file exists.',
      matchedBy: includes,
      excludedBy: [],
      existingFileId: null,
    };
  }
  return {
    path: filePath,
    status: exclusions.length ? 'excluded' : 'applies',
    reason: exclusions.length
      ? `Excluded by ${exclusions.join(', ')}.`
      : `Included by ${includes.join(', ')}.`,
    matchedBy: includes,
    excludedBy: exclusions,
    existingFileId: existing?.id ?? null,
  };
}

function validRelativePath(value) {
  const raw = String(value ?? '').trim();
  const filePath = normalizePath(raw);
  const segments = filePath.split('/');
  if (!filePath || filePath === '.' || filePath.includes('\0') || pathIsAbsolute(filePath) ||
      raw.startsWith('\\\\') || segments.some((part) => !part || part === '.' || part === '..')) {
    throw new RuleValidationError(['path must be a safe repository-relative file path.']);
  }
  return filePath;
}

export function isCurrentEvaluation(evaluation, snapshot) {
  // Binary and unreadable files can participate in scope without affecting source hashes.
  return evaluation?.evaluatedRevision === (snapshot.revision ?? null) &&
    (evaluation.evaluatedInventoryRevision ?? null) === (snapshot.inventoryRevision ?? null);
}

/**
 * Resolve a rule against a structural snapshot and evaluate its supported check.
 * Dependencies stay in dependencyContext and never become rule subjects.
 */
export function evaluateRule(snapshot, rule, savedRule = null) {
  validateEvaluationInput(snapshot, rule);
  const index = createSnapshotIndex(snapshot);
  const selectorDiagnostics = ruleSelectorDiagnostics(index, rule);
  const scope = resolveScope(index, rule);
  const included = scope.filter((entry) => entry.status === 'applies').map((entry) => entry.fileId);
  const excluded = scope.filter((entry) => entry.status === 'excluded').map((entry) => entry.fileId);
  const savedIds = savedRule ? resolveSavedIds(index, savedRule) : null;
  const added = savedIds ? included.filter((fileId) => !savedIds.has(fileId)) : [];
  const includedIds = new Set(included);
  const removed = savedIds ? [...savedIds].filter((fileId) => !includedIds.has(fileId)) : [];
  const evaluations = [];
  const findings = [];
  const dependencyContext = [];
  const importTargets = rule.check?.kind === 'forbid-import' ? createImportTargetMatcher(rule.check, index) : null;

  for (const fileId of included) {
    const file = index.filesById.get(fileId);
    const fileEdges = index.edgesBySource.get(fileId) ?? [];
    dependencyContext.push(...fileEdges.map((edge) => summarizeDependency(edge, index)));

    if (!rule.check) {
      evaluations.push(fileEvaluation(file, 'not-evaluated', 'This rule has no supported structural check.'));
      continue;
    }
    if (rule.check.kind === 'allow-import') {
      evaluations.push(fileEvaluation(
        file,
        'not-evaluated',
        'This explicit import permission is used to expose rule conflicts; it does not assert that an import exists or passed a check.',
      ));
      continue;
    }
    if (!file.supported) {
      const reason = { excluded: 'This file is outside the selected parsing scope.',
        'skipped-limit': 'The scan budget or file-size limit excluded this file.',
        'skipped-error': 'The scanner could not parse this file.' }[file.analysisStatus];
      evaluations.push(fileEvaluation(file, 'not-evaluated', reason ?? 'Structural analysis is unsupported for this file.'));
      continue;
    }
    if (!Array.isArray(snapshot.edges)) {
      evaluations.push(fileEvaluation(file, 'not-evaluated', 'The snapshot contains no dependency edge data.'));
      continue;
    }

    const fileFindings = [
      ...analysisCompletenessFindings(file, snapshot),
      ...evaluateImportBoundary(file, fileEdges, rule.check, index, importTargets),
    ];
    findings.push(...fileFindings);
    const hasViolation = fileFindings.some((finding) => finding.status === 'violation-found');
    const hasUnresolved = fileFindings.some((finding) => finding.status === 'unresolved');
    if (hasViolation) {
      evaluations.push(fileEvaluation(file, 'violation-found', 'At least one prohibited direct executable import was found.'));
    } else if (hasUnresolved) {
      evaluations.push(fileEvaluation(file, 'unresolved', 'One or more executable imports could not be resolved against this snapshot.'));
    } else {
      evaluations.push(fileEvaluation(file, 'no-violation-found', 'No prohibited direct executable import was found in the evaluated file.'));
    }
  }

  const conclusiveViolation = evaluations.some((item) => item.status === 'violation-found');
  const reportedEvaluations = selectorDiagnostics.length
    ? evaluations.map((item) =>
        item.status === 'no-violation-found'
          ? fileEvaluation(
              index.filesById.get(item.fileId),
              'unresolved',
              'One or more explicit rule selectors do not exist in this snapshot, so this file was not counted as a pass.'
            )
          : item
      )
    : evaluations;
  const status = selectorDiagnostics.length && !conclusiveViolation
    ? 'unresolved'
    : aggregateStatus(reportedEvaluations);
  const componentIds = [...new Set(included.map((id) => index.filesById.get(id)?.componentId).filter(Boolean))];

  const result = {
    ruleId: rule.id,
    checkKind: rule.check?.kind ?? null,
    status,
    statusLabel: statusLabel(status),
    included,
    excluded,
    comparedWithSaved: savedIds !== null,
    added,
    removed,
    components: componentIds,
    scope,
    evaluations: reportedEvaluations,
    findings,
    dependencyContext,
    selectorDiagnostics,
    evaluatedRevision: snapshot.revision ?? null,
    evaluatedInventoryRevision: snapshot.inventoryRevision ?? null,
  };
  result.findingChanges = compareFindingChanges(
    result,
    savedRule && Array.isArray(savedRule.include) && Array.isArray(savedRule.exclude)
      ? evaluateRule(snapshot, savedRule)
      : null,
    rule,
    savedRule
  );
  return result;
}

/**
 * Compare a draft and its saved definition on the same structural snapshot.
 * This describes the effect of the rule edit. It never attributes a removed
 * finding to a source-code fix because neither side observes a different tree.
 */
function compareFindingChanges(draft, saved, rule, savedRule) {
  if (!saved) {
    return {
      comparedWithSaved: false,
      added: [],
      removed: [],
      changed: [],
      unchanged: 0,
      note: 'Save a first version to establish a finding baseline.',
    };
  }
  const previous = new Map(saved.findings.map((finding) => [findingIdentity(finding), finding]));
  const current = new Map(draft.findings.map((finding) => [findingIdentity(finding), finding]));
  const draftScope = new Map(draft.scope.map((entry) => [entry.fileId, entry]));
  const savedSubjects = new Set(saved.scope.filter(entry => entry.status === 'applies').map(entry => entry.fileId));
  const checkChanged = JSON.stringify(savedRule?.check ?? null) !== JSON.stringify(rule.check ?? null);
  const added = [];
  const removed = [];
  const changed = [];
  let unchanged = 0;

  for (const [key, after] of current) {
    const before = previous.get(key);
    if (!before) {
      added.push(findingChange('added', null, after,
        !savedSubjects.has(after.fileId)
          ? 'newly-in-scope'
          : !savedRule?.check && rule.check
          ? 'check-enabled'
          : checkChanged
            ? 'check-changed'
            : 'newly-reported'));
      continue;
    }
    if (before.status !== after.status || before.message !== after.message) {
      changed.push(findingChange(
        'changed',
        before,
        after,
        before.status === 'unresolved' || after.status === 'unresolved'
          ? 'evidence-status-changed'
          : checkChanged
            ? 'check-changed'
            : 'result-changed'
      ));
    } else unchanged += 1;
  }
  for (const [key, before] of previous) {
    if (current.has(key)) continue;
    const scope = draftScope.get(before.fileId);
    const reason = scope?.status === 'excluded'
      ? 'excluded'
      : scope?.status !== 'applies'
        ? 'out-of-scope'
        : savedRule?.check && !rule.check
          ? 'check-removed'
          : checkChanged
            ? 'check-changed'
            : 'no-longer-reported';
    removed.push(findingChange('removed', before, null, reason));
  }
  return {
    comparedWithSaved: true,
    added,
    removed,
    changed,
    unchanged,
    note: 'Both definitions were evaluated on the same source snapshot. These changes describe the draft rule edit, not a source-code fix.',
  };
}

function findingIdentity(finding) {
  if (finding.edgeId) return `edge:${finding.edgeId}`;
  const kind = finding.diagnostics?.length
    ? 'parse-incomplete'
    : /configuration|alias targets/i.test(finding.message ?? '')
      ? 'configuration-incomplete'
      : 'structural-evidence';
  return `file:${finding.fileId}:${kind}`;
}

function findingChange(kind, before, after, reasonCode) {
  const finding = after ?? before;
  const reasons = {
    'newly-in-scope': 'The draft brings this source file into the governed scope.',
    excluded: 'The draft explicitly excludes this source file.',
    'out-of-scope': 'The draft no longer governs this source file.',
    'check-removed': 'The draft removes the supported structural check, so its previous finding is no longer evaluated.',
    'check-enabled': 'The draft adds a supported structural check that reports this finding.',
    'check-changed': 'The draft changes the check kind or target selectors on the same source snapshot.',
    'evidence-status-changed': 'The same structural evidence changed between confirmed and unresolved under the draft definition.',
    'newly-reported': 'The draft reports this evidence where the saved definition did not.',
    'no-longer-reported': 'The draft no longer reports this evidence on the same source snapshot.',
    'result-changed': 'The draft changes the reported result for the same structural evidence.',
  };
  return {
    kind,
    reasonCode,
    reason: reasons[reasonCode],
    fileId: finding.fileId,
    edgeId: finding.edgeId ?? null,
    before,
    after,
  };
}

/** Reject exact structural selectors that do not exist while leaving globs editable. */
export function validateRuleSelectors(snapshot, rule) {
  validateEvaluationInput(snapshot, rule);
  const errors = ruleSelectorDiagnostics(createSnapshotIndex(snapshot), rule);
  if (errors.length) throw new RuleValidationError(errors);
}

/** Return visible scope overlaps and definition conflicts for a collection of rules. */
export function analyzeRuleRelationships(snapshot, rules) {
  if (!Array.isArray(rules)) {
    throw new TypeError('rules must be an array.');
  }
  return collectRuleRelationships(snapshot, rules, false);
}

/** Return relationship counts for browser state without retaining per-file evidence arrays. */
export function summarizeRuleRelationships(snapshot, entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('entries must be an array.');
  }
  return collectRuleRelationships(snapshot, entries, true);
}

function collectRuleRelationships(snapshot, inputs, countsOnly) {
  if (inputs.length < 2) return { overlaps: [], conflicts: [], potentialConflicts: [] };
  const index = createSnapshotIndex(snapshot);
  const resolved = inputs.map((input) => {
    const rule = input?.rule ?? input;
    const evaluation = input?.rule ? input.evaluation : null;
    const evaluatedIds = isCurrentEvaluation(evaluation, snapshot) && Array.isArray(evaluation.included)
      ? evaluation.included
      : null;
    return {
      rule,
      files: new Set(evaluatedIds ?? resolveScope(index, rule)
        .filter((entry) => entry.status === 'applies')
        .map((entry) => entry.fileId)),
      targets: null,
    };
  });
  const overlaps = [];
  const conflicts = [];
  const potentialConflicts = [];

  for (let left = 0; left < resolved.length; left += 1) {
    for (let right = left + 1; right < resolved.length; right += 1) {
      const a = resolved[left];
      const b = resolved[right];
      const sourceOverlap = intersectSets(a.files, b.files, countsOnly);
      const sourceCount = countsOnly ? sourceOverlap : sourceOverlap.length;
      if (sourceCount > 0) {
        overlaps.push(countsOnly
          ? { ruleIds: [a.rule.id, b.rule.id], fileCount: sourceCount }
          : { ruleIds: [a.rule.id, b.rule.id], fileIds: sourceOverlap });
      }
      let conflict = null;
      if (sourceCount && opposingImportPermissions(a.rule, b.rule)) {
        a.targets ??= resolveTargetFileIds(index, a.rule.check);
        b.targets ??= resolveTargetFileIds(index, b.rule.check);
        conflict = importConflict(index, a.rule, b.rule, a.targets, b.targets, countsOnly);
      }
      if (conflict) {
        const collection = conflict.status === 'potential' ? potentialConflicts : conflicts;
        collection.push(countsOnly
          ? { ...conflict, sourceFileCount: sourceCount }
          : { ...conflict, sourceFileIds: sourceOverlap });
      }
    }
  }
  return { overlaps, conflicts, potentialConflicts };
}

function opposingImportPermissions(left, right) {
  const leftKind = left.check?.kind;
  const rightKind = right.check?.kind;
  return (leftKind === 'allow-import' && rightKind === 'forbid-import') ||
    (leftKind === 'forbid-import' && rightKind === 'allow-import');
}

function intersectSets(left, right, countsOnly) {
  if (countsOnly) {
    const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
    let count = 0;
    for (const value of smaller) if (larger.has(value)) count += 1;
    return count;
  }
  return [...left].filter(value => right.has(value));
}

function importConflict(index, left, right, leftTargets = null, rightTargets = null, countsOnly = false) {
  if (!opposingImportPermissions(left, right)) return null;
  leftTargets ??= resolveTargetFileIds(index, left.check);
  rightTargets ??= resolveTargetFileIds(index, right.check);
  const targetOverlap = intersectSets(leftTargets, rightTargets, countsOnly);
  const targetCount = countsOnly ? targetOverlap : targetOverlap.length;
  const targetEvidence = countsOnly
    ? { targetFileCount: targetCount }
    : { targetFileIds: targetOverlap };
  const externalTargets = overlappingExternalTargets(index.snapshot, left.check, right.check);
  if (!targetCount && !externalTargets.length) {
    const example = prospectiveTargetOverlap(index, left.check, right.check);
    if (!example) return null;
    return { ruleIds: [left.id, right.id], status: 'potential', ...targetEvidence, externalTargets, ...example,
      message: `Rules "${left.id}" and "${right.id}" would both forbid and allow a future target such as "${example.exampleTargetPath}".` };
  }
  return { ruleIds: [left.id, right.id], ...targetEvidence, externalTargets,
    message: `Rules "${left.id}" and "${right.id}" both forbid and allow the same direct import boundary.` };
}

// Prove a possible overlap by matching a concrete example against both selectors.
// More complex patterns without a witness stay unclassified.
function prospectiveTargetOverlap(index, left, right) {
  for (const selector of [...left.targets, ...right.targets]) {
    if (/^(package|component|external):/.test(selector) || index.filesById.has(selector)) continue;
    const pattern = normalizePath(selector.replace(/^file:/, ''));
    if (!pattern || /[!{}()[\]]/.test(pattern)) continue;
    const candidate = pattern.split('/').map(part => part === '**' || part === '*' ? 'example.ts' : part.replaceAll('*', 'example').replaceAll('?', 'x')).join('/');
    if (candidate.split('/').some(part => !part || part === '..' || part === '.')) continue;
    const matches = target => !target.startsWith('external:') && selectorMatchesProspective(target, { path: candidate }, index);
    const leftSelector = left.targets.find(matches);
    const rightSelector = right.targets.find(matches);
    if (leftSelector && rightSelector)
      return { targetSelectors: [leftSelector, rightSelector], exampleTargetPath: candidate };
  }
  return null;
}

// The caller resolves subject membership, including for files that do not exist yet.
export function createPathConflictResolver(snapshot, rules) {
  const index = createSnapshotIndex(snapshot);
  const pairs = [];
  for (let left = 0; left < rules.length; left++) {
    for (const right of rules.slice(left + 1)) {
      const conflict = importConflict(index, rules[left], right);
      if (conflict) pairs.push(conflict);
    }
  }
  return (applicable, fileId) => pairs.filter(pair => pair.ruleIds.every(id => applicable.has(id)))
    .map(pair => ({ ...pair, sourceFileIds: fileId ? [fileId] : [] }));
}

export class RuleValidationError extends Error {
  constructor(errors) {
    super(errors.join(' '));
    this.name = 'RuleValidationError';
    this.errors = errors;
  }
}

function validateEvaluationInput(snapshot, rule) {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.files)) {
    throw new TypeError('snapshot.files must be an array.');
  }
  if (!isRecord(rule) || !Array.isArray(rule.include) || !Array.isArray(rule.exclude)) {
    throw new TypeError('rule must be a normalized rule returned by parseRule.');
  }
}

function createSnapshotIndex(snapshot) {
  const filesById = new Map(snapshot.files.map((file) => [file.id, file]));
  const componentsById = new Map((snapshot.components ?? []).map((component) => [component.id, component]));
  const packages = snapshot.packages ?? [];
  const packagesByName = new Map();
  for (const pkg of snapshot.packages ?? []) {
    for (const key of [pkg.id, pkg.name, pkg.path].filter(Boolean)) {
      packagesByName.set(String(key), pkg);
    }
  }
  const edgesBySource = new Map();
  for (const edge of snapshot.edges ?? []) {
    const edges = edgesBySource.get(edge.sourceId) ?? [];
    edges.push(edge);
    edgesBySource.set(edge.sourceId, edges);
  }
  return { snapshot, filesById, componentsById, packages, packagesByName, edgesBySource };
}

function resolveScope(index, rule) {
  const scope = [];
  const inclusions = compileFileSelectors(rule.include, index);
  const exclusions = compileFileSelectors(rule.exclude, index);
  for (const file of index.snapshot.files) {
    const filePath = normalizePath(file.path);
    const includeMatches = matchingSelectors(inclusions, file, filePath);
    if (includeMatches.length === 0) continue;
    const excludeMatches = matchingSelectors(exclusions, file, filePath);
    scope.push({
      fileId: file.id,
      path: file.path,
      status: excludeMatches.length > 0 ? 'excluded' : 'applies',
      reason: excludeMatches.length > 0
        ? `Excluded by ${excludeMatches.join(', ')}.`
        : `Included by ${includeMatches.join(', ')}.`,
      matchedInclusions: includeMatches,
      matchedExclusions: excludeMatches,
    });
  }
  return scope;
}

function overlappingExternalTargets(snapshot, first, second) {
  const external = check => check.targets.filter(selector => selector.startsWith('external:')).map(selector => selector.slice(9));
  const left = external(first), right = external(second);
  if (!left.length || !right.length) return [];
  const candidates = new Set([
    ...(snapshot.edges ?? []).filter(edge => edge.resolution === 'external').map(edge => edge.specifier),
    ...[...left, ...right].filter(pattern => !picomatch.scan(pattern).isGlob),
  ]);
  const leftMatchers = left.map(normalizedGlob);
  const rightMatchers = right.map(normalizedGlob);
  const matches = (matchers, name) => matchers.some(match => match(name));
  return [...new Set([...left.filter(pattern => right.includes(pattern)), ...[...candidates].filter(name => matches(leftMatchers, name) && matches(rightMatchers, name))])].sort();
}

function resolveTargetFileIds(index, check) {
  const targets = compileFileSelectors(check.targets, index);
  return new Set(index.snapshot.files
    .filter((file) => matchesAnySelector(targets, file, normalizePath(file.path)))
    .map((file) => file.id));
}

function resolveSavedIds(index, savedRule) {
  if (!savedRule) return new Set();
  if (Array.isArray(savedRule.included)) return new Set(savedRule.included);
  if (Array.isArray(savedRule.include) && Array.isArray(savedRule.exclude)) {
    return new Set(resolveScope(index, savedRule).filter((entry) => entry.status === 'applies').map((entry) => entry.fileId));
  }
  return new Set();
}

function selectorMatchesFile(selector, file, index) {
  return compileFileSelector(selector, index)(file, normalizePath(file.path));
}

function compileFileSelectors(selectors, index) {
  return selectors.map(selector => ({ selector, matches: compileFileSelector(selector, index) }));
}

function matchingSelectors(compiled, file, filePath) {
  return compiled.filter(item => item.matches(file, filePath)).map(item => item.selector);
}

function matchesAnySelector(compiled, file, filePath) {
  return compiled.some(item => item.matches(file, filePath));
}

function compileFileSelector(selector, index) {
  if (selector.startsWith('package:')) {
    const fileIds = new Set(matchingPackages(selector, index).flatMap(pkg => pkg.fileIds ?? []));
    return file => fileIds.has(file.id);
  }
  if (selector.startsWith('component:')) {
    const components = matchingComponents(selector, index);
    const componentIds = new Set(components.map(component => component.id));
    const fileIds = new Set(components.flatMap(component => component.fileIds ?? []));
    return file => componentIds.has(file.componentId) || fileIds.has(file.id);
  }
  if (selector.startsWith('file:')) {
    if (index.filesById.has(selector)) return file => file.id === selector;
    const matches = normalizedGlob(selector.slice('file:'.length));
    return (_file, filePath) => matches(filePath);
  }
  const matches = normalizedGlob(selector);
  return (_file, filePath) => matches(filePath);
}

function selectorMatchesProspective(selector, file, index) {
  if (file.id && index.filesById.has(file.id)) return selectorMatchesFile(selector, file, index);
  const filePath = normalizePath(file.path);
  if (selector.startsWith('package:')) {
    const owner = nearestProspectivePackage(index.packages, filePath);
    return Boolean(owner && matchingPackages(selector, index).includes(owner));
  }
  if (selector.startsWith('component:')) {
    const owner = prospectiveComponentPath(filePath);
    return matchingComponents(selector, index).some((component) => normalizePath(component.path) === owner);
  }
  if (selector.startsWith('file:')) {
    const body = selector.slice('file:'.length);
    if (index.filesById.has(selector)) return false;
    return normalizedGlob(body)(filePath);
  }
  return normalizedGlob(selector)(filePath);
}

function prospectiveSelectorUncertain(selector, file, index) {
  if (file.id) return false;
  if (selector.startsWith('file:') && index.filesById.has(selector)) return false;
  if (selector.startsWith('package:') && !selectorBodyIsGlob(selector)) {
    return matchingPackages(selector, index).some((pkg) => !pkg.path);
  }
  if (selector.startsWith('component:') && !selectorBodyIsGlob(selector)) {
    return matchingComponents(selector, index).some((component) => !component.path);
  }
  return false;
}

function nearestProspectivePackage(packages, filePath) {
  return packages
    .filter((pkg) => pathInside(pkg.path, filePath))
    .sort((left, right) => pathDepth(right.path) - pathDepth(left.path))[0] ?? null;
}

function pathDepth(value) {
  const normalized = normalizePath(value);
  return normalized === '.' ? 0 : normalized.split('/').length;
}

function prospectiveComponentPath(filePath) {
  const parts = normalizePath(filePath).split('/');
  if (parts.length === 1) return '.';
  if ((parts[0] === 'packages' || parts[0] === 'apps') && parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (COMPONENT_ROOTS.has(parts[0]) && parts.length >= 3) return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

function pathInside(parent, filePath) {
  if (typeof parent !== 'string' || !parent.trim()) return false;
  const normalized = normalizePath(parent).replace(/\/$/, '');
  return normalized === '.' || filePath === normalized || filePath.startsWith(normalized + '/');
}

function pathIsAbsolute(value) {
  return value.startsWith('/') || /^[a-zA-Z]:\//.test(value);
}

function matchingPackages(selector, index) {
  if (index.packagesByName.has(selector)) return [index.packagesByName.get(selector)];
  const key = selector.slice('package:'.length);
  if (index.packagesByName.has(key)) return [index.packagesByName.get(key)];
  if (!selectorBodyIsGlob(selector)) return [];
  const matches = normalizedGlob(key);
  return index.packages.filter((pkg) =>
    [pkg.name, pkg.path, pkg.id, pkg.id?.slice('package:'.length)]
      .filter(Boolean)
      .some((value) => matches(normalizePath(value)))
  );
}

function matchingComponents(selector, index) {
  if (index.componentsById.has(selector)) return [index.componentsById.get(selector)];
  const key = selector.slice('component:'.length);
  const exact = [...index.componentsById.values()].find(
    (item) => item.id === key || item.name === key || item.path === key
  );
  if (exact) return [exact];
  if (!selectorBodyIsGlob(selector)) return [];
  const matches = normalizedGlob(key);
  return [...index.componentsById.values()].filter((component) =>
    [component.name, component.path, component.id, component.id?.slice('component:'.length)]
      .filter(Boolean)
      .some((value) => matches(normalizePath(value)))
  );
}

function selectorBodyIsGlob(selector) {
  return picomatch.scan(selector.slice(selector.indexOf(':') + 1)).isGlob;
}

function ruleSelectorDiagnostics(index, rule) {
  const diagnostics = [];
  for (const [field, selectors] of [
    ['scope.include', rule.include],
    ['scope.exclude', rule.exclude],
    ['check.targets', rule.check?.targets ?? []],
  ]) {
    for (const selector of selectors) {
      if (selectorBodyIsGlob(selector)) continue;
      let kind;
      let known = true;
      if (selector.startsWith('file:')) {
        kind = 'file';
        known = index.filesById.has(selector) || index.snapshot.files.some(
          (file) => normalizePath(file.path) === normalizePath(selector.slice('file:'.length))
        );
      } else if (selector.startsWith('package:')) {
        kind = 'package';
        known = matchingPackages(selector, index).length > 0;
      } else if (selector.startsWith('component:')) {
        kind = 'component';
        known = matchingComponents(selector, index).length > 0;
      }
      if (kind && !known) {
        diagnostics.push(
          `${field} contains unknown explicit ${kind} selector "${selector}". Use a current stable ID or path/name selector; use a glob when the target may not exist yet.`
        );
      }
    }
  }
  return diagnostics;
}

function createImportTargetMatcher(check, index) {
  const files = compileFileSelectors(check.targets, index);
  const external = check.targets
    .filter(selector => selector.startsWith('external:'))
    .map(selector => normalizedGlob(selector.slice('external:'.length)));
  return {
    matchesFile: file => matchesAnySelector(files, file, normalizePath(file.path)),
    matchesExternal: specifier => external.some(matches => matches(specifier)),
  };
}

function evaluateImportBoundary(file, edges, check, index, targets) {
  const findings = [];
  for (const edge of edges) {
    if (!IMPORT_KINDS.has(edge.kind)) continue;
    const executable = executableImportState(edge);
    if (!executable.hasExecutable && !executable.uncertain) continue;

    const target = index.filesById.get(edge.targetId);
    const resolution = edge.resolution ?? (target ? 'internal' : 'unresolved');
    const mixedQualifier = executable.isMixed ? 'mixed type/value ' : '';

    if (resolution === 'unresolved' || edge.configurationContextIncomplete || (resolution === 'internal' && !target)) {
      findings.push({
        fileId: file.id,
        edgeId: edge.id,
        line: edge.line ?? null,
        status: 'unresolved',
        message: `Could not resolve ${mixedQualifier}${edge.kind} "${edge.specifier ?? '(unknown)'}" against this snapshot. It was not counted as a pass.`,
        sourcePath: file.path,
        targetPath: null,
      });
      continue;
    }

    const matchesTarget = target
      ? targets.matchesFile(target)
      : targets.matchesExternal(edge.specifier ?? '');
    if (!matchesTarget) continue;

    if (executable.uncertain) {
      findings.push({
        fileId: file.id,
        edgeId: edge.id,
        line: edge.line ?? null,
        status: 'unresolved',
        message: `Whether ${mixedQualifier}${edge.kind} "${edge.specifier}" creates a runtime module load could not be determined from the available compiler settings. It was not counted as a pass.`,
        sourcePath: file.path,
        targetFileId: target?.id ?? null,
        targetPath: target?.path ?? edge.specifier,
      });
      continue;
    }

    findings.push({
      fileId: file.id,
      edgeId: edge.id,
      line: edge.line ?? null,
      status: 'violation-found',
      message: `${capitalize(mixedQualifier)}${edge.kind} "${edge.specifier}" directly references a prohibited target. This establishes an import dependency, not a function call.`,
      sourcePath: file.path,
      targetFileId: target?.id ?? null,
      targetPath: target?.path ?? edge.specifier,
    });
  }
  return findings;
}

function analysisCompletenessFindings(file, snapshot) {
  const findings = [];
  if (file.analysisComplete === false) {
    const diagnostics = Array.isArray(file.parseDiagnostics) ? file.parseDiagnostics : [];
    findings.push({
      fileId: file.id,
      line: diagnostics[0]?.line ?? null,
      status: 'unresolved',
      message: diagnostics.length > 0
        ? `Structural parsing is incomplete: ${diagnostics.map((item) => item.message).join(' ')}`
        : 'Structural parsing is incomplete for this file. Missing relationships were not counted as a pass.',
      sourcePath: file.path,
      targetPath: null,
      diagnostics,
    });
  }
  if ((file.dependenciesConfigComplete ?? snapshot.dependencyResolutionComplete) === false) {
    findings.push({
      fileId: file.id,
      line: null,
      status: 'unresolved',
      message: 'Dependency resolution is incomplete because a JavaScript or TypeScript configuration could not be resolved. Hidden alias targets were not counted as a pass.',
      sourcePath: file.path,
      targetPath: null,
    });
  }
  return findings;
}

function executableImportState(edge) {
  const hasType = edge.bindings?.some((binding) => binding.typeOnly === true) ?? false;
  const hasValue = edge.bindings?.some((binding) => binding.typeOnly !== true) ?? false;
  const isMixed = hasType && hasValue;
  if (edge.moduleLoad === 'runtime') return { hasExecutable: true, isMixed, uncertain: false };
  if (edge.moduleLoad === 'erased' || edge.moduleLoad === 'asset') return { hasExecutable: false, isMixed, uncertain: false };
  if (edge.moduleLoad === 'uncertain') return { hasExecutable: false, isMixed, uncertain: true };
  if (edge.typeOnly === true) return { hasExecutable: false, isMixed: false };
  if (!Array.isArray(edge.bindings) || edge.bindings.length === 0) {
    return { hasExecutable: true, isMixed: false };
  }
  return { hasExecutable: hasValue, isMixed };
}

function summarizeDependency(edge, index) {
  const source = index.filesById.get(edge.sourceId);
  const target = index.filesById.get(edge.targetId);
  return {
    edgeId: edge.id,
    sourceFileId: edge.sourceId,
    sourcePath: source?.path ?? null,
    targetFileId: target?.id ?? null,
    targetPath: target?.path ?? null,
    specifier: edge.specifier ?? null,
    kind: edge.kind,
    typeOnly: edge.typeOnly === true,
    moduleLoad: edge.moduleLoad ?? null,
    moduleLoadReason: edge.moduleLoadReason ?? null,
    resolution: edge.resolution ?? (target ? 'internal' : 'unresolved'),
    line: edge.line ?? null,
    bindings: edge.bindings ?? [],
  };
}

function fileEvaluation(file, status, reason) {
  return { fileId: file.id, path: file.path, status, statusLabel: statusLabel(status), reason };
}

function aggregateStatus(evaluations) {
  if (evaluations.some((item) => item.status === 'violation-found')) return 'violation-found';
  if (evaluations.some((item) => item.status === 'unresolved')) return 'unresolved';
  if (evaluations.length === 0 || evaluations.some((item) => item.status === 'not-evaluated')) return 'not-evaluated';
  return 'no-violation-found';
}

function statusLabel(status) {
  return ({
    'violation-found': 'Violation found',
    'no-violation-found': 'No violation found within the evaluated scope',
    'not-evaluated': 'Not evaluated',
    unresolved: 'Unresolved or stale evidence',
  })[status] ?? status;
}

function normalizedGlob(pattern) {
  return picomatch(normalizePath(pattern), { dot: true, nocase: process.platform === 'win32' });
}

function normalizePath(value) {
  return String(value ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
}

function validateSelectors(selectors, field, errors, options = {}) {
  for (const selector of selectors) {
    if (selector.includes('\0')) {
      errors.push(`${field} contains a null byte.`);
      continue;
    }
    const knownPrefix = ['package:', 'component:', 'file:'].some((prefix) => selector.startsWith(prefix));
    const external = options.external && selector.startsWith('external:');
    if ((knownPrefix || external) && selector.slice(selector.indexOf(':') + 1).trim() === '') {
      errors.push(`${field} contains an empty selector.`);
    }
  }
}

function normalizeStringList(value, field, errors, options = {}) {
  if (value === undefined || value === null) {
    if (!options.optional) errors.push(`${field} is required.`);
    return [];
  }
  const list = Array.isArray(value) ? value : [value];
  if (list.some((item) => typeof item !== 'string' || item.trim() === '')) {
    errors.push(`${field} must contain only non-empty strings.`);
    return [];
  }
  return list.map((item) => item.trim());
}

function requireString(value, field, errors) {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${field} must be a non-empty string.`);
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rejectUnknownFields(value, allowed, field, errors) {
  for (const key of Object.keys(value)) {
    if (UNSAFE_FIELDS.has(key)) errors.push(`${field} contains unsafe field "${key}".`);
    else if (!allowed.has(key)) errors.push(`Unknown ${field} field "${key}".`);
  }
}

function capitalize(value) {
  return value.length > 0 ? value[0].toUpperCase() + value.slice(1) : '';
}
